import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AuditEntry, AuditLog } from "./audit-log.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** 高频且无审计价值的写请求。 */
const SKIPPED_ROUTES = new Set([
  "/api/v1/auth/sse-ticket",
  "/api/v1/servers/:uuid/monitoring/ingest",
]);
const FAILURE_LOG_INTERVAL_MS = 10_000;
const RATE_LIMIT_NOTICE_INTERVAL_MS = 60 * 60_000;
const MAX_TRACKED_KEYS = 5000;

export function isLoopbackIp(ip: string): boolean {
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1" || ip === "unknown";
}

function cleanText(value: string, max: number): string {
  return value.replace(/[\r\n\u0000]/g, " ").slice(0, max);
}

function userAgentOf(request: FastifyRequest): string {
  const value = request.headers["user-agent"];
  return typeof value === "string" ? value : "";
}

export interface AuditHookOptions {
  audit: AuditLog;
  isAdminAuthConfigured: () => boolean;
  now?: () => number;
}

/**
 * 管理操作审计：
 * - 记录所有写请求（含失败）、认证失败 / 被限流（按 IP 节流）；
 * - 从未见过的非本机 IP 首次成功认证时额外记录，并发出安全告警；
 * - 认证被限流时每个 IP 每小时最多告警一次。
 * 只记录路由模板与元数据，不记录请求体、查询串和凭据。
 */
export function registerAudit(app: FastifyInstance, options: AuditHookOptions): void {
  const { audit, isAdminAuthConfigured } = options;
  const now = options.now ?? Date.now;
  const lastFailureLog = new Map<string, number>();
  const lastNotice = new Map<string, number>();

  const remember = (map: Map<string, number>, key: string): void => {
    if (map.size >= MAX_TRACKED_KEYS) {
      map.clear();
    }
    map.set(key, now());
  };

  /** 同一 key 在冷却期内只告警一次；队列写入失败只记日志，不影响请求。 */
  const securityNotify = (key: string, subject: string, text: string, cooldownMs: number): void => {
    const last = lastNotice.get(key);
    if (last !== undefined && now() - last < cooldownMs) {
      return;
    }
    remember(lastNotice, key);
    try {
      app.operations.enqueueSecurityNotice(subject, text);
    } catch {
      app.log.error("安全告警入队失败");
    }
  };
  app.decorate("audit", audit);
  app.decorate("securityNotify", securityNotify);

  app.addHook("onResponse", async (request, reply) => {
    const url = request.url.split("?")[0] ?? request.url;
    if (!url.startsWith("/api/")) {
      return;
    }
    const status = reply.statusCode;
    const method = request.method.toUpperCase();
    const route = cleanText(request.routeOptions?.url ?? url, 200);
    const ip = request.ip || "unknown";
    const ua = userAgentOf(request);
    const failed = status === 401 || status === 403 || status === 429;
    const loginOk =
      method === "POST" && route === "/api/v1/auth/login" && status === 200 && isAdminAuthConfigured();
    const authMethod = request.authMethod && request.authMethod !== "open" ? request.authMethod : "none";
    const auth = loginOk ? "login" : authMethod;
    const base = { ip, method, route, status, auth, userAgent: ua };

    // 先判断是否新来源：后续 record 会把 IP 标记为已知。
    if (auth !== "none" && status < 400 && !isLoopbackIp(ip) && !audit.hasSeenIp(ip)) {
      audit.record({ ...base, action: "auth.new_ip", detail: "该 IP 首次成功认证" });
      securityNotify(
        `new-ip|${ip}`,
        "[A3ST] 安全告警：新来源 IP 的管理访问",
        [
          `来源 IP：${ip}`,
          `认证方式：${auth}`,
          `请求：${method} ${route}`,
          `User-Agent：${cleanText(ua, 120) || "无"}`,
          "这是该 IP 首次通过认证。如非本人操作，请立即更换 API_TOKEN 并检查审计日志。",
        ].join("\n"),
        0
      );
    }

    if (!SAFE_METHODS.has(method) && !SKIPPED_ROUTES.has(route)) {
      audit.record({ ...base, action: `${method} ${route}` });
    } else if (failed) {
      const key = `${ip}|${status}`;
      const last = lastFailureLog.get(key);
      if (last === undefined || now() - last >= FAILURE_LOG_INTERVAL_MS) {
        remember(lastFailureLog, key);
        audit.record({ ...base, action: `denied ${method} ${route}` });
      }
    }

    if (status === 429) {
      securityNotify(
        `rate-limit|${ip}`,
        "[A3ST] 安全告警：认证失败过多，来源已被限流",
        [
          `来源 IP：${ip}`,
          `最后请求：${method} ${route}`,
          `User-Agent：${cleanText(ua, 120) || "无"}`,
          "短时间内认证失败次数超限，可能是暴力破解。若服务暴露在公网，请确认 Token 足够随机并考虑改为 VPN 访问。",
        ].join("\n"),
        RATE_LIMIT_NOTICE_INTERVAL_MS
      );
    }
  });
}

export type { AuditEntry };
