import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AuditLog, type AuditEntry } from "./audit-log.js";

const base: Omit<AuditEntry, "time"> = {
  ip: "203.0.113.5",
  method: "POST",
  route: "/api/v1/task",
  status: 200,
  auth: "bearer",
  userAgent: "vitest",
  action: "POST /api/v1/task",
};

describe("AuditLog", () => {
  let dir = "";

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-audit-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("追加记录并按新到旧返回，带时间戳", () => {
    const log = new AuditLog(dir, { now: () => Date.UTC(2026, 0, 1) });
    log.record({ ...base, action: "first" });
    log.record({ ...base, action: "second" });
    const items = log.tail(10);
    expect(items.map((item) => item.action)).toEqual(["second", "first"]);
    expect(items[0].time).toBe("2026-01-01T00:00:00.000Z");
    expect(log.tail(1)).toHaveLength(1);
  });

  it("limit 被限制在 1—1000", () => {
    const log = new AuditLog(dir);
    log.record(base);
    expect(log.tail(0)).toHaveLength(1);
    expect(log.tail(5000)).toHaveLength(1);
  });

  it("清理 User-Agent / detail 中的换行与过长内容，防止日志注入", () => {
    const log = new AuditLog(dir);
    log.record({ ...base, userAgent: "evil\n{\"fake\":1}" + "x".repeat(500), detail: "a\r\nb" });
    const [entry] = log.tail(1);
    expect(entry.userAgent).not.toContain("\n");
    expect(entry.userAgent.length).toBeLessThanOrEqual(160);
    expect(entry.detail).toBe("a  b");
    expect(fs.readFileSync(log.filePath, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("成功的已认证访问才算已知 IP；失败和未认证不算", () => {
    const log = new AuditLog(dir);
    log.record({ ...base, ip: "1.1.1.1", status: 401, auth: "none" });
    log.record({ ...base, ip: "2.2.2.2", status: 403, auth: "bearer" });
    log.record({ ...base, ip: "3.3.3.3", status: 200, auth: "bearer" });
    expect(log.hasSeenIp("1.1.1.1")).toBe(false);
    expect(log.hasSeenIp("2.2.2.2")).toBe(false);
    expect(log.hasSeenIp("3.3.3.3")).toBe(true);
    log.markIp("4.4.4.4");
    expect(log.hasSeenIp("4.4.4.4")).toBe(true);
  });

  it("重启后从历史记录恢复已知 IP", () => {
    new AuditLog(dir).record({ ...base, ip: "5.5.5.5" });
    expect(new AuditLog(dir).hasSeenIp("5.5.5.5")).toBe(true);
    expect(new AuditLog(dir).hasSeenIp("6.6.6.6")).toBe(false);
  });

  it("跳过损坏行，其余记录照常读取", () => {
    const log = new AuditLog(dir);
    log.record({ ...base, action: "ok-1" });
    fs.appendFileSync(log.filePath, "{broken json\n");
    log.record({ ...base, action: "ok-2" });
    expect(log.tail(10).map((item) => item.action)).toEqual(["ok-2", "ok-1"]);
  });

  it("按大小滚动，保留指定份数，最旧的被丢弃，读取跨文件", () => {
    const log = new AuditLog(dir, { maxBytes: 300, keep: 2 });
    for (let i = 0; i < 30; i++) {
      log.record({ ...base, action: `entry-${i}` });
    }
    const files = fs.readdirSync(dir).sort();
    expect(files).toEqual(["audit.jsonl", "audit.jsonl.1", "audit.jsonl.2"]);
    const items = log.tail(1000);
    expect(items[0].action).toBe("entry-29");
    expect(items.length).toBeLessThan(30);
    // 序号严格递减，说明跨文件顺序正确。
    const numbers = items.map((item) => Number(item.action.split("-")[1]));
    expect(numbers).toEqual([...numbers].sort((a, b) => b - a));
  });

  it("写入失败只上报，不抛出", () => {
    const onError = vi.fn();
    const log = new AuditLog(path.join(dir, "missing", "deeper"), { onError });
    fs.rmSync(path.join(dir, "missing"), { recursive: true, force: true });
    expect(() => log.record(base)).not.toThrow();
    expect(onError).toHaveBeenCalled();
  });
});
