import { describe, it, expect, afterEach } from "vitest";
import {
  isAllowedCorsOrigin,
  isAllowedLoopbackHostHeader,
  isAllowedRequestOrigin,
} from "./origin.js";

const originalAllowedOrigins = process.env.A3ST_ALLOWED_ORIGINS;

afterEach(() => {
  if (originalAllowedOrigins === undefined) {
    delete process.env.A3ST_ALLOWED_ORIGINS;
  } else {
    process.env.A3ST_ALLOWED_ORIGINS = originalAllowedOrigins;
  }
});

describe("isAllowedCorsOrigin", () => {
  it("allows non-browser and file:// callers", () => {
    expect(isAllowedCorsOrigin(undefined)).toBe(true);
    expect(isAllowedCorsOrigin("null")).toBe(true);
  });

  it("allows loopback and Capacitor origins", () => {
    expect(isAllowedCorsOrigin("http://localhost:5173")).toBe(true);
    expect(isAllowedCorsOrigin("http://127.0.0.1:19580")).toBe(true);
    expect(isAllowedCorsOrigin("https://[::1]:19580")).toBe(true);
    expect(isAllowedCorsOrigin("capacitor://localhost")).toBe(true);
  });

  it("rejects arbitrary websites and malformed origins", () => {
    expect(isAllowedCorsOrigin("https://evil.example")).toBe(false);
    expect(isAllowedCorsOrigin("http://192.168.1.5:19580")).toBe(false);
    expect(isAllowedCorsOrigin("not a url")).toBe(false);
  });

  it("honors A3ST_ALLOWED_ORIGINS entries", () => {
    process.env.A3ST_ALLOWED_ORIGINS = "https://panel.example, http://10.0.0.5:8080";
    expect(isAllowedCorsOrigin("https://panel.example")).toBe(true);
    expect(isAllowedCorsOrigin("http://10.0.0.5:8080")).toBe(true);
    expect(isAllowedCorsOrigin("https://other.example")).toBe(false);
  });
});

describe("allowNullOrigin 选项", () => {
  it("无鉴权模式下拒绝 Origin: null，但仍允许无 Origin 与回环来源", () => {
    expect(isAllowedCorsOrigin("null", { allowNullOrigin: false })).toBe(false);
    expect(isAllowedRequestOrigin("null", "127.0.0.1:19580", { allowNullOrigin: false })).toBe(false);
    expect(isAllowedRequestOrigin(undefined, "127.0.0.1:19580", { allowNullOrigin: false })).toBe(true);
    expect(isAllowedRequestOrigin("http://localhost:5173", "127.0.0.1:19580", { allowNullOrigin: false })).toBe(true);
  });
});

describe("isAllowedLoopbackHostHeader", () => {
  const originalHosts = process.env.A3ST_ALLOWED_HOSTS;

  afterEach(() => {
    if (originalHosts === undefined) {
      delete process.env.A3ST_ALLOWED_HOSTS;
    } else {
      process.env.A3ST_ALLOWED_HOSTS = originalHosts;
    }
  });

  it("允许回环主机名（含端口与 IPv6）以及缺失 Host", () => {
    expect(isAllowedLoopbackHostHeader("127.0.0.1:19580")).toBe(true);
    expect(isAllowedLoopbackHostHeader("localhost")).toBe(true);
    expect(isAllowedLoopbackHostHeader("LOCALHOST:5173")).toBe(true);
    expect(isAllowedLoopbackHostHeader("[::1]:19580")).toBe(true);
    expect(isAllowedLoopbackHostHeader(undefined)).toBe(true);
  });

  it("拒绝重绑定域名、LAN 地址与畸形 Host", () => {
    expect(isAllowedLoopbackHostHeader("evil.example:19580")).toBe(false);
    expect(isAllowedLoopbackHostHeader("127.0.0.1.evil.example")).toBe(false);
    expect(isAllowedLoopbackHostHeader("192.168.1.5:19580")).toBe(false);
    expect(isAllowedLoopbackHostHeader("a b")).toBe(false);
    expect(isAllowedLoopbackHostHeader("")).toBe(false);
  });

  it("遵循 A3ST_ALLOWED_HOSTS 白名单", () => {
    process.env.A3ST_ALLOWED_HOSTS = "panel.local, Nas.Lan";
    expect(isAllowedLoopbackHostHeader("panel.local:19580")).toBe(true);
    expect(isAllowedLoopbackHostHeader("nas.lan")).toBe(true);
    expect(isAllowedLoopbackHostHeader("other.local")).toBe(false);
  });
});

describe("isAllowedRequestOrigin", () => {
  it("allows missing origin and whitelisted origins", () => {
    expect(isAllowedRequestOrigin(undefined, "127.0.0.1:19580")).toBe(true);
    expect(isAllowedRequestOrigin("null", "127.0.0.1:19580")).toBe(true);
    expect(isAllowedRequestOrigin("http://localhost:5173", "127.0.0.1:19580")).toBe(true);
  });

  it("allows same-origin LAN requests", () => {
    // 浏览器直接打开 http://192.168.1.5:19580 时 Origin 与 Host 一致，必须放行。
    expect(isAllowedRequestOrigin("http://192.168.1.5:19580", "192.168.1.5:19580")).toBe(true);
  });

  it("rejects cross-origin requests", () => {
    expect(isAllowedRequestOrigin("https://evil.example", "127.0.0.1:19580")).toBe(false);
    expect(isAllowedRequestOrigin("http://192.168.1.5:19580", "127.0.0.1:19580")).toBe(false);
    expect(isAllowedRequestOrigin("http://192.168.1.5:19580", undefined)).toBe(false);
  });
});
