import { describe, it, expect } from "vitest";
import {
  normalizeHostOverrides,
  normalizeProxyUrl,
} from "../settings/steamcmd-settings.js";
import {
  formatHostsSnippet,
  optimizeSteamHosts,
} from "./network-optimizer.js";

describe("normalizeProxyUrl", () => {
  it("accepts blank and valid http/https URLs", () => {
    expect(normalizeProxyUrl("")).toBe("");
    expect(normalizeProxyUrl("   ")).toBe("");
    expect(normalizeProxyUrl(" http://127.0.0.1:7890 ")).toBe("http://127.0.0.1:7890");
    expect(normalizeProxyUrl("https://proxy.example.com:8443")).toBe("https://proxy.example.com:8443");
  });

  it("rejects invalid URLs and unsupported protocols", () => {
    expect(() => normalizeProxyUrl("not-a-url")).toThrow(/代理地址格式无效/);
    expect(() => normalizeProxyUrl("ftp://127.0.0.1:21")).toThrow(/仅支持 http:\/\/ 或 https:\/\//);
  });
});

describe("normalizeHostOverrides", () => {
  it("normalizes valid hostnames and IPs, skipping blanks", () => {
    expect(
      normalizeHostOverrides({
        "API.STEAMPOWERED.COM": " 23.45.67.89 ",
        "empty.example.com": "",
      }),
    ).toEqual({
      "api.steampowered.com": "23.45.67.89",
    });
  });

  it("rejects invalid hostnames or non-IP values", () => {
    expect(() => normalizeHostOverrides({ "bad host": "1.2.3.4" })).toThrow(/无效的域名/);
    expect(() => normalizeHostOverrides({ "api.steampowered.com": "not-an-ip" })).toThrow(/无效的 IP/);
  });
});

describe("formatHostsSnippet", () => {
  it("formats entries and returns empty string when empty", () => {
    expect(formatHostsSnippet({})).toBe("");
    expect(
      formatHostsSnippet({ "api.steampowered.com": "1.2.3.4" }),
    ).toBe("# A3ST Steam Hosts\n1.2.3.4 api.steampowered.com");
  });
});

describe("optimizeSteamHosts", () => {
  it("selects the lowest-latency reachable IP per domain and ignores failed probes", async () => {
    const result = await optimizeSteamHosts({
      resolveCandidates: async (host) => {
        if (host === "api.steampowered.com") {
          return ["1.1.1.1", "2.2.2.2", "3.3.3.3"];
        }
        if (host === "steamcdn-a.akamaihd.net") {
          return ["4.4.4.4"];
        }
        return [];
      },
      probeIp: async (_host, ip) => {
        if (ip === "1.1.1.1") return { ip, ok: false, latencyMs: null, error: "timeout" };
        if (ip === "2.2.2.2") return { ip, ok: true, latencyMs: 120 };
        if (ip === "3.3.3.3") return { ip, ok: true, latencyMs: 35 };
        return { ip, ok: false, latencyMs: null, error: "refused" };
      },
    });

    const apiDomain = result.domains.find((d) => d.host === "api.steampowered.com");
    expect(apiDomain?.bestIp).toBe("3.3.3.3");
    expect(apiDomain?.bestLatencyMs).toBe(35);

    const cdnDomain = result.domains.find((d) => d.host === "steamcdn-a.akamaihd.net");
    expect(cdnDomain?.bestIp).toBeNull();

    expect(result.recommendedOverrides).toEqual({
      "api.steampowered.com": "3.3.3.3",
    });
    expect(result.hostsSnippet).toContain("3.3.3.3 api.steampowered.com");
  });
});
