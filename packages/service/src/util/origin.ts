const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function splitEnvList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function extraAllowedOrigins(): string[] {
  return splitEnvList(process.env.A3ST_ALLOWED_ORIGINS);
}

function extraAllowedHostnames(): string[] {
  return splitEnvList(process.env.A3ST_ALLOWED_HOSTS).map((item) => item.toLowerCase());
}

function parseOrigin(origin: string): URL | null {
  try {
    return new URL(origin);
  } catch {
    return null;
  }
}

export interface OriginPolicyOptions {
  /**
   * 是否放行 `Origin: null`（Electron file:// 界面、沙箱 iframe、data: 页面都会带它）。
   * 默认 true 以兼容旧调用；服务未配置任何鉴权时必须传 false，
   * 否则任意网页借沙箱 iframe 即可跨域读写本机 API。
   */
  allowNullOrigin?: boolean;
}

/**
 * CORS 白名单：浏览器页面是否允许读取本服务响应。
 * 允许：无 Origin（非浏览器客户端）、file:// 界面（Origin: null，受 allowNullOrigin 控制）、
 * 回环地址、Capacitor WebView（capacitor://localhost），以及 A3ST_ALLOWED_ORIGINS 显式配置的来源。
 */
export function isAllowedCorsOrigin(
  origin: string | undefined,
  options: OriginPolicyOptions = {}
): boolean {
  if (!origin) {
    return true;
  }
  if (origin === "null") {
    return options.allowNullOrigin ?? true;
  }
  if (extraAllowedOrigins().includes(origin)) {
    return true;
  }
  const url = parseOrigin(origin);
  if (!url) {
    return false;
  }
  if (url.protocol === "http:" || url.protocol === "https:") {
    return LOOPBACK_HOSTNAMES.has(url.hostname.toLowerCase());
  }
  if (url.protocol === "capacitor:" && url.hostname.toLowerCase() === "localhost") {
    return true;
  }
  return false;
}

/**
 * 请求来源校验：阻止任意网页驱动本机 API（含无预检的简单请求）。
 * 同源放行——浏览器直接访问 LAN 地址时 Origin 与 Host 一致，例如
 * http://192.168.1.5:19580 打开的界面调用同一地址的接口。
 *
 * 注意：同源放行本身挡不住 DNS 重绑定（攻击者域名解析到 127.0.0.1 后 Origin 与 Host 仍一致），
 * 无鉴权的本机模式须配合 {@link isAllowedLoopbackHostHeader}。
 */
export function isAllowedRequestOrigin(
  origin: string | undefined,
  requestHost: string | undefined,
  options: OriginPolicyOptions = {}
): boolean {
  if (!origin) {
    return true;
  }
  if (isAllowedCorsOrigin(origin, options)) {
    return true;
  }
  if (origin === "null") {
    return false;
  }
  const url = parseOrigin(origin);
  if (!url || !requestHost) {
    return false;
  }
  return url.host.toLowerCase() === requestHost.toLowerCase();
}

/**
 * 提取 Host 请求头中的主机名（去掉端口，保留 IPv6 方括号）；无法解析返回 null。
 */
export function parseHostHeaderHostname(hostHeader: string): string | null {
  try {
    return new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * DNS 重绑定防护：服务只绑定回环且未配置鉴权时，Host 必须是回环主机名
 * （或 A3ST_ALLOWED_HOSTS 显式列出的主机名）。缺失 Host（HTTP/1.0 脚本）不拦截。
 */
export function isAllowedLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (hostHeader === undefined) {
    return true;
  }
  const hostname = parseHostHeaderHostname(hostHeader);
  if (!hostname) {
    return false;
  }
  return LOOPBACK_HOSTNAMES.has(hostname) || extraAllowedHostnames().includes(hostname);
}
