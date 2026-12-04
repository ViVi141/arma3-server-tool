import { describe, expect, it } from "vitest";
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  hashSecretScrypt,
  parseCookieHeader,
  SessionStore,
  verifySecretScrypt,
} from "./session-store.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function createClock(start = 1_000_000) {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

describe("parseCookieHeader", () => {
  it("解析多个键值对并解码百分号序列", () => {
    expect(parseCookieHeader("a=1; b=hello%20world")).toEqual({ a: "1", b: "hello world" });
  });

  it("忽略空值、无名与缺少等号的片段，非法百分号序列回退原值", () => {
    expect(parseCookieHeader(undefined)).toEqual({});
    expect(parseCookieHeader("novalue; =x; empty=; ok=1; bad=%E0%A4%A")).toEqual({
      ok: "1",
      bad: "%E0%A4%A",
    });
  });
});

describe("会话 Cookie 头", () => {
  it("包含 HttpOnly、SameSite=Strict 与最小作用域，按需追加 Max-Age 与 Secure", () => {
    const header = buildSessionCookieHeader("id value", { maxAgeSeconds: 60.9, secure: true });
    expect(header).toContain("a3st_session=id%20value");
    expect(header).toContain("Path=/api/v1");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Strict");
    expect(header).toContain("Max-Age=60");
    expect(header).toContain("Secure");
  });

  it("会话级 Cookie 不带 Max-Age/Secure；负数 Max-Age 夹到 0", () => {
    const plain = buildSessionCookieHeader("abc", { secure: false });
    expect(plain).not.toContain("Max-Age");
    expect(plain).not.toContain("Secure");
    expect(buildSessionCookieHeader("abc", { maxAgeSeconds: -5, secure: false })).toContain("Max-Age=0");
  });

  it("清除 Cookie 立即过期，并按需带 Secure", () => {
    expect(buildClearSessionCookieHeader(false)).toContain("Max-Age=0");
    expect(buildClearSessionCookieHeader(false)).not.toContain("Secure");
    expect(buildClearSessionCookieHeader(true)).toContain("Secure");
  });
});

describe("scrypt 密码哈希", () => {
  it("往返校验成功，错误口令失败", () => {
    const hash = hashSecretScrypt("correct horse battery staple");
    expect(verifySecretScrypt("correct horse battery staple", hash)).toBe(true);
    expect(verifySecretScrypt("wrong", hash)).toBe(false);
  });

  it("拒绝畸形、越界参数与长度不符的哈希而不抛异常", () => {
    const salt = Buffer.alloc(16, 1).toString("base64url");
    const digest = Buffer.alloc(32, 2).toString("base64url");
    expect(verifySecretScrypt("x", "not-a-hash")).toBe(false);
    expect(verifySecretScrypt("x", `bcrypt$16384$8$1$${salt}$${digest}`)).toBe(false);
    expect(verifySecretScrypt("x", `scrypt$512$8$1$${salt}$${digest}`)).toBe(false);
    expect(verifySecretScrypt("x", `scrypt$2000000$8$1$${salt}$${digest}`)).toBe(false);
    expect(verifySecretScrypt("x", `scrypt$16384$0$1$${salt}$${digest}`)).toBe(false);
    expect(verifySecretScrypt("x", `scrypt$16384$8$0$${salt}$${digest}`)).toBe(false);
    expect(verifySecretScrypt("x", `scrypt$16384$8$1$AAAA$${digest}`)).toBe(false);
    expect(verifySecretScrypt("x", `scrypt$16384$8$1$${salt}$AAAA`)).toBe(false);
  });

  it("scrypt 内部失败（如内存超限的合法范围参数）时返回 false", () => {
    const salt = Buffer.alloc(16, 1).toString("base64url");
    const digest = Buffer.alloc(32, 2).toString("base64url");
    // N 非 2 的幂会令 scryptSync 抛错，必须被吞掉。
    expect(verifySecretScrypt("x", `scrypt$16385$8$1$${salt}$${digest}`)).toBe(false);
  });
});

describe("SessionStore 会话", () => {
  it("创建会话后可按原始 ID 读取，只保存哈希", () => {
    const clock = createClock();
    const store = new SessionStore(clock.now);
    const created = store.createSession(false);
    const record = store.getSession(created.sessionId);
    expect(record?.csrfToken).toBe(created.csrfToken);
    expect(record?.idHash).not.toBe(created.sessionId);
    expect(created.maxAgeSeconds).toBeUndefined();
    expect(store.activeSessionCount()).toBe(1);
  });

  it("拒绝长度异常或未知的会话 ID", () => {
    const store = new SessionStore(createClock().now);
    expect(store.getSession(undefined)).toBeNull();
    expect(store.getSession("short")).toBeNull();
    expect(store.getSession("x".repeat(300))).toBeNull();
    expect(store.getSession("y".repeat(43))).toBeNull();
  });

  it("临时会话 12 小时后过期，记住我会话滑动续期但受 30 天绝对上限约束", () => {
    const clock = createClock();
    const store = new SessionStore(clock.now);

    const ephemeral = store.createSession(false);
    clock.advance(12 * HOUR + 1);
    expect(store.getSession(ephemeral.sessionId)).toBeNull();

    const remembered = store.createSession(true);
    expect(remembered.maxAgeSeconds).toBe(7 * 24 * 3600);
    // 每 5 天访问一次（小于 7 天滑动窗口），累计 25 天仍有效。
    for (let step = 0; step < 5; step++) {
      clock.advance(5 * DAY);
      expect(store.getSession(remembered.sessionId)).not.toBeNull();
    }
    // 累计满 30 天后即使一直在续期也必须失效。
    clock.advance(5 * DAY);
    expect(store.getSession(remembered.sessionId)).toBeNull();
  });

  it("可注销会话；空 ID 或未知 ID 注销返回 false", () => {
    const store = new SessionStore(createClock().now);
    const created = store.createSession();
    expect(store.deleteSession(undefined)).toBe(false);
    expect(store.deleteSession("unknown")).toBe(false);
    expect(store.deleteSession(created.sessionId)).toBe(true);
    expect(store.getSession(created.sessionId)).toBeNull();
  });

  it("会话数达上限时淘汰最久未使用的会话", () => {
    const clock = createClock();
    const store = new SessionStore(clock.now);
    const first = store.createSession();
    for (let i = 0; i < 999; i++) {
      clock.advance(1);
      store.createSession();
    }
    expect(store.activeSessionCount()).toBe(1000);
    clock.advance(1);
    const newest = store.createSession();
    expect(store.activeSessionCount()).toBe(1000);
    expect(store.getSession(first.sessionId)).toBeNull();
    expect(store.getSession(newest.sessionId)).not.toBeNull();
  });

  it("clear 清空所有会话与票据", () => {
    const store = new SessionStore(createClock().now);
    const session = store.createSession();
    const ticket = store.createSseTicket();
    store.clear();
    expect(store.getSession(session.sessionId)).toBeNull();
    expect(store.consumeSseTicket(ticket.ticket)).toBe(false);
  });
});

describe("SessionStore SSE 票据", () => {
  it("票据一次性有效，重放失败", () => {
    const store = new SessionStore(createClock().now);
    const { ticket, expiresInSeconds } = store.createSseTicket();
    expect(expiresInSeconds).toBe(30);
    expect(store.consumeSseTicket(ticket)).toBe(true);
    expect(store.consumeSseTicket(ticket)).toBe(false);
  });

  it("过期票据失败，格式异常的票据直接拒绝", () => {
    const clock = createClock();
    const store = new SessionStore(clock.now);
    const { ticket } = store.createSseTicket();
    clock.advance(31_000);
    expect(store.consumeSseTicket(ticket)).toBe(false);
    expect(store.consumeSseTicket(undefined)).toBe(false);
    expect(store.consumeSseTicket("short")).toBe(false);
    expect(store.consumeSseTicket("z".repeat(300))).toBe(false);
    expect(store.consumeSseTicket("w".repeat(43))).toBe(false);
  });

  it("票据数达上限时淘汰最早签发的票据，且最短有效期为 1 秒", () => {
    const store = new SessionStore(createClock().now);
    const first = store.createSseTicket();
    for (let i = 0; i < 499; i++) {
      store.createSseTicket();
    }
    const overflow = store.createSseTicket(100);
    expect(overflow.expiresInSeconds).toBe(1);
    expect(store.consumeSseTicket(first.ticket)).toBe(false);
    expect(store.consumeSseTicket(overflow.ticket)).toBe(true);
  });

  it("pruneExpired 同时清理过期会话与票据", () => {
    const clock = createClock();
    const store = new SessionStore(clock.now);
    store.createSession(false);
    store.createSseTicket();
    clock.advance(13 * HOUR);
    store.pruneExpired();
    expect(store.activeSessionCount()).toBe(0);
  });
});
