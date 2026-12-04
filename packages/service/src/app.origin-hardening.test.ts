import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createService } from "./app.js";

type Service = Awaited<ReturnType<typeof createService>>;

describe("本机无鉴权模式的跨站与 DNS 重绑定防护", () => {
  let tmpDir = "";
  let app: Service | null = null;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  async function start(options: {
    apiToken?: string;
    trustProxy?: boolean | number | string | string[];
  } = {}): Promise<Service> {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-origin-hardening-"));
    app = await createService({
      port: 0,
      host: "127.0.0.1",
      dataDir: tmpDir,
      ...options,
    });
    return app;
  }

  it("无鉴权时拒绝 Origin: null 的 API 请求，且不返回 CORS 放行头", async () => {
    const service = await start();
    const res = await service.inject({
      method: "GET",
      url: "/api/v1/servers",
      headers: { origin: "null", host: "127.0.0.1:19580" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("ORIGIN_NOT_ALLOWED");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("无鉴权时拒绝非回环 Host（DNS 重绑定）", async () => {
    const service = await start();
    const res = await service.inject({
      method: "GET",
      url: "/api/v1/servers",
      headers: {
        origin: "http://evil.example:19580",
        host: "evil.example:19580",
      },
    });
    expect(res.statusCode).toBe(403);
    // 无 Origin 的重绑定也必须被 Host 校验挡住。
    const noOrigin = await service.inject({
      method: "GET",
      url: "/api/v1/servers",
      headers: { host: "evil.example:19580" },
    });
    expect(noOrigin.statusCode).toBe(403);
    expect(noOrigin.json().code).toBe("HOST_NOT_ALLOWED");
  });

  it("无鉴权时仍允许回环 Host 与无 Origin 的脚本客户端", async () => {
    const service = await start();
    for (const host of ["127.0.0.1:19580", "localhost:19580", "[::1]:19580"]) {
      const res = await service.inject({
        method: "GET",
        url: "/api/v1/servers",
        headers: { host },
      });
      expect(res.statusCode).toBe(200);
    }
  });

  it("已配置 Token 时保留 Origin: null 兼容（Electron file:// / Capacitor）", async () => {
    const service = await start({ apiToken: "secret-token-for-null-origin" });
    const res = await service.inject({
      method: "GET",
      url: "/api/v1/servers",
      headers: {
        origin: "null",
        authorization: "Bearer secret-token-for-null-origin",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
  });

  it("未启用 trustProxy 时不信任 X-Forwarded-For，限流按真实对端计数", async () => {
    const service = await start({ apiToken: "rate-limit-token-value-1" });
    for (let i = 0; i < 25; i++) {
      await service.inject({
        method: "GET",
        url: "/api/v1/servers",
        headers: {
          authorization: "Bearer wrong-token-value",
          "x-forwarded-for": `203.0.113.${i}`,
        },
      });
    }
    const res = await service.inject({
      method: "GET",
      url: "/api/v1/servers",
      headers: { authorization: "Bearer wrong-token-value", "x-forwarded-for": "198.51.100.9" },
    });
    expect(res.statusCode).toBe(429);
  });

  it("启用 trustProxy 后按 X-Forwarded-For 区分客户端，攻击者不能锁死他人", async () => {
    const token = "rate-limit-token-value-2";
    const service = await start({ apiToken: token, trustProxy: true });
    for (let i = 0; i < 25; i++) {
      await service.inject({
        method: "GET",
        url: "/api/v1/servers",
        headers: {
          authorization: "Bearer wrong-token-value",
          "x-forwarded-for": "203.0.113.50",
        },
      });
    }
    const attacker = await service.inject({
      method: "GET",
      url: "/api/v1/servers",
      headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "203.0.113.50" },
    });
    expect(attacker.statusCode).toBe(429);
    const victim = await service.inject({
      method: "GET",
      url: "/api/v1/servers",
      headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "198.51.100.77" },
    });
    expect(victim.statusCode).toBe(200);
  });

  it("未启用 trustProxy 时伪造 X-Forwarded-Proto 不得下发 Secure Cookie", async () => {
    const token = "secure-cookie-token-value";
    const service = await start({ apiToken: token });
    const res = await service.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { "x-forwarded-proto": "https" },
      payload: { token },
    });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers["set-cookie"])).not.toContain("Secure");
  });
});
