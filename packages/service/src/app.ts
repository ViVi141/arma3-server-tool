import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as path from "node:path";
import { AuditLog } from "./audit/audit-log.js";
import { registerAudit } from "./audit/audit-hook.js";
import { evaluateSecurityPosture } from "./util/security-posture.js";
import { customExecutableAllowed } from "./config/executable-policy.js";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { processManager } from "./process/index.js";
import { ConfigStore } from "./config/index.js";
import { ConfigSnapshotStore } from "./config/snapshot.js";
import { SteamCmdManager } from "./steamcmd/index.js";
import { ModScanner } from "./mods/index.js";
import { MonitoringDb } from "./monitoring/index.js";
import { Scheduler } from "./scheduling/index.js";
import { asyncTaskManager } from "./task/index.js";
import { RptLogReader } from "./logs/index.js";
import { SseManager } from "./api/sse.js";
import { UiSettingsStore } from "./settings/ui-settings.js";
import { ModScanPathStore } from "./mods/scan-path-store.js";
import { SteamCmdSettingsStore } from "./settings/steamcmd-settings.js";
import { applySteamCmdSettings } from "./settings/apply-steamcmd-settings.js";
import { stopAllHeadlessClients } from "./process/headless.js";
import { closeProxyAgents } from "./steamcmd/proxy-fetch.js";
import { ServerHealthService } from "./health/service.js";
import { OperationsStore } from "./operations/store.js";
import { EmailNotifier } from "./operations/email.js";
import { WebhookNotifier } from "./operations/webhook.js";
import { wireHealthEvents } from "./operations/health-events.js";
import { MaintenancePlanner } from "./maintenance/planner.js";
import { MaintenanceExecutor } from "./maintenance/executor.js";
import { ServiceMaintenanceAdapter } from "./maintenance/adapter.js";
import { MaintenanceAutoScheduler } from "./maintenance/auto-scheduler.js";
import { closeAllRconSessions } from "./rcon/session.js";
import { AuthFailureLimiter } from "./util/auth-rate-limit.js";
import {
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  SessionStore,
} from "./util/session-store.js";

export interface ServiceOptions {
  port: number;
  host: string;
  dataDir: string;
  apiToken?: string;
  adminPasswordHash?: string;
  opsReadToken?: string;
  webDistDir?: string;
  logStream?: NodeJS.WritableStream;
  /**
   * 反向代理信任设置，未提供时读取 A3ST_TRUST_PROXY（默认不信任）。
   * 仅在服务只能经由可信反代访问时开启，否则 X-Forwarded-* 可被客户端伪造。
   */
  trustProxy?: TrustProxySetting;
  /**
   * 是否接受 URL 中的 ?token=（会进入反代日志、浏览器历史与 Referer）。
   * 未提供时读取 A3ST_ALLOW_QUERY_TOKEN=1，默认关闭；仅为兼容旧脚本。
   */
  allowQueryToken?: boolean;
}

const TOKEN_COMPARE_KEY = randomBytes(32);

export function redactQueryToken(url: string): string {
  return url.replace(/([?&](?:token|ticket)=)[^&#]*/gi, "$1***");
}

export function safeTokenEquals(provided: unknown, expected: string): boolean {
  if (typeof provided !== "string" || !expected) {
    return false;
  }
  const a = createHmac("sha256", TOKEN_COMPARE_KEY).update(provided, "utf8").digest();
  const b = createHmac("sha256", TOKEN_COMPARE_KEY).update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

import { isLoopbackHost } from "./util/host.js";
import { isAllowedCorsOrigin, isAllowedLoopbackHostHeader, isAllowedRequestOrigin } from "./util/origin.js";
import { parseTrustProxy, type TrustProxySetting } from "./util/trust-proxy.js";

const LISTEN_RETRY_CODES = new Set(["EADDRINUSE", "EACCES", "EADDRNOTAVAIL"]);

async function listenWithRetry(
  app: FastifyInstance,
  port: number,
  host: string
): Promise<void> {
  const attempts = 15;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await app.listen({ port, host });
      return;
    } catch (error) {
      lastError = error;
      let code = "";
      if (error instanceof Error && "code" in error) {
        code = String((error as NodeJS.ErrnoException).code ?? "");
      }
      const retryable = LISTEN_RETRY_CODES.has(code);
      if (!retryable || attempt === attempts) {
        app.log.error(error);
        throw error;
      }
      app.log.error(`Listen ${host}:${port} failed (${code}), retry ${attempt}/${attempts}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw lastError;
}

export async function createService(options: ServiceOptions) {
  const opsReadToken = (options.opsReadToken ?? process.env.A3ST_OPS_READ_TOKEN ?? "").trim();
  if (opsReadToken && safeTokenEquals(opsReadToken, options.apiToken?.trim() ?? "")) throw new Error("只读运维 Token 必须与管理 Token 不同");
  const app = Fastify({
    // Fastify 运行时支持数字（信任跳数），但其类型声明遗漏了 number。
    trustProxy: (options.trustProxy ??
      parseTrustProxy(process.env.A3ST_TRUST_PROXY)) as FastifyServerOptions["trustProxy"],
    logger: {
      redact: {
        paths: [
          "req.headers.authorization",
          'req.headers["x-api-key"]',
          "req.headers.cookie",
          'res.headers["set-cookie"]',
        ],
        censor: "[REDACTED]",
      },
      serializers: {
        req(request) {
          const acceptVersion = request.headers?.["accept-version"];
          return {
            method: request.method,
            url: redactQueryToken(request.url),
            version: typeof acceptVersion === "string" ? acceptVersion : undefined,
            host: request.host,
            remoteAddress: request.ip,
            remotePort: request.socket?.remotePort,
          };
        },
      },
      ...(options.logStream ? { stream: options.logStream } : {}),
    },
  });

  // Instantiate services
  const configStore = new ConfigStore(options.dataDir);
  const snapshotStore = new ConfigSnapshotStore(options.dataDir);
  const steamCmd = new SteamCmdManager(options.dataDir, {
    applicationBase: process.cwd(),
    userDataDirectory: options.dataDir,
  });
  const modScanner = new ModScanner();
  const monitorDb = new MonitoringDb(options.dataDir);
  await monitorDb.waitReady();
  const operations = new OperationsStore(options.dataDir, () => Date.now(), () => {
    const values: string[] = [options.apiToken ?? "", opsReadToken, process.env.A3ST_SMTP_PASSWORD ?? ""];
    for (const [name, value] of Object.entries(process.env)) {
      if (name.startsWith("A3ST_WEBHOOK_") && name !== "A3ST_WEBHOOK_ALLOW_HTTP" && value) values.push(value);
    }
    for (const { uuid } of configStore.listServers()) {
      const cfg = configStore.load(uuid);
      for (const value of [cfg?.battleye?.rconPassword, cfg?.basic?.password, cfg?.basic?.passwordAdmin, cfg?.basic?.passwordCommand]) {
        if (typeof value === "string" && value) values.push(value);
      }
    }
    return values;
  });
  try { await operations.waitReady(); }
  catch (error) { monitorDb.close(); throw error; }
  const scheduler = new Scheduler();
  const rptLogReader = new RptLogReader();
  const uiSettingsStore = new UiSettingsStore(options.dataDir);
  const modScanPathStore = new ModScanPathStore(options.dataDir);
  const steamCmdSettingsStore = new SteamCmdSettingsStore(options.dataDir);

  applySteamCmdSettings(
    steamCmd,
    steamCmdSettingsStore.load(),
    modScanPathStore.list().map((entry) => entry.modulePath),
  );

  // Decorate
  app.decorate("configStore", configStore);
  app.decorate("snapshotStore", snapshotStore);
  app.decorate("processManager", processManager);
  app.decorate("steamCmd", steamCmd);
  app.decorate("modScanner", modScanner);
  app.decorate("monitorDb", monitorDb);
  app.decorate("scheduler", scheduler);
  app.decorate("rptLogReader", rptLogReader);
  app.decorate("uiSettingsStore", uiSettingsStore);
  app.decorate("modScanPathStore", modScanPathStore);
  app.decorate("steamCmdSettingsStore", steamCmdSettingsStore);
  app.decorate("asyncTaskManager", asyncTaskManager);
  app.decorate("dataDir", options.dataDir);
  app.decorate("serviceOptions", options);
  const serverHealth = new ServerHealthService(app);
  app.decorate("serverHealth", serverHealth);
  app.decorate("operations", operations);
  const maintenancePlanner = new MaintenancePlanner(app);
  app.decorate("maintenancePlanner", maintenancePlanner);
  const maintenanceAdapter = new ServiceMaintenanceAdapter(app);
  const maintenanceExecutor = new MaintenanceExecutor(operations, maintenanceAdapter);
  app.decorate("maintenanceExecutor", maintenanceExecutor);
  const maintenanceAutoScheduler = new MaintenanceAutoScheduler(app, maintenancePlanner, maintenanceExecutor);
  const unwireHealthEvents = wireHealthEvents(app);
  const emailNotifier = new EmailNotifier(operations, undefined, () => app.log.error("邮件状态落盘失败，保留待发送记录以供重试"));
  const webhookNotifier = new WebhookNotifier(operations, undefined, () => app.log.error("Webhook 状态落盘失败，保留待发送记录以供重试"));
  const operationsPruneTimer = setInterval(() => {
    try { operations.prune(); } catch { app.log.error("运维事件保留清理失败，数据未被宣布清理成功"); }
  }, 3600000);
  operationsPruneTimer.unref();

  // Auth hook
  app.decorateRequest("authenticated", false);
  app.decorateRequest("authMethod", undefined);
  const authFailureLimiter = new AuthFailureLimiter();
  const sessionStore = new SessionStore();
  app.decorate("authFailureLimiter", authFailureLimiter);
  app.decorate("sessionStore", sessionStore);

  const SAFE_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
  const PUBLIC_API_PATHS = new Set([
    "/api/v1/health",
    "/api/v1/actions",
    "/api/v1/auth/status",
    "/api/v1/auth/login",
    "/api/v1/auth/logout",
  ]);

  // 管理凭据（API_TOKEN 或管理员密码哈希）是否已配置；每次请求实时读取，与鉴权判断一致。
  const isAdminAuthConfigured = (): boolean =>
    Boolean(
      (options.apiToken?.trim() ?? "") ||
        (options.adminPasswordHash ?? process.env.A3ST_ADMIN_PASSWORD_HASH ?? "").trim()
    );

  const resolvedTrustProxy = options.trustProxy ?? parseTrustProxy(process.env.A3ST_TRUST_PROXY);
  const allowQueryToken = options.allowQueryToken ?? process.env.A3ST_ALLOW_QUERY_TOKEN === "1";
  const audit = new AuditLog(path.join(options.dataDir, "audit"), {
    onError: () => app.log.error("审计日志写入失败"),
  });
  registerAudit(app, { audit, isAdminAuthConfigured });
  const securityPosture = () => evaluateSecurityPosture({
    host: options.host,
    apiToken: options.apiToken ?? "",
    adminPasswordConfigured: Boolean((options.adminPasswordHash ?? process.env.A3ST_ADMIN_PASSWORD_HASH ?? "").trim()),
    trustProxy: resolvedTrustProxy,
    allowQueryToken,
    allowCustomExecutable: customExecutableAllowed(),
  });
  app.decorate("securityPosture", securityPosture);

  app.addHook("onRequest", async (request, reply) => {
    const pathOnly = request.url.split("?")[0] ?? request.url;
    const clientIp = request.ip || "unknown";
    const adminAuthConfigured = isAdminAuthConfigured();

    if (pathOnly.startsWith("/api/")) {
      // 任意网页不得驱动本机 API：Origin 不在白名单（且非同源）直接拒绝，
      // 覆盖无需 CORS 预检的简单请求（表单 POST 等）。
      // 无鉴权时连 Origin: null（沙箱 iframe / data: 页面）也拒绝，仅有凭据时才兼容 file:// 界面。
      if (
        !isAllowedRequestOrigin(request.headers.origin, request.headers.host, {
          allowNullOrigin: adminAuthConfigured,
        })
      ) {
        reply.status(403).send({
          success: false,
          message: "Forbidden: origin not allowed",
          code: "ORIGIN_NOT_ALLOWED",
        });
        return;
      }

      // DNS 重绑定防护：本机无鉴权时，攻击者域名解析到 127.0.0.1 后 Origin 与 Host 仍一致，
      // 必须额外要求 Host 是回环主机名（或 A3ST_ALLOWED_HOSTS 白名单）。
      if (
        !adminAuthConfigured &&
        isLoopbackHost(options.host) &&
        !isAllowedLoopbackHostHeader(request.headers.host)
      ) {
        reply.status(403).send({
          success: false,
          message:
            "Forbidden: host not allowed in unauthenticated local mode (configure API_TOKEN or A3ST_ALLOWED_HOSTS)",
          code: "HOST_NOT_ALLOWED",
        });
        return;
      }
    }

    // 静态 UI（/, /assets/*）不能要求 Bearer：浏览器直接打开页面时没有 Authorization。
    if (!pathOnly.startsWith("/api/")) {
      (request as { authenticated: boolean }).authenticated = true;
      return;
    }

    if (PUBLIC_API_PATHS.has(pathOnly)) {
      return;
    }

    const token = options.apiToken?.trim() ?? "";
    const passwordHashConfigured = Boolean(
      (options.adminPasswordHash ?? process.env.A3ST_ADMIN_PASSWORD_HASH ?? "").trim()
    );
    const authConfigured = Boolean(token || passwordHashConfigured);
    const publicBind = !isLoopbackHost(options.host);
    const auth = request.headers.authorization;
    const bearerToken = auth?.startsWith("Bearer ") ? auth.slice(7) : undefined;
    const query = request.query as { token?: string; ticket?: string };

    const markAuthed = (
      method: "open" | "cookie" | "bearer" | "api_key" | "query_token" | "sse_ticket" | "read_only"
    ) => {
      authFailureLimiter.clear(clientIp);
      request.authenticated = true;
      request.authMethod = method;
    };

    const rejectUnauthorized = (message: string, code?: string) => {
      authFailureLimiter.recordFailure(clientIp);
      reply.status(401).send({
        success: false,
        message,
        ...(code ? { code } : {}),
      });
    };

    // 连续鉴权失败按 IP 限流，覆盖管理 Token、只读运维 Token 与密码登录。
    if ((authConfigured || opsReadToken) && authFailureLimiter.shouldBlock(clientIp)) {
      reply.header("Retry-After", String(authFailureLimiter.retryAfterSeconds(clientIp)));
      reply.status(429).send({
        success: false,
        message: "Too many authentication failures; try again later",
        code: "AUTH_RATE_LIMITED",
      });
      return;
    }

    const readOnlyCredential = safeTokenEquals(bearerToken, opsReadToken) || safeTokenEquals(request.headers["x-api-key"], opsReadToken);
    if (readOnlyCredential || safeTokenEquals(query.token, opsReadToken)) {
      const allowed = readOnlyCredential && !safeTokenEquals(query.token, opsReadToken) && request.method === "GET" && (
        pathOnly === "/api/v1/ops/events" || /^\/api\/v1\/servers\/[^/]+\/health$/.test(pathOnly) || /^\/api\/v1\/ops\/maintenance\/[^/]+$/.test(pathOnly)
      );
      if (!allowed) return reply.status(403).send({ success: false, error: "OPS_READ_ONLY", message: "此 Token 仅允许事件、健康和维护结果查询，且不能通过 URL 传递" });
      markAuthed("read_only");
      return;
    }

    // 公网/非本机绑定且未配置 API_TOKEN：拒绝一切管理能力（健康检查除外）。
    if (publicBind && !authConfigured) {
      rejectUnauthorized("Unauthorized: non-loopback bind requires API_TOKEN", "AUTH_REQUIRED");
      return;
    }

    if (!authConfigured) {
      markAuthed("open");
      return;
    }
    if (token && safeTokenEquals(bearerToken, token)) {
      markAuthed("bearer");
      return;
    }
    if (token && safeTokenEquals(request.headers["x-api-key"], token)) {
      markAuthed("api_key");
      return;
    }

    // HttpOnly 会话 Cookie 鉴权（现代浏览器同源/可信源免手填 Token 方案）。
    const cookies = parseCookieHeader(request.headers.cookie);
    const session = sessionStore.getSession(cookies[SESSION_COOKIE_NAME]);
    if (session) {
      if (request.headers.origin === "null") {
        reply.status(403).send({
          success: false,
          message: "Forbidden: null origin cannot use session cookies",
          code: "ORIGIN_NOT_ALLOWED",
        });
        return;
      }
      if (!SAFE_HTTP_METHODS.has(request.method.toUpperCase())) {
        const csrfHeader = request.headers["x-a3st-csrf"];
        if (!safeTokenEquals(csrfHeader, session.csrfToken)) {
          reply.status(403).send({
            success: false,
            message: "Forbidden: invalid or missing CSRF token",
            code: "CSRF_TOKEN_INVALID",
          });
          return;
        }
      }
      markAuthed("cookie");
      return;
    }

    // 一次性 30 秒 SSE 票据（仅限 GET /api/v1/steamcmd/stream，用后即毁）。
    if (
      pathOnly === "/api/v1/steamcmd/stream" &&
      request.method.toUpperCase() === "GET" &&
      query.ticket &&
      sessionStore.consumeSseTicket(query.ticket)
    ) {
      markAuthed("sse_ticket");
      return;
    }

    // 兼容旧版客户端/脚本的 ?token=（勿记入日志；浏览器端已迁移至 HttpOnly Cookie 与一次性票据）。
    if (token && safeTokenEquals(query.token, token)) {
      if (!allowQueryToken) {
        // 令牌本身是对的，但 URL 里的令牌会泄露到日志 / 历史 / Referer；明确告知改用 Authorization 头。
        reply.status(401).send({
          success: false,
          message: "URL 中的 ?token= 已默认禁用，请改用 Authorization: Bearer 头（或设置 A3ST_ALLOW_QUERY_TOKEN=1 临时兼容）",
          code: "QUERY_TOKEN_DISABLED",
        });
        return;
      }
      markAuthed("query_token");
      return;
    }
    rejectUnauthorized("Unauthorized");
  });

  // 安全响应头与 API 禁止缓存策略。
  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    if (request.url.startsWith("/api/") && !reply.getHeader("cache-control")) {
      reply.header("Cache-Control", "no-store");
    }
    const acao = reply.getHeader("access-control-allow-origin");
    if (typeof acao === "string" && acao !== "*") {
      reply.header("Access-Control-Allow-Credentials", "true");
      const existingVary = reply.getHeader("vary");
      if (!existingVary) {
        reply.header("Vary", "Origin");
      } else if (typeof existingVary === "string" && !existingVary.toLowerCase().includes("origin")) {
        reply.header("Vary", `${existingVary}, Origin`);
      }
    }
    return payload;
  });

  // CORS 白名单：回环地址 / Capacitor / file://（Origin: null）/ A3ST_ALLOWED_ORIGINS。
  // 其他站点不返回 CORS 头（浏览器读不到响应），并由 onRequest 直接拒绝。
  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) {
        cb(null, "*");
        return;
      }
      // 无鉴权时 Origin: null 不得获得 CORS 放行（否则沙箱 iframe 可读取本机 API 响应）。
      const allowNullOrigin = isAdminAuthConfigured();
      if (origin === "null") {
        cb(null, allowNullOrigin ? "*" : false);
        return;
      }
      cb(null, isAllowedCorsOrigin(origin, { allowNullOrigin }) ? origin : false);
    },
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Authorization", "Content-Type", "X-Api-Key", "X-A3ST-CSRF", "Accept"],
  });
  await app.register(multipart, { limits: { fileSize: 100 * 1024 * 1024 } }); // 100MB
  app.addContentTypeParser("text/html", { parseAs: "string" }, (_req, body, done) => {
    done(null, body);
  });

  // Wire SSE to SteamCMD events (per-service instance to avoid listener leaks)
  const instanceSseManager = new SseManager();
  instanceSseManager.wireSteamCmd(steamCmd);

  app.addHook("onClose", async () => {
    scheduler.clear();
    sessionStore.clear();
    // 取消维护后仍需完成恢复；不能先关闭它依赖的 Steam 队列、健康采样和数据库。
    await maintenanceAutoScheduler.close();
    await maintenanceExecutor.close();
    await Promise.all([maintenancePlanner.close(), steamCmd.close()]);
    unwireHealthEvents();
    serverHealth.close();
    clearInterval(operationsPruneTimer);
    await emailNotifier.close();
    await webhookNotifier.close();
    operations.close();
    instanceSseManager.unwireSteamCmd(steamCmd);
    instanceSseManager.closeAll();
    stopAllHeadlessClients({ skipLocked: true, preservePids: maintenanceAdapter.restoredHeadlessPids() });
    closeAllRconSessions();
    await closeProxyAgents();
    monitorDb.close();
  });

  // 在监听端口和同步任何 Cron 之前重建维护锁并处理持久批次。
  try { await maintenanceExecutor.initialize(); }
  catch (error) { await app.close(); throw error; }

  // Routes
  await app.register(healthRoutes, { prefix: "/api/v1" });
  instanceSseManager.registerRoutes(app, steamCmd, "/api/v1");
  await app.register(apiRoutes, { prefix: "/api/v1" });

  const webRoot = options.webDistDir || resolveWebRoot();
  if (webRoot) {
    await registerWebStatic(app, webRoot);
  } else {
    app.log.error(
      "Web UI root not found. GET / will return 404 until WEB_ROOT or packages/web/dist is available."
    );
  }

  await listenWithRetry(app, options.port, options.host);
  for (const finding of securityPosture()) {
    const line = `[security:${finding.code}] ${finding.message}`;
    if (finding.level === "critical") app.log.error(line);
    else if (finding.level === "warn") app.log.warn(line);
    else app.log.info(line);
  }
  app.log.info(`Service listening on ${options.host}:${options.port}`);

  const { syncAllCronJobs } = await import("./scheduling/cron-sync.js");
  const cronCount = syncAllCronJobs(app);
  app.log.info(`Cron jobs synced on startup: ${cronCount} job(s)`);
  serverHealth.start();
  emailNotifier.start();
  webhookNotifier.start();
  maintenancePlanner.start();
  maintenanceAutoScheduler.start();

  return app;
}

// Lazy-import route modules at bottom to avoid circular deps
import { healthRoutes } from "./api/health.js";
import { apiRoutes } from "./api/routes.js";
import { registerWebStatic, resolveWebRoot } from "./web-static.js";
