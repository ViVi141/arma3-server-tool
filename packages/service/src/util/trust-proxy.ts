export type TrustProxySetting = boolean | number | string | string[];

/**
 * 解析 A3ST_TRUST_PROXY：
 * - 未设置 / 空 / false / 0 / no：不信任任何代理（默认，req.ip 为真实对端）；
 * - true / yes / on：信任所有代理（仅限服务只能经由可信反代访问时使用）；
 * - 正整数 N：信任最近 N 跳代理；
 * - 其他：逗号分隔的代理 IP / CIDR 列表。
 */
export function parseTrustProxy(value: string | undefined): TrustProxySetting {
  const text = (value ?? "").trim();
  if (!text) {
    return false;
  }
  const lower = text.toLowerCase();
  if (lower === "false" || lower === "no" || lower === "off" || lower === "0") {
    return false;
  }
  if (lower === "true" || lower === "yes" || lower === "on") {
    return true;
  }
  if (/^\d+$/.test(text)) {
    return Number.parseInt(text, 10);
  }
  const list = text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return list.length > 0 ? list : false;
}
