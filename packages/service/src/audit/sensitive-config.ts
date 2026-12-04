import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ServerConfigPackage } from "../types/config.js";

function shorten(value: string): string {
  const clean = value.replace(/[\r\n\u0000]/g, " ");
  return clean.length > 120 ? `${clean.slice(0, 117)}...` : clean;
}

/**
 * `server.executable` 会被 Service 直接 spawn，修改它等同于换掉主机上被执行的程序，
 * 因此无论来自 PUT 还是 PATCH，只要值变化就写审计并发安全告警。
 */
export function noteSensitiveConfigChange(
  app: FastifyInstance,
  request: FastifyRequest,
  uuid: string,
  before: ServerConfigPackage | null,
  after: ServerConfigPackage
): void {
  const previous = before?.server?.executable ?? "";
  const next = after.server?.executable ?? "";
  if (previous === next) {
    return;
  }
  const route = request.routeOptions?.url ?? request.url.split("?")[0] ?? request.url;
  const ip = request.ip || "unknown";
  const ua = typeof request.headers["user-agent"] === "string" ? request.headers["user-agent"] : "";
  const authMethod = request.authMethod ?? "none";
  app.audit.record({
    ip,
    method: request.method.toUpperCase(),
    route,
    status: 200,
    auth: authMethod === "open" ? "none" : authMethod,
    userAgent: ua,
    action: "config.executable_changed",
    detail: `${uuid}: "${shorten(previous)}" -> "${shorten(next)}"`,
  });
  app.securityNotify(
    `exe|${uuid}`,
    "[A3ST] 安全告警：服务器可执行文件被修改",
    [
      `实例：${uuid}`,
      `原值：${shorten(previous) || "（默认）"}`,
      `新值：${shorten(next) || "（默认）"}`,
      `来源 IP：${ip}`,
      `认证方式：${authMethod}`,
      "该字段会被服务直接执行。如非本人操作，请立即更换 API_TOKEN 并回滚配置。",
    ].join("\n"),
    60_000
  );
}
