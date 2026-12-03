import type { FastifyInstance, FastifyRequest } from "fastify";
import { safeTokenEquals } from "../../app.js";
import { isLoopbackHost } from "../../util/host.js";
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  verifySecretScrypt,
} from "../../util/session-store.js";
import { envelope } from "./shared.js";

function isSecureRequest(request: FastifyRequest): boolean {
  if (request.protocol === "https") {
    return true;
  }
  const forwardedProto = request.headers["x-forwarded-proto"];
  if (typeof forwardedProto === "string") {
    return forwardedProto.split(",")[0]?.trim().toLowerCase() === "https";
  }
  return false;
}

function readAdminPasswordHash(app: FastifyInstance): string {
  return (app.serviceOptions.adminPasswordHash ?? process.env.A3ST_ADMIN_PASSWORD_HASH ?? "").trim();
}

function verifyCredential(app: FastifyInstance, provided: string, apiToken: string): boolean {
  if (!provided) {
    return false;
  }
  if (apiToken && safeTokenEquals(provided, apiToken)) {
    return true;
  }
  const passwordHash = readAdminPasswordHash(app);
  if (passwordHash && verifySecretScrypt(provided, passwordHash)) {
    return true;
  }
  return false;
}

export function registerAuthRoutes(app: FastifyInstance): void {
  /**
   * 浏览器启动时探查当前站点的认证状态，不泄露任何密钥。
   */
  app.get("/auth/status", async (req) => {
    const apiToken = app.serviceOptions.apiToken?.trim() ?? "";
    const passwordHash = readAdminPasswordHash(app);
    const authConfigured = Boolean(apiToken || passwordHash);
    const remoteAccessEnabled = !isLoopbackHost(app.serviceOptions.host);
    const authRequired = authConfigured || remoteAccessEnabled;

    if (!authRequired) {
      return envelope(
        true,
        {
          authRequired: false,
          authConfigured: false,
          authenticated: true,
          authMethod: "open" as const,
          csrfToken: null,
          remoteAccessEnabled,
        },
        null,
        ""
      );
    }

    // 1. Check Bearer / X-Api-Key
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : undefined;
    if (apiToken && safeTokenEquals(bearer, apiToken)) {
      return envelope(
        true,
        {
          authRequired: true,
          authConfigured,
          authenticated: true,
          authMethod: "bearer" as const,
          csrfToken: null,
          remoteAccessEnabled,
        },
        null,
        ""
      );
    }
    if (apiToken && safeTokenEquals(req.headers["x-api-key"], apiToken)) {
      return envelope(
        true,
        {
          authRequired: true,
          authConfigured,
          authenticated: true,
          authMethod: "api_key" as const,
          csrfToken: null,
          remoteAccessEnabled,
        },
        null,
        ""
      );
    }

    // 2. Check HttpOnly session cookie
    const cookies = parseCookieHeader(req.headers.cookie);
    const session = app.sessionStore.getSession(cookies[SESSION_COOKIE_NAME]);
    if (session && authConfigured) {
      return envelope(
        true,
        {
          authRequired: true,
          authConfigured,
          authenticated: true,
          authMethod: "cookie" as const,
          csrfToken: session.csrfToken,
          expiresAt: new Date(session.expiresAt).toISOString(),
          remoteAccessEnabled,
        },
        null,
        ""
      );
    }

    return envelope(
      true,
      {
        authRequired: true,
        authConfigured,
        authenticated: false,
        authMethod: "none" as const,
        csrfToken: null,
        remoteAccessEnabled,
      },
      null,
      ""
    );
  });

  /**
   * 现代 Web 登录入口：校验管理密钥后签发 HttpOnly + SameSite=Strict 会话 Cookie。
   */
  app.post("/auth/login", async (req, reply) => {
    const clientIp = req.ip || "unknown";
    const apiToken = app.serviceOptions.apiToken?.trim() ?? "";
    const passwordHash = readAdminPasswordHash(app);
    const authConfigured = Boolean(apiToken || passwordHash);
    const remoteAccessEnabled = !isLoopbackHost(app.serviceOptions.host);

    if (authConfigured && app.authFailureLimiter.shouldBlock(clientIp)) {
      const retryAfter = app.authFailureLimiter.retryAfterSeconds(clientIp);
      reply.header("Retry-After", String(retryAfter));
      reply.status(429);
      return envelope(
        false,
        { message: "登录失败次数过多，请稍后再试", retryAfterSeconds: retryAfter },
        "AUTH_RATE_LIMITED",
        ""
      );
    }

    if (remoteAccessEnabled && !authConfigured) {
      reply.status(401);
      return envelope(
        false,
        { message: "远程模式未配置 API_TOKEN，请先在开服机配置 API_TOKEN 后重启服务" },
        "AUTH_REQUIRED",
        ""
      );
    }

    if (!authConfigured) {
      return envelope(
        true,
        {
          authenticated: true,
          authMethod: "open" as const,
          csrfToken: null,
        },
        null,
        ""
      );
    }

    const body = req.body as { token?: string; password?: string; secret?: string; remember?: boolean } | null;
    const provided = (
      typeof body?.token === "string"
        ? body.token
        : typeof body?.password === "string"
          ? body.password
          : typeof body?.secret === "string"
            ? body.secret
            : ""
    ).trim();

    if (!verifyCredential(app, provided, apiToken)) {
      app.authFailureLimiter.recordFailure(clientIp);
      reply.status(401);
      return envelope(
        false,
        { message: "访问密钥不正确，请核对后重试" },
        "INVALID_CREDENTIALS",
        ""
      );
    }

    app.authFailureLimiter.clear(clientIp);
    const remember = body?.remember === true;
    const session = app.sessionStore.createSession(remember);
    const cookieHeader = buildSessionCookieHeader(session.sessionId, {
      maxAgeSeconds: session.maxAgeSeconds,
      secure: isSecureRequest(req),
    });
    reply.header("Set-Cookie", cookieHeader);

    return envelope(
      true,
      {
        authenticated: true,
        authMethod: "cookie" as const,
        csrfToken: session.csrfToken,
        expiresAt: new Date(session.expiresAt).toISOString(),
        remember,
      },
      null,
      ""
    );
  });

  app.post("/auth/logout", async (req, reply) => {
    const cookies = parseCookieHeader(req.headers.cookie);
    const sessionId = cookies[SESSION_COOKIE_NAME];
    if (sessionId) {
      app.sessionStore.deleteSession(sessionId);
    }
    reply.header("Set-Cookie", buildClearSessionCookieHeader(isSecureRequest(req)));
    return envelope(true, { message: "已退出登录" }, null, "");
  });

  /**
   * 为需要跨站连接 SSE 的 Bearer 客户端签发 30 秒单次有效票据，
   * 避免将长期管理 API_TOKEN 拼接到 URL query 中。
   */
  app.post("/auth/sse-ticket", async (_req, reply) => {
    const ticket = app.sessionStore.createSseTicket();
    reply.status(200);
    return envelope(true, ticket, null, "");
  });
}
