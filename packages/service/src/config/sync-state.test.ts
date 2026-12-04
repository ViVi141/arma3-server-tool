import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ServerConfigPackage } from "../types/config.js";
import { serverCfgPath } from "./game-config-writer.js";
import { evaluateSyncState } from "./sync-state.js";

describe("evaluateSyncState", () => {
  let dataDir = "";
  let serverDir = "";
  const uuid = "sync-uuid";

  function writeManifest(content: string): void {
    const dir = path.join(dataDir, "config", uuid);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "manifest.json"), content);
  }

  function writeCfg(mtime: Date): void {
    const cfg = serverCfgPath(serverDir, uuid);
    fs.mkdirSync(path.dirname(cfg), { recursive: true });
    fs.writeFileSync(cfg, "hostname = \"x\";");
    fs.utimesSync(cfg, mtime, mtime);
  }

  const withServerDir = (): ServerConfigPackage => ({ server: { serverDir } }) as ServerConfigPackage;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-sync-data-"));
    serverDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-sync-srv-"));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(serverDir, { recursive: true, force: true });
  });

  it("没有 manifest 且没有配置时全部为空/false", () => {
    expect(evaluateSyncState(dataDir, uuid, null)).toEqual({
      lastModified: null,
      cfgWritten: false,
      cfgStale: false,
    });
  });

  it("manifest 损坏时按无修改时间处理，不抛异常", () => {
    writeManifest("{not json");
    expect(evaluateSyncState(dataDir, uuid, null).lastModified).toBeNull();
  });

  it("未配置 serverDir 时返回 manifest 时间但 cfgWritten=false", () => {
    writeManifest(JSON.stringify({ lastModified: "2026-01-01T00:00:00.000Z" }));
    expect(evaluateSyncState(dataDir, uuid, {} as ServerConfigPackage)).toEqual({
      lastModified: "2026-01-01T00:00:00.000Z",
      cfgWritten: false,
      cfgStale: false,
    });
  });

  it("server.cfg 尚未写入时 cfgStale=false", () => {
    writeManifest(JSON.stringify({ lastModified: "2026-01-01T00:00:00.000Z" }));
    const state = evaluateSyncState(dataDir, uuid, withServerDir());
    expect(state.cfgWritten).toBe(false);
    expect(state.cfgStale).toBe(false);
  });

  it("manifest 缺少 lastModified 时即使已写入也不判过期", () => {
    writeManifest("{}");
    writeCfg(new Date("2026-01-01T00:00:00.000Z"));
    const state = evaluateSyncState(dataDir, uuid, withServerDir());
    expect(state).toEqual({ lastModified: null, cfgWritten: true, cfgStale: false });
  });

  it("配置保存时间晚于 server.cfg 修改时间时判为过期", () => {
    writeManifest(JSON.stringify({ lastModified: "2026-06-01T00:00:00.000Z" }));
    writeCfg(new Date("2026-01-01T00:00:00.000Z"));
    expect(evaluateSyncState(dataDir, uuid, withServerDir()).cfgStale).toBe(true);
  });

  it("server.cfg 比配置保存更新时判为同步", () => {
    writeManifest(JSON.stringify({ lastModified: "2026-01-01T00:00:00.000Z" }));
    writeCfg(new Date("2026-06-01T00:00:00.000Z"));
    const state = evaluateSyncState(dataDir, uuid, withServerDir());
    expect(state.cfgWritten).toBe(true);
    expect(state.cfgStale).toBe(false);
  });
});
