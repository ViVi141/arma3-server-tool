import * as dns from "node:dns";
import * as net from "node:net";
import * as tls from "node:tls";
import { fetch as undiciFetch } from "undici";

export const STEAM_NETWORK_DOMAINS: readonly { host: string; label: string }[] = [
  { host: "api.steampowered.com", label: "Steam Web API（模组详情/更新）" },
  { host: "steamcdn-a.akamaihd.net", label: "SteamCMD 下载 CDN" },
  { host: "steamcommunity.com", label: "Steam 社区（详情回退）" },
  { host: "media.steampowered.com", label: "Steam 媒体/更新资源" },
  { host: "cdn.cloudflare.steamstatic.com", label: "Steam 静态/内容 CDN" },
];

export interface SteamIpProbeResult {
  ip: string;
  ok: boolean;
  latencyMs: number | null;
  error?: string;
}

export interface SteamDomainProbeResult {
  host: string;
  label: string;
  candidates: SteamIpProbeResult[];
  bestIp: string | null;
  bestLatencyMs: number | null;
}

export interface SteamNetworkOptimizeResult {
  checkedAt: string;
  domains: SteamDomainProbeResult[];
  recommendedOverrides: Record<string, string>;
  hostsSnippet: string;
  applied?: boolean;
  message?: string;
}

interface DohJsonResponse {
  Answer?: Array<{ type?: number; data?: string }>;
}

const MAX_CANDIDATES_PER_DOMAIN = 6;
const DOH_TIMEOUT_MS = 4000;
const TLS_PROBE_TIMEOUT_MS = 3500;

function isPublicIpv4(ip: string): boolean {
  if (net.isIPv4(ip) === false) {
    return false;
  }
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a >= 224) return false;
  return true;
}

async function queryDohEndpoint(url: string): Promise<string[]> {
  try {
    const res = await undiciFetch(url, {
      headers: { Accept: "application/dns-json" },
      signal: AbortSignal.timeout(DOH_TIMEOUT_MS),
    });
    if (!res.ok) {
      return [];
    }
    const data = (await res.json()) as DohJsonResponse;
    if (!Array.isArray(data.Answer)) {
      return [];
    }
    const ips: string[] = [];
    for (const ans of data.Answer) {
      if ((ans.type === undefined || ans.type === 1) && typeof ans.data === "string") {
        const ip = ans.data.trim();
        if (isPublicIpv4(ip)) {
          ips.push(ip);
        }
      }
    }
    return ips;
  } catch {
    return [];
  }
}

export async function resolveCandidatesViaDoh(host: string): Promise<string[]> {
  const encoded = encodeURIComponent(host);
  const endpoints = [
    `https://dns.alidns.com/resolve?name=${encoded}&type=A`,
    `https://doh.pub/resolve?name=${encoded}&type=A`,
    `https://cloudflare-dns.com/dns-query?name=${encoded}&type=A`,
  ];

  const [dohBatches, systemIps] = await Promise.all([
    Promise.all(endpoints.map((url) => queryDohEndpoint(url))),
    dns.promises
      .lookup(host, { all: true, family: 4 })
      .then((records) => records.map((r) => r.address).filter(isPublicIpv4))
      .catch(() => [] as string[]),
  ]);

  const seen = new Set<string>();
  for (const batch of dohBatches) {
    for (const ip of batch) {
      seen.add(ip);
      if (seen.size >= MAX_CANDIDATES_PER_DOMAIN) {
        return [...seen];
      }
    }
  }
  for (const ip of systemIps) {
    seen.add(ip);
    if (seen.size >= MAX_CANDIDATES_PER_DOMAIN) {
      break;
    }
  }
  return [...seen];
}

export function probeTlsLatency(
  host: string,
  ip: string,
  timeoutMs = TLS_PROBE_TIMEOUT_MS,
): Promise<SteamIpProbeResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    const socket = tls.connect({
      host: ip,
      port: 443,
      servername: host,
      rejectUnauthorized: true,
    });

    const finish = (result: SteamIpProbeResult) => {
      if (settled) {
        return;
      }
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs, () => {
      finish({ ip, ok: false, latencyMs: null, error: "连接超时" });
    });

    socket.once("secureConnect", () => {
      finish({
        ip,
        ok: true,
        latencyMs: Math.max(1, Date.now() - started),
      });
    });

    socket.once("error", (err) => {
      finish({
        ip,
        ok: false,
        latencyMs: null,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  });
}

export function formatHostsSnippet(overrides: Record<string, string>): string {
  const entries = Object.entries(overrides).filter(([, ip]) => Boolean(ip));
  if (entries.length === 0) {
    return "";
  }
  const lines = ["# A3ST Steam Hosts"];
  for (const [host, ip] of entries) {
    lines.push(`${ip} ${host}`);
  }
  return lines.join("\n");
}

export interface OptimizeSteamHostsDeps {
  resolveCandidates?: (host: string) => Promise<string[]>;
  probeIp?: (host: string, ip: string) => Promise<SteamIpProbeResult>;
}

export async function optimizeSteamHosts(
  deps: OptimizeSteamHostsDeps = {},
): Promise<SteamNetworkOptimizeResult> {
  const resolveCandidates = deps.resolveCandidates ?? resolveCandidatesViaDoh;
  const probeIp = deps.probeIp ?? ((host: string, ip: string) => probeTlsLatency(host, ip));

  const domains = await Promise.all(
    STEAM_NETWORK_DOMAINS.map(async ({ host, label }): Promise<SteamDomainProbeResult> => {
      const ips = await resolveCandidates(host);
      const candidates = await Promise.all(ips.map((ip) => probeIp(host, ip)));
      const sortedOk = candidates
        .filter((c) => c.ok && c.latencyMs !== null)
        .sort((a, b) => (a.latencyMs ?? Infinity) - (b.latencyMs ?? Infinity));
      const best = sortedOk[0] ?? null;
      return {
        host,
        label,
        candidates,
        bestIp: best?.ip ?? null,
        bestLatencyMs: best?.latencyMs ?? null,
      };
    }),
  );

  const recommendedOverrides: Record<string, string> = {};
  for (const domain of domains) {
    if (domain.bestIp) {
      recommendedOverrides[domain.host] = domain.bestIp;
    }
  }

  return {
    checkedAt: new Date().toISOString(),
    domains,
    recommendedOverrides,
    hostsSnippet: formatHostsSnippet(recommendedOverrides),
  };
}
