import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createService } from "../app.js";
import { hashSecretScrypt, verifySecretScrypt } from "../util/session-store.js";

function extractCookieHeader(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!first) return "";
  return first.split(";")[0] ?? "";
}

describe("Modern Cookie Session Auth, CSRF, SSE Ticket & scrypt", () => {
  let tmpDir = "";
  let app: Awaited<ReturnType<typeof createService>> | null = null;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("verifies scrypt password hashing round-trip and rejects wrong or malformed hashes", async () => {
    const hash = await hashSecretScrypt("my-strong-passphrase-2026!");
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(await verifySecretScrypt("my-strong-passphrase-2026!", hash)).toBe(true);
    expect(await verifySecretScrypt("wrong-passphrase", hash)).toBe(false);
    expect(await verifySecretScrypt("my-strong-passphrase-2026!", "invalid-format")).toBe(false);
  });

  it("issues HttpOnly SameSite=Strict cookie on login, enforces CSRF on writes, blocks null Origin, and revokes on logout", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-session-auth-"));
    const secret = "modern-session-secret-token";
    app = await createService({
      port: 0,
      host: "127.0.0.1",
      dataDir: tmpDir,
      apiToken: secret,
      // 仅在显式信任反向代理时才采信 X-Forwarded-Proto。
      trustProxy: true,
    });

    // 1. 未登录状态
    const statusBefore = await app.inject({ method: "GET", url: "/api/v1/auth/status" });
    expect(statusBefore.statusCode).toBe(200);
    expect(statusBefore.json().data.authRequired).toBe(true);
    expect(statusBefore.json().data.authenticated).toBe(false);

    // 2. 登录（含 X-Forwarded-Proto: https 验证 Secure 标志）
    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { "x-forwarded-proto": "https" },
      payload: { secret, remember: true },
    });
    expect(loginRes.statusCode).toBe(200);
    const setCookie = loginRes.headers["set-cookie"];
    const rawSetCookie = Array.isArray(setCookie) ? setCookie[0] : String(setCookie ?? "");
    expect(rawSetCookie).toContain("a3st_session=");
    expect(rawSetCookie).toContain("HttpOnly");
    expect(rawSetCookie).toContain("SameSite=Strict");
    expect(rawSetCookie).toContain("Path=/api/v1");
    expect(rawSetCookie).toContain("Secure");

    const cookie = extractCookieHeader(setCookie);
    const csrfToken = loginRes.json().data.csrfToken as string;
    expect(csrfToken.length).toBeGreaterThanOrEqual(32);

    // 3. GET 受保护接口成功
    const getOk = await app.inject({
      method: "GET",
      url: "/api/v1/servers",
      headers: { cookie },
    });
    expect(getOk.statusCode).toBe(200);

    // 4. Origin: null 携带 Cookie 被拒绝
    const nullOriginBlocked = await app.inject({
      method: "GET",
      url: "/api/v1/servers",
      headers: { cookie, origin: "null" },
    });
    expect(nullOriginBlocked.statusCode).toBe(403);

    // 5. 写操作缺少 CSRF 头被拒绝（403）
    const writeNoCsrf = await app.inject({
      method: "POST",
      url: "/api/v1/servers",
      headers: { cookie },
      payload: { configName: "BlockedWithoutCsrf" },
    });
    expect(writeNoCsrf.statusCode).toBe(403);

    // 6. 写操作附带错误 CSRF 头被拒绝（403）
    const writeBadCsrf = await app.inject({
      method: "POST",
      url: "/api/v1/servers",
      headers: { cookie, "x-a3st-csrf": "bad-csrf-value" },
      payload: { configName: "BlockedWithBadCsrf" },
    });
    expect(writeBadCsrf.statusCode).toBe(403);

    // 7. 写操作附带正确 CSRF 头成功
    const writeOk = await app.inject({
      method: "POST",
      url: "/api/v1/servers",
      headers: { cookie, "x-a3st-csrf": csrfToken },
      payload: { configName: "CreatedViaCookieSession" },
    });
    expect(writeOk.statusCode).toBe(201);

    // 8. 退出登录后旧 Cookie 立即失效
    const logoutRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { cookie, "x-a3st-csrf": csrfToken },
    });
    expect(logoutRes.statusCode).toBe(200);

    const afterLogout = await app.inject({
      method: "GET",
      url: "/api/v1/servers",
      headers: { cookie },
    });
    expect(afterLogout.statusCode).toBe(401);
  });

  it("supports scrypt adminPasswordHash login and one-time SSE ticket consumption", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-scrypt-sse-"));
    const adminPassword = "Operator#Passphrase!2026";
    const adminPasswordHash = await hashSecretScrypt(adminPassword);
    app = await createService({
      port: 0,
      host: "127.0.0.1",
      dataDir: tmpDir,
      apiToken: "bearer-api-token-for-scripts",
      adminPasswordHash,
    });

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { secret: adminPassword },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookie = extractCookieHeader(loginRes.headers["set-cookie"]);
    const csrfToken = loginRes.json().data.csrfToken as string;

    // 申请一次性 SSE Ticket
    const ticketRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sse-ticket",
      headers: { cookie, "x-a3st-csrf": csrfToken },
    });
    expect(ticketRes.statusCode).toBe(200);
    const ticket = ticketRes.json().data.ticket as string;
    expect(ticket.length).toBeGreaterThan(20);

    // 1. 最小权限原则：SSE 票据不能访问普通 REST API（返回 401 且不消费）
    const misusedOnRest = await app.inject({
      method: "GET",
      url: `/api/v1/servers?ticket=${encodeURIComponent(ticket)}`,
    });
    expect(misusedOnRest.statusCode).toBe(401);

    // 2. 一次性消费成功，重放同一票据立即被拒
    expect(app.sessionStore.consumeSseTicket(ticket)).toBe(true);
    expect(app.sessionStore.consumeSseTicket(ticket)).toBe(false);
  });

  it("rate-limits repeated failed login attempts with 429 and Retry-After header", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-login-ratelimit-"));
    app = await createService({
      port: 0,
      host: "127.0.0.1",
      dataDir: tmpDir,
      apiToken: "real-secret-token",
    });

    let got429 = false;
    let retryAfter = "";
    for (let i = 0; i < 25; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { token: `wrong-${i}` },
      });
      if (res.statusCode === 429) {
        got429 = true;
        retryAfter = String(res.headers["retry-after"] ?? "");
        break;
      }
    }
    expect(got429).toBe(true);
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });
});
