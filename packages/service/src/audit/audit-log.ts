import * as fs from "node:fs";
import * as path from "node:path";

export interface AuditEntry {
  time: string;
  ip: string;
  method: string;
  /** 路由模板（如 /api/v1/servers/:uuid/config），不含查询串，更不含请求体。 */
  route: string;
  status: number;
  /** 认证方式：bearer / api_key / cookie / sse_ticket / query_token / login / none 等。 */
  auth: string;
  userAgent: string;
  action: string;
  detail?: string;
}

export interface AuditLogOptions {
  maxBytes?: number;
  keep?: number;
  now?: () => number;
  onError?: (error: unknown) => void;
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_KEEP = 4;
const SEED_LIMIT = 5000;

/**
 * 追加式 JSON Lines 审计日志。低频管理操作同步写入，按大小滚动保留，
 * 写失败只上报、不影响请求。绝不记录请求体、查询串或任何凭据。
 */
export class AuditLog {
  readonly filePath: string;
  private readonly maxBytes: number;
  private readonly keep: number;
  private readonly now: () => number;
  private readonly onError: (error: unknown) => void;
  private readonly knownIps = new Set<string>();

  constructor(dir: string, options: AuditLogOptions = {}) {
    this.filePath = path.join(dir, "audit.jsonl");
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.keep = options.keep ?? DEFAULT_KEEP;
    this.now = options.now ?? Date.now;
    this.onError = options.onError ?? (() => {});
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (error) {
      this.onError(error);
    }
    for (const entry of this.tail(SEED_LIMIT)) {
      if (entry.auth !== "none" && entry.status < 400) {
        this.knownIps.add(entry.ip);
      }
    }
  }

  record(entry: Omit<AuditEntry, "time">): AuditEntry {
    const full: AuditEntry = {
      time: new Date(this.now()).toISOString(),
      ...entry,
      userAgent: entry.userAgent.replace(/[\r\n\u0000]/g, " ").slice(0, 160),
      detail: entry.detail?.replace(/[\r\n\u0000]/g, " ").slice(0, 300),
    };
    try {
      this.rotateIfNeeded();
      fs.appendFileSync(this.filePath, `${JSON.stringify(full)}\n`, { encoding: "utf8", mode: 0o600 });
    } catch (error) {
      this.onError(error);
    }
    if (full.auth !== "none" && full.status < 400) {
      this.knownIps.add(full.ip);
    }
    return full;
  }

  /** 该 IP 此前是否有过成功的已认证访问（含重启前的历史）。 */
  hasSeenIp(ip: string): boolean {
    return this.knownIps.has(ip);
  }

  markIp(ip: string): void {
    this.knownIps.add(ip);
  }

  /** 最新的在前。 */
  tail(limit = 100): AuditEntry[] {
    const max = Math.min(1000, Math.max(1, Math.floor(limit)));
    const result: AuditEntry[] = [];
    for (let index = 0; index <= this.keep && result.length < max; index++) {
      const file = index === 0 ? this.filePath : `${this.filePath}.${index}`;
      let text: string;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const lines = text.split("\n");
      for (let i = lines.length - 1; i >= 0 && result.length < max; i--) {
        if (!lines[i]) {
          continue;
        }
        try {
          result.push(JSON.parse(lines[i]) as AuditEntry);
        } catch {
          // 跳过损坏行（如写入中途崩溃），不影响其余记录。
        }
      }
    }
    return result;
  }

  private rotateIfNeeded(): void {
    let size = 0;
    try {
      size = fs.statSync(this.filePath).size;
    } catch {
      return;
    }
    if (size < this.maxBytes) {
      return;
    }
    const oldest = `${this.filePath}.${this.keep}`;
    fs.rmSync(oldest, { force: true });
    for (let index = this.keep - 1; index >= 1; index--) {
      const from = `${this.filePath}.${index}`;
      if (fs.existsSync(from)) {
        fs.renameSync(from, `${this.filePath}.${index + 1}`);
      }
    }
    fs.renameSync(this.filePath, `${this.filePath}.1`);
  }
}
