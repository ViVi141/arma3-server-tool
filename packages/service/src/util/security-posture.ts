import { isLoopbackHost } from "./host.js";
import type { TrustProxySetting } from "./trust-proxy.js";

export type PostureLevel = "ok" | "info" | "warn" | "critical";

export interface PostureFinding {
  code: string;
  level: PostureLevel;
  message: string;
}

export interface PostureInput {
  host: string;
  apiToken: string;
  adminPasswordConfigured: boolean;
  trustProxy: TrustProxySetting;
  allowQueryToken: boolean;
  /** A3ST_ALLOW_CUSTOM_EXECUTABLE=1：关闭服务器可执行文件策略。 */
  allowCustomExecutable?: boolean;
}

const MIN_TOKEN_LENGTH = 24;
const MIN_DISTINCT_CHARS = 8;

/**
 * 根据当前部署配置给出安全自检结论。只读取配置，不探测网络，不包含任何秘密原文。
 * 目的是在开放到公网前就把「明文 HTTP、弱 Token、可伪造来源 IP」这类问题摆到明面上。
 */
export function evaluateSecurityPosture(input: PostureInput): PostureFinding[] {
  const findings: PostureFinding[] = [];
  const publicBind = !isLoopbackHost(input.host);
  const token = input.apiToken.trim();
  const authConfigured = Boolean(token) || input.adminPasswordConfigured;
  const proxyDeclared = input.trustProxy !== false;

  if (!authConfigured) {
    findings.push(
      publicBind
        ? {
            code: "AUTH_MISSING_PUBLIC",
            level: "critical",
            message:
              "监听地址不是回环地址，但未配置 API_TOKEN 或管理员密码：所有 API 请求都会被拒绝。请先配置凭据。",
          }
        : {
            code: "AUTH_NONE_LOCAL",
            level: "info",
            message: "未配置鉴权（仅本机模式）。同一台机器上的任何进程都能控制本服务。",
          }
    );
  }

  if (token) {
    const distinct = new Set(token).size;
    if (token.length < MIN_TOKEN_LENGTH || distinct < MIN_DISTINCT_CHARS) {
      findings.push({
        code: "TOKEN_WEAK",
        level: publicBind ? "critical" : "warn",
        message: `API_TOKEN 过短或字符种类过少（建议至少 ${MIN_TOKEN_LENGTH} 位随机字符）。拿到它等同于获得主机上的任意程序执行权限。`,
      });
    }
  }

  if (publicBind && !proxyDeclared) {
    findings.push({
      code: "PLAIN_HTTP_PUBLIC",
      level: "warn",
      message:
        "服务监听在非回环地址且未配置 A3ST_TRUST_PROXY：Token、Cookie 将以明文 HTTP 传输。请改为监听 127.0.0.1 并用 HTTPS 反向代理，或仅通过 VPN 访问。",
    });
  }

  if (publicBind && input.trustProxy === true) {
    findings.push({
      code: "TRUST_PROXY_ALL",
      level: "warn",
      message:
        "A3ST_TRUST_PROXY=true 且监听非回环地址：若服务端口能被直接访问，攻击者可伪造 X-Forwarded-For 绕过限流并污染审计日志。请改为监听 127.0.0.1，或把 A3ST_TRUST_PROXY 设为代理的具体 IP / 跳数。",
    });
  }

  if (input.allowQueryToken) {
    findings.push({
      code: "QUERY_TOKEN_ENABLED",
      level: "warn",
      message:
        "已启用 A3ST_ALLOW_QUERY_TOKEN：URL 中的 ?token= 会进入反代日志、浏览器历史与 Referer。仅为兼容旧脚本时开启，并尽快迁移到 Authorization 头。",
    });
  }

  if (input.allowCustomExecutable) {
    findings.push({
      code: "CUSTOM_EXECUTABLE_ALLOWED",
      level: "warn",
      message:
        "已启用 A3ST_ALLOW_CUSTOM_EXECUTABLE：服务器可执行文件不再限制在服务器目录内、不再限制文件名。拿到管理凭据的人可以让主机运行任意程序。",
    });
  }

  if (!findings.some((item) => item.level === "warn" || item.level === "critical")) {
    findings.push({
      code: "OK",
      level: "ok",
      message: "未发现配置层面的明显风险。仍请确保反代启用 HTTPS、使用低权限系统账户运行本服务。",
    });
  }
  return findings;
}
