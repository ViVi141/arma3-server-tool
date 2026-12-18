import * as dns from "node:dns";
import * as net from "node:net";
import { Agent, ProxyAgent, fetch as undiciFetch, type Response as UndiciResponse } from "undici";

const proxyAgentCache = new Map<string, ProxyAgent>();
let configuredProxyUrl = "";
let configuredHostOverrides: Record<string, string> = {};
let customLookupAgent: Agent | null = null;

export function setSteamNetworkConfig(config: {
  proxyUrl?: string;
  hostOverrides?: Record<string, string>;
}): void {
  if (config.proxyUrl !== undefined) {
    configuredProxyUrl = config.proxyUrl.trim();
  }
  if (config.hostOverrides !== undefined) {
    const next: Record<string, string> = {};
    for (const [host, ip] of Object.entries(config.hostOverrides)) {
      const h = host.trim().toLowerCase();
      const v = typeof ip === "string" ? ip.trim() : "";
      if (h && v && net.isIP(v) !== 0) {
        next[h] = v;
      }
    }
    configuredHostOverrides = next;
    if (customLookupAgent) {
      const old = customLookupAgent;
      customLookupAgent = null;
      void old.close().catch(() => {});
    }
  }
}

export function getSteamNetworkConfig(): {
  proxyUrl: string;
  hostOverrides: Record<string, string>;
} {
  return {
    proxyUrl: configuredProxyUrl,
    hostOverrides: { ...configuredHostOverrides },
  };
}

function getCustomLookupAgent(): Agent | null {
  if (Object.keys(configuredHostOverrides).length === 0) {
    return null;
  }
  if (!customLookupAgent) {
    const overrides = { ...configuredHostOverrides };
    customLookupAgent = new Agent({
      connect: {
        lookup: (hostname, options, callback) => {
          const overrideIp = overrides[hostname.toLowerCase()];
          if (overrideIp) {
            const family = net.isIP(overrideIp);
            if (family === 4 || family === 6) {
              if ((options as dns.LookupAllOptions)?.all) {
                (callback as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(
                  null,
                  [{ address: overrideIp, family }],
                );
              } else {
                (callback as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
                  null,
                  overrideIp,
                  family,
                );
              }
              return;
            }
          }
          dns.lookup(hostname, options, callback as never);
        },
      },
    });
  }
  return customLookupAgent;
}

function getProxyAgent(proxyUrl: string): ProxyAgent {
  let agent = proxyAgentCache.get(proxyUrl);
  if (!agent) {
    agent = new ProxyAgent(proxyUrl);
    proxyAgentCache.set(proxyUrl, agent);
  }
  return agent;
}

export async function closeProxyAgents(): Promise<void> {
  const agents = Array.from(proxyAgentCache.values());
  proxyAgentCache.clear();
  const lookupAgent = customLookupAgent;
  customLookupAgent = null;
  await Promise.allSettled([
    ...agents.map((agent) => agent.close()),
    ...(lookupAgent ? [lookupAgent.close()] : []),
  ]);
}

function resolveProxyUrl(): string | undefined {
  if (configuredProxyUrl) {
    return configuredProxyUrl;
  }
  const fromEnv =
    process.env.https_proxy ||
    process.env.HTTPS_PROXY ||
    process.env.http_proxy ||
    process.env.HTTP_PROXY;
  if (!fromEnv || !fromEnv.trim()) {
    return undefined;
  }
  return fromEnv.trim();
}

export interface ProxyFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export async function proxyFetch(url: string, init?: ProxyFetchInit): Promise<UndiciResponse> {
  const proxyUrl = resolveProxyUrl();
  let timeoutMs = 20000;
  if (init && init.timeoutMs !== undefined) {
    timeoutMs = init.timeoutMs;
  }
  const signal = AbortSignal.timeout(timeoutMs);

  const requestInit = {
    method: init?.method,
    headers: init?.headers,
    body: init?.body,
    signal,
  };

  if (proxyUrl) {
    const dispatcher = getProxyAgent(proxyUrl);
    return undiciFetch(url, {
      ...requestInit,
      dispatcher,
    });
  }

  const lookupDispatcher = getCustomLookupAgent();
  if (lookupDispatcher) {
    return undiciFetch(url, {
      ...requestInit,
      dispatcher: lookupDispatcher,
    });
  }

  return undiciFetch(url, requestInit);
}

export function describeNetworkError(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const parts: string[] = [error.message];
  const withCause = error as Error & { cause?: unknown };
  if (withCause.cause instanceof Error) {
    parts.push(withCause.cause.message);
    const coded = withCause.cause as Error & { code?: string };
    if (coded.code) {
      parts.push(coded.code);
    }
  }
  return parts.join(" — ");
}
