import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { MonitoringDb } from "./db.js";

let tmpDir: string;
let db: MonitoringDb;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-mon-test-"));
  db = new MonitoringDb(tmpDir);
  await db.waitReady();
});

afterAll(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("MonitoringDb", () => {
  it("records stats", () => {
    db.recordStats("uuid-1", 10, 60.5);
    const summary = db.getSummary("uuid-1");
    expect(summary.totalEntries).toBeGreaterThanOrEqual(1);
  });

  it("records multiple stats points", () => {
    db.recordStats("uuid-1", 5);
    db.recordStats("uuid-1", 15);
    db.recordStats("uuid-1", 8);

    const summary = db.getSummary("uuid-1");
    expect(summary.avgPlayers).toBeGreaterThan(0);
    expect(summary.peakPlayers).toBe(15);
  });

  it("records a player", () => {
    db.recordPlayer({
      playerGuid: "abc123",
      playerName: "Player1",
      serverUuid: "uuid-1",
      lastSeen: new Date().toISOString(),
    });

    // Update same player
    db.recordPlayer({
      playerGuid: "abc123",
      playerName: "Player1_Renamed",
      serverUuid: "uuid-1",
      lastSeen: new Date().toISOString(),
    });
  });

  it("batch inserts players", () => {
    db.batchInsertPlayers([
      { playerGuid: "p1", playerName: "Alice", serverUuid: "uuid-1", lastSeen: "" },
      { playerGuid: "p2", playerName: "Bob", serverUuid: "uuid-1", lastSeen: "" },
    ]);
  });

  it("getStats returns records within time window", () => {
    const stats = db.getStats("uuid-1", 24);
    expect(stats.length).toBeGreaterThan(0);
    expect(stats[0].serverUuid).toBe("uuid-1");
    expect(typeof stats[0].playerCount).toBe("number");
  });

  it("getStats returns empty for unknown server", () => {
    const stats = db.getStats("no-such", 24);
    expect(stats).toEqual([]);
  });

  it("getSummary returns zeros for unknown server", () => {
    const s = db.getSummary("no-such");
    expect(s.avgPlayers).toBe(0);
    expect(s.peakPlayers).toBe(0);
    expect(s.totalEntries).toBe(0);
  });

  it("PERF-2 batchInsertPlayers([]) is a no-op and non-empty batch writes disk once", () => {
    const saveSpy = vi.spyOn(db as unknown as { save: () => void }, "save");
    db.batchInsertPlayers([]);
    expect(saveSpy).not.toHaveBeenCalled();

    const players = Array.from({ length: 10 }, (_, i) => ({
      playerGuid: `batch-guid-${i}`,
      playerName: `Player_${i}`,
      serverUuid: "uuid-batch",
      lastSeen: "",
    }));
    db.batchInsertPlayers(players);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(db.listPlayers("uuid-batch")).toHaveLength(10);
    saveSpy.mockRestore();
  });

  it("PERF-2 recordCollectionTick persists stats and players with a single save()", () => {
    const saveSpy = vi.spyOn(db as unknown as { save: () => void }, "save");
    const players = Array.from({ length: 5 }, (_, i) => ({
      playerGuid: `tick-guid-${i}`,
      playerName: `TickPlayer_${i}`,
      serverUuid: "uuid-tick",
      lastSeen: "",
    }));
    db.recordCollectionTick("uuid-tick", 5, players, 48.5);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(db.getSummary("uuid-tick").totalEntries).toBe(1);
    expect(db.getSummary("uuid-tick").peakPlayers).toBe(5);
    expect(db.listPlayers("uuid-tick")).toHaveLength(5);
    saveSpy.mockRestore();
  });

  it("BUG-13 close() is idempotent across repeated calls", async () => {
    const localDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-mon-close-"));
    try {
      const localDb = new MonitoringDb(localDir);
      await localDb.waitReady();
      expect(() => localDb.close()).not.toThrow();
      expect(() => localDb.close()).not.toThrow();
    } finally {
      fs.rmSync(localDir, { recursive: true, force: true });
    }
  });

  it("debounces disk flushes, forces flush on close, and guards calls after close", async () => {
    const localDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-mon-flush-"));
    const filePath = path.join(localDir, "a3st_statistics.db");
    try {
      const localDb = new MonitoringDb(localDir);
      await localDb.waitReady();

      // 防抖：连续写入合并为一次延迟落盘；close() 前强制 flush。
      localDb.recordStats("uuid-flush", 3);
      localDb.recordStats("uuid-flush", 7);
      expect(fs.existsSync(filePath)).toBe(false);

      await new Promise((resolve) => setTimeout(resolve, 2300));
      expect(fs.existsSync(filePath)).toBe(true);
      expect(fs.statSync(filePath).size).toBeGreaterThan(0);

      localDb.recordStats("uuid-flush", 9);
      localDb.close();
      expect(fs.statSync(filePath).size).toBeGreaterThan(0);

      // closed 守卫：关闭后的读写调用不抛错、不返回数据。
      expect(() => localDb.recordStats("uuid-flush", 11)).not.toThrow();
      expect(localDb.getSummary("uuid-flush").totalEntries).toBe(0);
      expect(localDb.getStats("uuid-flush", 24)).toEqual([]);
      expect(localDb.listPlayers("uuid-flush")).toEqual([]);
    } finally {
      fs.rmSync(localDir, { recursive: true, force: true });
    }
  });

  it("recovers with a fresh schema when existing db file is corrupted", async () => {
    const corruptDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-mon-corrupt-"));
    try {
      fs.writeFileSync(path.join(corruptDir, "a3st_statistics.db"), Buffer.from("not-a-valid-sqlite-file"));
      const recoveredDb = new MonitoringDb(corruptDir);
      await recoveredDb.waitReady();
      expect(() => recoveredDb.recordStats("uuid-recovered", 3, 55)).not.toThrow();
      expect(recoveredDb.getSummary("uuid-recovered").totalEntries).toBe(1);
      recoveredDb.close();
    } finally {
      fs.rmSync(corruptDir, { recursive: true, force: true });
    }
  });
});
