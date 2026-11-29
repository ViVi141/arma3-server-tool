import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { FastifyInstance } from "fastify";
import { ConfigStore } from "../config/store.js";
import { autoCopyDownloadedWorkshopBikeys } from "./mod-config-sync.js";
import { getServerKeysDirectory, listServerBikeys } from "./bikey-service.js";

let root: string;
let workshopRoot: string;
let serverDir: string;
let app: FastifyInstance;

function createWorkshopMod(modId: number, opts: { signed?: boolean; keyName?: string } = {}) {
  const modDir = path.join(workshopRoot, "steamapps", "workshop", "content", "107410", String(modId));
  const addonsDir = path.join(modDir, "addons");
  const keysDir = path.join(modDir, "keys");
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(keysDir, { recursive: true });
  fs.writeFileSync(path.join(addonsDir, "core.pbo"), "pbo-data");
  if (opts.signed !== false) {
    fs.writeFileSync(path.join(addonsDir, "core.pbo.test.bisign"), "bisign-data");
  }
  fs.writeFileSync(path.join(keysDir, opts.keyName ?? "test.bikey"), "bikey-content");
  return modDir;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-autocopy-bikey-"));
  workshopRoot = path.join(root, "workshop");
  serverDir = path.join(root, "server");
  fs.mkdirSync(serverDir, { recursive: true });
  app = {
    configStore: new ConfigStore(root),
    steamCmd: { workshopRoot },
  } as unknown as FastifyInstance;
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("autoCopyDownloadedWorkshopBikeys", () => {
  it("默认开启 autoCopyBikey 时，下载后自动复制已签名工坊模组的 bikey", () => {
    createWorkshopMod(450814997, { signed: true, keyName: "cba_v3.bikey" });
    app.configStore.save("srv-1", {
      formatVersion: 2,
      server: { serverDir },
      mods: { enabledIds: [450814997] },
    });

    const result = autoCopyDownloadedWorkshopBikeys(app, "srv-1", [450814997]);
    expect(result).toMatchObject({ attempted: 1, copied: 1, failed: 0 });
    expect(listServerBikeys(serverDir)).toHaveLength(1);
    expect(fs.existsSync(getServerKeysDirectory(serverDir))).toBe(true);
  });

  it("显式关闭 autoCopyBikey 时，不自动复制 bikey", () => {
    createWorkshopMod(450814997, { signed: true });
    app.configStore.save("srv-1", {
      formatVersion: 2,
      server: { serverDir },
      mods: { autoCopyBikey: false },
    });

    const result = autoCopyDownloadedWorkshopBikeys(app, "srv-1", [450814997]);
    expect(result).toBeNull();
    expect(listServerBikeys(serverDir)).toHaveLength(0);
  });

  it("缺少 bisign 签名的工坊模组不自动复制 bikey", () => {
    createWorkshopMod(463939057, { signed: false });
    app.configStore.save("srv-1", {
      formatVersion: 2,
      server: { serverDir },
      mods: { autoCopyBikey: true },
    });

    const result = autoCopyDownloadedWorkshopBikeys(app, "srv-1", [463939057]);
    expect(result).toMatchObject({ attempted: 0, copied: 0, failed: 0 });
    expect(listServerBikeys(serverDir)).toHaveLength(0);
  });
});
