import {
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

export const SESSION_COOKIE_NAME = "a3st_session";

const DEFAULT_REMEMBER_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days sliding
const DEFAULT_EPHEMERAL_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_ABSOLUTE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days hard cap
const DEFAULT_SSE_TICKET_TTL_MS = 30 * 1000; // 30 seconds single-use
const MAX_SESSIONS = 1000;
const MAX_SSE_TICKETS = 500;

export interface SessionRecord {
  idHash: string;
  csrfToken: string;
  remember: boolean;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  maxExpiresAt: number;
}

export interface CreatedSession {
  sessionId: string;
  csrfToken: string;
  remember: boolean;
  expiresAt: number;
  maxAgeSeconds?: number;
}

interface SseTicketRecord {
  expiresAt: number;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * 解析 Cookie 请求头。忽略非法键值对，不解码异常百分比序列时安全回退。
 */
export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) {
    return result;
  }
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) {
      continue;
    }
    const name = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    if (!name || !rawValue) {
      continue;
    }
    try {
      result[name] = decodeURIComponent(rawValue);
    } catch {
      result[name] = rawValue;
    }
  }
  return result;
}

/**
 * 构建安全会话 Set-Cookie 头：
 * - HttpOnly: 防止任何 XSS 窃取会话凭证
 * - SameSite=Strict: 阻断跨站请求携带会话 Cookie
 * - Path=/api/v1: 最小作用域
 * - Secure: HTTPS 或受信任 TLS 反代时自动开启
 */
export function buildSessionCookieHeader(
  sessionId: string,
  options: { maxAgeSeconds?: number; secure: boolean }
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionId)}`,
    "Path=/api/v1",
    "HttpOnly",
    "SameSite=Strict",
  ];
  if (options.maxAgeSeconds !== undefined) {
    parts.push(`Max-Age=${Math.max(0, Math.trunc(options.maxAgeSeconds))}`);
  }
  if (options.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearSessionCookieHeader(secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/api/v1",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=0",
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

/**
 * 使用 scrypt（N=16384, r=8, p=1, keylen=32）派生密钥哈希，供密码验证使用。
 * 格式：scrypt$<N>$<r>$<p>$<saltBase64Url>$<hashBase64Url>
 */
export function hashSecretScrypt(secret: string): string {
  const n = 16384;
  const r = 8;
  const p = 1;
  const salt = randomBytes(16);
  const derived = scryptSync(secret, salt, 32, { N: n, r, p });
  return `scrypt$${n}$${r}$${p}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export function verifySecretScrypt(secret: string, encoded: string): boolean {
  const parts = encoded.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    return false;
  }
  const n = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  if (!Number.isInteger(n) || n < 1024 || n > 1048576 || !Number.isInteger(r) || r < 1 || !Number.isInteger(p) || p < 1) {
    return false;
  }
  try {
    const salt = Buffer.from(parts[4], "base64url");
    const expected = Buffer.from(parts[5], "base64url");
    if (salt.length < 8 || expected.length !== 32) {
      return false;
    }
    const derived = scryptSync(secret, salt, 32, { N: n, r, p });
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * 内存会话与一次性 SSE 票据仓库。
 * 仅保存 256-bit 凭证的 SHA-256 哈希，避免进程转储直接泄露原始 Cookie 或票据。
 */
export class SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly sseTickets = new Map<string, SseTicketRecord>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  createSession(remember = false): CreatedSession {
    this.pruneExpired();
    if (this.sessions.size >= MAX_SESSIONS) {
      let oldestKey: string | null = null;
      let oldestSeen = Infinity;
      for (const [key, record] of this.sessions) {
        if (record.lastSeenAt < oldestSeen) {
          oldestSeen = record.lastSeenAt;
          oldestKey = key;
        }
      }
      if (oldestKey) {
        this.sessions.delete(oldestKey);
      }
    }

    const sessionId = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(32).toString("base64url");
    const idHash = sha256Hex(sessionId);
    const createdAt = this.now();
    const ttlMs = remember ? DEFAULT_REMEMBER_TTL_MS : DEFAULT_EPHEMERAL_TTL_MS;
    const expiresAt = createdAt + ttlMs;
    const maxExpiresAt = createdAt + MAX_ABSOLUTE_TTL_MS;

    this.sessions.set(idHash, {
      idHash,
      csrfToken,
      remember,
      createdAt,
      lastSeenAt: createdAt,
      expiresAt,
      maxExpiresAt,
    });

    return {
      sessionId,
      csrfToken,
      remember,
      expiresAt,
      maxAgeSeconds: remember ? Math.floor(DEFAULT_REMEMBER_TTL_MS / 1000) : undefined,
    };
  }

  getSession(sessionId: string | undefined): SessionRecord | null {
    if (!sessionId || sessionId.length < 32 || sessionId.length > 256) {
      return null;
    }
    const idHash = sha256Hex(sessionId);
    const record = this.sessions.get(idHash);
    if (!record) {
      return null;
    }
    const current = this.now();
    if (current >= record.expiresAt || current >= record.maxExpiresAt) {
      this.sessions.delete(idHash);
      return null;
    }
    // 滑动续期（不超过绝对上限）
    record.lastSeenAt = current;
    const slidingTtl = record.remember ? DEFAULT_REMEMBER_TTL_MS : DEFAULT_EPHEMERAL_TTL_MS;
    record.expiresAt = Math.min(current + slidingTtl, record.maxExpiresAt);
    return record;
  }

  deleteSession(sessionId: string | undefined): boolean {
    if (!sessionId) {
      return false;
    }
    return this.sessions.delete(sha256Hex(sessionId));
  }

  createSseTicket(ttlMs = DEFAULT_SSE_TICKET_TTL_MS): { ticket: string; expiresInSeconds: number } {
    this.pruneExpired();
    if (this.sseTickets.size >= MAX_SSE_TICKETS) {
      const firstKey = this.sseTickets.keys().next().value;
      if (firstKey !== undefined) {
        this.sseTickets.delete(firstKey);
      }
    }
    const ticket = randomBytes(32).toString("base64url");
    this.sseTickets.set(sha256Hex(ticket), {
      expiresAt: this.now() + ttlMs,
    });
    return {
      ticket,
      expiresInSeconds: Math.max(1, Math.floor(ttlMs / 1000)),
    };
  }

  /** 单次消费 SSE 票据，验证通过即刻销毁，防止重放。 */
  consumeSseTicket(ticket: string | undefined): boolean {
    if (!ticket || ticket.length < 32 || ticket.length > 256) {
      return false;
    }
    const hash = sha256Hex(ticket);
    const record = this.sseTickets.get(hash);
    if (!record) {
      return false;
    }
    this.sseTickets.delete(hash);
    return this.now() < record.expiresAt;
  }

  pruneExpired(): void {
    const current = this.now();
    for (const [key, record] of this.sessions) {
      if (current >= record.expiresAt || current >= record.maxExpiresAt) {
        this.sessions.delete(key);
      }
    }
    for (const [key, record] of this.sseTickets) {
      if (current >= record.expiresAt) {
        this.sseTickets.delete(key);
      }
    }
  }

  clear(): void {
    this.sessions.clear();
    this.sseTickets.clear();
  }

  activeSessionCount(): number {
    this.pruneExpired();
    return this.sessions.size;
  }
}
