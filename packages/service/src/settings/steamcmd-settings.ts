import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { resolveConfiguredPath } from "../util/user-path.js";
import { writePrivateJsonFile } from "../util/private-file.js";
import {
  normalizeLoginMode,
  type SteamCmdLoginMode,
} from "../steamcmd/login-mode.js";

export interface SteamCmdSettings {
  username: string;
  password: string;
  /** cached：只传用户名；password：传用户名+密码。默认 password 保持兼容。 */
  loginMode: SteamCmdLoginMode;
  workshopRoot: string;
  serverInstallPath: string;
  /** 应用内 HTTP/HTTPS 代理（同时用于 Steam Web API 与 SteamCMD 子进程）。 */
  proxyUrl: string;
  /** 应用内优选 hosts 映射（hostname -> IP），无需管理员权限改系统 hosts。 */
  hostOverrides: Record<string, string>;
}

const DEFAULTS: SteamCmdSettings = {
  username: "",
  password: "",
  loginMode: "password",
  workshopRoot: "",
  serverInstallPath: "",
  proxyUrl: "",
  hostOverrides: {},
};

const VALID_HOSTNAME_RE = /^[a-z0-9.-]+$/i;

export function normalizeProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("代理地址格式无效，请填写完整的 http:// 或 https:// 地址");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("代理协议仅支持 http:// 或 https://");
  }
  return trimmed;
}

export function normalizeHostOverrides(
  raw: Record<string, string> | undefined,
): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [rawHost, rawIp] of Object.entries(raw)) {
    const host = rawHost.trim().toLowerCase();
    const ip = typeof rawIp === "string" ? rawIp.trim() : "";
    if (!host || !ip) {
      continue;
    }
    if (!VALID_HOSTNAME_RE.test(host)) {
      throw new Error(`无效的域名: ${rawHost}`);
    }
    if (net.isIP(ip) === 0) {
      throw new Error(`无效的 IP 地址 (${host}): ${ip}`);
    }
    result[host] = ip;
  }
  return result;
}

const WORKSHOP_CONTENT_REL = path.join("steamapps", "workshop", "content", "107410");

export class SteamCmdSettingsStore {
  private filePath: string;

  constructor(dataDir: string) {
    const dir = path.join(dataDir, "config");
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.filePath = path.join(dir, "steamcmd-settings.json");
  }

  load(): SteamCmdSettings {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf-8")) as Partial<SteamCmdSettings>;
      return {
        username: raw.username ?? DEFAULTS.username,
        password: raw.password ?? DEFAULTS.password,
        loginMode: normalizeLoginMode(raw.loginMode),
        workshopRoot: raw.workshopRoot ?? DEFAULTS.workshopRoot,
        serverInstallPath: raw.serverInstallPath ?? DEFAULTS.serverInstallPath,
        proxyUrl: typeof raw.proxyUrl === "string" ? raw.proxyUrl.trim() : DEFAULTS.proxyUrl,
        hostOverrides: raw.hostOverrides && typeof raw.hostOverrides === "object"
          ? normalizeHostOverridesSafe(raw.hostOverrides)
          : {},
      };
    } catch {
      return { ...DEFAULTS };
    }
  }

  save(settings: SteamCmdSettings): void {
    writePrivateJsonFile(this.filePath, settings);
    ensureWorkshopContentDirectory(settings.workshopRoot);
  }

  merge(partial: Partial<SteamCmdSettings>): SteamCmdSettings {
    const current = this.load();
    const merged: SteamCmdSettings = {
      username: partial.username ?? current.username,
      password: partial.password !== undefined ? partial.password : current.password,
      loginMode: partial.loginMode !== undefined
        ? normalizeLoginMode(partial.loginMode)
        : current.loginMode,
      workshopRoot: partial.workshopRoot ?? current.workshopRoot,
      serverInstallPath: partial.serverInstallPath ?? current.serverInstallPath,
      proxyUrl: partial.proxyUrl !== undefined ? normalizeProxyUrl(partial.proxyUrl) : current.proxyUrl,
      hostOverrides: partial.hostOverrides !== undefined
        ? normalizeHostOverrides(partial.hostOverrides)
        : current.hostOverrides,
    };
    this.save(merged);
    return merged;
  }
}

export function ensureWorkshopContentDirectory(workshopRoot: string): void {
  const resolvedRoot = resolveConfiguredPath(workshopRoot);
  if (!resolvedRoot) {
    return;
  }
  try {
    fs.mkdirSync(path.join(resolvedRoot, WORKSHOP_CONTENT_REL), { recursive: true });
  } catch {
    // best effort
  }
}

export function countWorkshopMods(workshopRoot: string): number {
  const resolvedRoot = resolveConfiguredPath(workshopRoot);
  if (!resolvedRoot) {
    return 0;
  }
  const contentDir = path.join(resolvedRoot, WORKSHOP_CONTENT_REL);
  if (!fs.existsSync(contentDir)) {
    return 0;
  }
  return fs.readdirSync(contentDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).length;
}

export interface SteamCmdSettingsView {
  username: string;
  hasPassword: boolean;
  loginMode: SteamCmdLoginMode;
  workshopRoot: string;
  serverInstallPath: string;
  steamCmdDir: string;
  workshopModCount: number;
  proxyUrl: string;
  hostOverrides: Record<string, string>;
}

function normalizeHostOverridesSafe(raw: Record<string, string>): Record<string, string> {
  try {
    return normalizeHostOverrides(raw);
  } catch {
    return {};
  }
}

export function toSteamCmdSettingsView(
  settings: SteamCmdSettings,
  steamCmdDir: string
): SteamCmdSettingsView {
  return {
    username: settings.username,
    hasPassword: settings.password.length > 0,
    loginMode: settings.loginMode,
    workshopRoot: settings.workshopRoot,
    serverInstallPath: settings.serverInstallPath,
    steamCmdDir,
    workshopModCount: countWorkshopMods(settings.workshopRoot),
    proxyUrl: settings.proxyUrl,
    hostOverrides: { ...settings.hostOverrides },
  };
}
