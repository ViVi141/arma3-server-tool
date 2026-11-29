import * as fs from "node:fs";
import * as path from "node:path";
import type { FastifyInstance } from "fastify";
import type { ServerConfigPackage } from "../types/config.js";
import { copyBikeysForMods, inspectMod, type BikeyInspectMode } from "./bikey-service.js";
import { collectModPaths } from "./paths.js";
import { invalidateModScanCache } from "./scan-cache.js";
import { refreshConfigModParameters } from "./mod-startup-sync.js";
import { recordSignatureEvents } from "../operations/source-events.js";

export type ModScanExtra = {
  skipSize?: boolean;
  skipBikey?: boolean;
  serverUuid?: string;
  bikeyMode?: BikeyInspectMode;
};

export function buildModScanOptions(
  app: FastifyInstance,
  config: ServerConfigPackage,
  extra?: ModScanExtra
) {
  const modPaths = collectModPaths(app, config);
  return {
    modPaths,
    scanPathEntries: app.modScanPathStore.list(),
    enabledIds: config.mods?.enabledIds ?? [],
    serverModIds: config.mods?.serverModIds ?? [],
    clientModIds: config.mods?.clientModIds ?? [],
    hcModIds: config.mods?.hcModIds ?? [],
    roleEntries: config.mods?.roleEntries ?? [],
    localMods: config.mods?.localMods ?? [],
    enabledLocalPaths: config.mods?.enabledLocalPaths ?? [],
    serverDir: config.server?.serverDir,
    skipSize: extra?.skipSize,
    skipBikey: extra?.skipBikey,
    bikeyMode: extra?.bikeyMode ?? "shallow",
  };
}

export function scanModsForConfig(
  app: FastifyInstance,
  config: ServerConfigPackage,
  extra?: ModScanExtra
) {
  const mods = app.modScanner.scan(buildModScanOptions(app, config, extra));
  if (extra?.serverUuid) recordSignatureEvents(app, extra.serverUuid, mods);
  return mods;
}

export function refreshConfigModParametersFromApp(
  app: FastifyInstance,
  config: ServerConfigPackage
): ServerConfigPackage {
  return refreshConfigModParameters(config);
}

export function syncRoleEntriesFromIds(config: ServerConfigPackage): ServerConfigPackage {
  const entries = config.mods?.roleEntries ?? [];
  if (!entries.length) {
    return config;
  }

  const clientIds = new Set(config.mods?.clientModIds ?? []);
  const serverIds = new Set(config.mods?.serverModIds ?? []);
  const hcIds = new Set(config.mods?.hcModIds ?? []);

  const roleEntries = entries.map((entry) => ({
    ...entry,
    isClientMod: clientIds.has(entry.workshopId),
    isServerMod: serverIds.has(entry.workshopId),
    isHcMod: hcIds.has(entry.workshopId),
  }));

  return {
    ...config,
    mods: {
      ...config.mods,
      roleEntries,
    },
  };
}

export interface AutoCopyWorkshopBikeyResult {
  attempted: number;
  copied: number;
  skipped: number;
  failed: number;
  errors: string[];
}

/**
 * 工坊模组下载完成后，若该服未关闭 autoCopyBikey 且已配置 serverDir，
 * 自动检查刚下载的模组目录并将适用模组的 .bikey 复制到服务器 Keys 目录。
 */
export function autoCopyDownloadedWorkshopBikeys(
  app: FastifyInstance,
  uuid: string,
  modIds: number[]
): AutoCopyWorkshopBikeyResult | null {
  if (!uuid || !modIds.length) return null;
  const config = app.configStore.load(uuid);
  if (!config || config.mods?.autoCopyBikey === false) return null;
  const serverDir = config.server?.serverDir?.trim();
  const workshopRoot = app.steamCmd.workshopRoot?.trim();
  if (!serverDir || !workshopRoot) return null;

  const uniqueIds = [...new Set(modIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
  const toCopy: { modPath: string; modDirName: string }[] = [];
  for (const modId of uniqueIds) {
    const dirName = String(modId);
    const modPath = path.join(workshopRoot, "steamapps", "workshop", "content", "107410", dirName);
    if (!fs.existsSync(modPath)) continue;
    const inspection = inspectMod(modPath, dirName, serverDir, { mode: "full" });
    if (inspection.evidence?.canDeployKeys) {
      toCopy.push({ modPath, modDirName: dirName });
    }
  }
  if (!toCopy.length) {
    return { attempted: 0, copied: 0, skipped: 0, failed: 0, errors: [] };
  }
  const result = copyBikeysForMods(toCopy, serverDir);
  invalidateModScanCache(uuid);
  return {
    attempted: toCopy.length,
    copied: result.copied,
    skipped: result.skipped,
    failed: result.failed,
    errors: result.errors,
  };
}
