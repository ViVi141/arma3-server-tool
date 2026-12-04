import { app, BrowserWindow, Tray, Menu, nativeImage, dialog, ipcMain, shell, nativeTheme } from "electron";
import { execFileSync, spawn, type ChildProcess } from "child_process";
import http from "http";
import path from "path";
import fs from "fs";
import { randomBytes } from "crypto";
import { fileURLToPath } from "url";

const MAIN_DIR = path.dirname(fileURLToPath(import.meta.url));

const isDev = !app.isPackaged;

export interface ServiceSettings {
  port: number;
  host: string;
  apiToken: string;
  remoteAccessEnabled: boolean;
  /** What to do when the user closes the main window while the tray exists. */
  closeBehavior?: "ask" | "tray" | "quit";
}

const DEFAULT_SETTINGS: ServiceSettings = {
  port: 19580,
  host: "127.0.0.1",
  apiToken: "",
  remoteAccessEnabled: false,
};

let serviceProcess: ChildProcess | null = null;
let serviceLogFd: number | null = null;
let serviceExited = false;
let serviceGeneration = 0;
let preferFileUi = false;
/** PID of a service we reused (orphan) rather than spawned in this process. */
let adoptedServicePid: number | null = null;
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
/** Set once the user confirmed quitting, so the close handler stops intercepting. */
let isQuitting = false;

type ServiceProbe = "down" | "ui" | "api-only";

function settingsPath(): string {
  return path.join(app.getPath("userData"), "service-settings.json");
}

function dataDir(): string {
  return path.join(app.getPath("userData"), "a3st-data");
}

/** 生成 192 位随机 API Token（base64url，32 字符）。 */
function generateApiToken(): string {
  return randomBytes(24).toString("base64url");
}

/**
 * 本次启动是否为空 Token 的安装自动生成了新 Token。
 * 升级前已在运行的旧 Service 没有 Token，必须重启才能与新 Token 对齐。
 */
let apiTokenGeneratedThisLaunch = false;
/** 落盘失败时的内存兜底，保证同一进程内多次读取到同一个 Token。 */
let generatedApiTokenCache: string | null = null;

function readSettingsFromDisk(): ServiceSettings {
  try {
    const raw = fs.readFileSync(settingsPath(), "utf-8");
    const parsed = JSON.parse(raw) as Partial<ServiceSettings>;
    return {
      port: parsed.port ?? DEFAULT_SETTINGS.port,
      host: parsed.host ?? DEFAULT_SETTINGS.host,
      apiToken: typeof parsed.apiToken === "string" ? parsed.apiToken : DEFAULT_SETTINGS.apiToken,
      remoteAccessEnabled: parsed.remoteAccessEnabled ?? DEFAULT_SETTINGS.remoteAccessEnabled,
      closeBehavior: parsed.closeBehavior === "tray" || parsed.closeBehavior === "quit" ? parsed.closeBehavior : "ask",
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * 读取被控设置。API Token 为空时自动生成随机 Token 并落盘：
 * 本机 Service 默认不再以「无鉴权」运行，避免任意网页或本机其他程序直接驱动管理 API。
 */
function loadSettings(): ServiceSettings {
  const settings = readSettingsFromDisk();
  if (settings.apiToken.trim()) {
    return settings;
  }
  if (!generatedApiTokenCache) {
    generatedApiTokenCache = generateApiToken();
    apiTokenGeneratedThisLaunch = true;
  }
  const withToken: ServiceSettings = { ...settings, apiToken: generatedApiTokenCache };
  try {
    saveSettings(withToken);
  } catch (err) {
    console.warn("Failed to persist generated API token; keeping it in memory only:", err);
  }
  return withToken;
}

function saveSettings(settings: ServiceSettings): void {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), {
    encoding: "utf-8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(settingsPath(), 0o600);
  } catch {
    // Windows ignores POSIX chmod.
  }
}

function repoRoot(): string {
  if (isDev) {
    return path.resolve(app.getAppPath(), "..", "..");
  }
  return path.dirname(app.getPath("exe"));
}

function getServiceRoot(): string {
  if (isDev) {
    return path.join(repoRoot(), "packages", "service");
  }
  return path.join(process.resourcesPath, "service");
}

function getServiceEntryPath(): string {
  return path.join(getServiceRoot(), "dist", "index.js");
}

function getWebIndexPath(): string {
  if (isDev) {
    return path.join(repoRoot(), "packages", "web", "dist", "index.html");
  }
  return path.join(process.resourcesPath, "web", "index.html");
}

function getPackagedWebRoot(): string {
  return path.join(process.resourcesPath, "web");
}

/** 只有 health 明确返回该标识时才认定端口上是本工具的服务。 */
const SERVICE_SIGNATURE = "Arma3ServerTools.Service";

interface ServiceHealthInfo {
  service?: string;
  version?: string;
  instanceId?: string;
  pid?: number;
}

function fetchServiceHealth(port: number, timeoutMs = 1500): Promise<ServiceHealthInfo | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: ServiceHealthInfo | null) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(value);
    };

    const req = http.get(`http://127.0.0.1:${port}/api/v1/health`, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        finish(null);
        return;
      }
      let body = "";
      res.setEncoding("utf-8");
      res.on("data", (chunk: string) => {
        if (body.length < 64 * 1024) {
          body += chunk;
        }
      });
      res.on("end", () => {
        try {
          finish(JSON.parse(body) as ServiceHealthInfo);
        } catch {
          finish(null);
        }
      });
      res.on("error", () => finish(null));
    });
    req.on("error", () => finish(null));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(null);
    });
  });
}

function probeService(port: number): Promise<ServiceProbe> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: ServiceProbe) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };

    const req = http.get(`http://127.0.0.1:${port}/api/v1/health`, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        finish("down");
        return;
      }
      let body = "";
      res.setEncoding("utf-8");
      res.on("data", (chunk: string) => {
        if (body.length < 64 * 1024) {
          body += chunk;
        }
      });
      res.on("end", () => {
        let health: ServiceHealthInfo | null = null;
        try {
          health = JSON.parse(body) as ServiceHealthInfo;
        } catch {
          health = null;
        }
        // 端口上可能是任意程序：没有我们的签名一律视为「不是本工具的服务」。
        if (!health || health.service !== SERVICE_SIGNATURE) {
          finish("down");
          return;
        }
        const pageReq = http.get(`http://127.0.0.1:${port}/`, (pageRes) => {
          pageRes.resume();
          const contentType = String(pageRes.headers["content-type"] ?? "");
          if (pageRes.statusCode === 200 && contentType.includes("text/html")) {
            finish("ui");
            return;
          }
          finish("api-only");
        });
        pageReq.on("error", () => {
          finish("api-only");
        });
        pageReq.setTimeout(1500, () => {
          pageReq.destroy();
          finish("api-only");
        });
      });
      res.on("error", () => finish("down"));
    });
    req.on("error", () => {
      finish("down");
    });
    req.setTimeout(1500, () => {
      req.destroy();
      finish("down");
    });
  });
}

function findListenerPid(port: number): number | null {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  if (process.platform !== "win32") {
    try {
      const out = execFileSync("lsof", ["-t", `-iTCP:${port}`, "-sTCP:LISTEN"], {
        encoding: "utf-8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const pid = parseInt(out.trim().split(/\r?\n/)[0] ?? "", 10);
      if (Number.isFinite(pid) && pid > 0) {
        return pid;
      }
    } catch {
      return null;
    }
    return null;
  }

  try {
    const out = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess)`,
      ],
      {
        encoding: "utf-8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      }
    );
    const pid = parseInt(out.trim(), 10);
    if (Number.isFinite(pid) && pid > 0) {
      return pid;
    }
  } catch {
    return null;
  }
  return null;
}

function killPidTree(pid: number): void {
  if (!pid || pid <= 0) {
    return;
  }
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch (err) {
      console.error(`taskkill ${pid} failed:`, err);
    }
    return;
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch (err) {
    console.error(`kill ${pid} failed:`, err);
  }
}

/**
 * Stop a single PID WITHOUT its child tree. Game servers are spawned as
 * children of the Node service; a tree kill here would take them down every
 * time the service restarts. Orphaned game servers are re-adopted by the next
 * service start (persisted PID + identity verification).
 */
function killProcessOnly(pid: number): void {
  if (!pid || pid <= 0) {
    return;
  }
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch (err) {
      console.error(`taskkill ${pid} failed:`, err);
    }
    return;
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch (err) {
    console.error(`kill ${pid} failed:`, err);
  }
}

/** 读取进程命令行；失败返回 null（权限不足/进程已退出）。 */
function readProcessCommandLine(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) {
    return null;
  }
  try {
    if (process.platform === "win32") {
      const out = execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue).CommandLine`,
        ],
        {
          encoding: "utf-8",
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        }
      );
      const line = out.trim();
      return line.length > 0 ? line : null;
    }
    const raw = fs.readFileSync(`/proc/${pid}/cmdline`, "utf-8");
    const line = raw.replace(/\0/g, " ").trim();
    return line.length > 0 ? line : null;
  } catch {
    return null;
  }
}

/** 通过命令行判断是否为 Node 服务入口（health 不可用时的兜底校验）。 */
function looksLikeA3stService(pid: number): boolean {
  const commandLine = readProcessCommandLine(pid);
  if (!commandLine) {
    return false;
  }
  const normalized = commandLine.replace(/\\/g, "/").toLowerCase();
  return (
    normalized.includes("service/dist/index.js") ||
    normalized.includes("service/dist/index.cjs")
  );
}

/**
 * 确认端口监听者身份。返回 "service" 才允许收养/结束进程：
 * 先看 health 签名（最可靠），再用命令行兜底；两者都不匹配返回 null。
 */
async function identifyPortOccupant(pid: number, port: number): Promise<"service" | null> {
  const health = await fetchServiceHealth(port);
  if (health && health.service === SERVICE_SIGNATURE) {
    // health 声明的 PID 与监听者不一致，说明中间还有端口转发/代理，
    // 杀掉监听者不一定是结束我们的服务，按「非本服务」处理。
    if (typeof health.pid === "number" && health.pid !== pid) {
      console.warn(
        `Port ${port} health belongs to PID ${health.pid}, but listener is PID ${pid}`
      );
      return null;
    }
    return "service";
  }
  if (looksLikeA3stService(pid)) {
    return "service";
  }
  return null;
}

async function adoptListenerIfPresent(port: number): Promise<void> {
  const pid = findListenerPid(port);
  if (!pid || pid === process.pid) {
    return;
  }
  const health = await fetchServiceHealth(port);
  if (!health || health.service !== SERVICE_SIGNATURE) {
    console.warn(`Not adopting listener PID ${pid} on port ${port}: health signature missing`);
    return;
  }
  if (typeof health.pid === "number" && health.pid !== pid) {
    console.warn(`Not adopting listener PID ${pid} on port ${port}: health reports PID ${health.pid}`);
    return;
  }
  adoptedServicePid = pid;
  console.log(
    `Adopted existing service on port ${port} (PID ${pid}, version ${health.version ?? "unknown"})`
  );
}

/**
 * 释放端口。只有在确认监听者是本工具的服务后才结束进程：
 * 端口可能被任意程序占用，盲杀会误伤用户的其他软件。
 */
async function freeServicePort(port: number): Promise<boolean> {
  const pid = findListenerPid(port);
  if (!pid || pid === process.pid) {
    return true;
  }
  const identity = await identifyPortOccupant(pid, port);
  if (identity !== "service") {
    console.error(
      `Port ${port} is held by PID ${pid} which could not be verified as an A3ST service; refusing to kill`
    );
    dialog.showErrorBox(
      "端口被占用",
      `端口 ${port} 已被其他程序占用（PID ${pid}），且无法确认是本工具的服务，已取消自动结束进程。\n\n` +
        `请在被控设置中更换端口，或手动结束 PID ${pid} 后重试。`
    );
    return false;
  }
  // Soft kill only the listener: children (game servers) survive and are
  // adopted by the freshly started service.
  console.log(`Freeing port ${port} by stopping service PID ${pid} (children preserved)`);
  killProcessOnly(pid);
  if (adoptedServicePid === pid) {
    adoptedServicePid = null;
  }
  return true;
}

function readServiceLogTail(): string {
  const logPath = path.join(dataDir(), "service.log");
  try {
    const raw = fs.readFileSync(logPath, "utf-8");
    const lines = raw.split(/\r?\n/);
    const start = Math.max(0, lines.length - 25);
    return lines.slice(start).join("\n").trim();
  } catch {
    return "";
  }
}

async function waitForServiceReady(port: number, timeoutMs: number): Promise<ServiceProbe> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (serviceExited) {
      break;
    }
    const probe = await probeService(port);
    if (probe !== "down") {
      return probe;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return "down";
}

function getTrayIconPath(): string {
  if (isDev) {
    return path.join(repoRoot(), "apps", "desktop", "build", "icon.ico");
  }
  return path.join(process.resourcesPath, "assets", "icon.ico");
}

function getPreloadPath(): string {
  // Prefer sibling of main.js (works in asar and asar.unpacked).
  const candidates = [
    path.join(MAIN_DIR, "preload.cjs"),
    path.join(MAIN_DIR, "preload.js"),
    path.join(app.getAppPath(), "dist-electron", "preload.cjs"),
    path.join(app.getAppPath(), "dist-electron", "preload.js"),
  ];
  for (const candidate of candidates) {
    const unpacked = candidate.includes("app.asar")
      ? candidate.replace("app.asar", "app.asar.unpacked")
      : candidate;
    if (fs.existsSync(unpacked)) {
      return unpacked;
    }
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  console.error("Preload script not found. Tried:", candidates.join(" | "));
  return candidates[0];
}

function buildServiceSpawnOptions(entry: string): {
  executable: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
} {
  const settings = loadSettings();
  const host = settings.remoteAccessEnabled ? "0.0.0.0" : settings.host;
  const dir = dataDir();
  fs.mkdirSync(dir, { recursive: true });

  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(settings.port),
    HOST: host,
    DATA_DIR: dir,
    API_TOKEN: settings.apiToken,
    // 让 /health 的 version 与安装包保持一致（Service 侧回退自身 package.json）。
    A3ST_VERSION: app.getVersion(),
  };
  if (!isDev) {
    baseEnv.WEB_ROOT = getPackagedWebRoot();
  }

  if (isDev) {
    return {
      executable: "node",
      args: [entry],
      cwd: getServiceRoot(),
      env: baseEnv,
    };
  }

  return {
    executable: process.execPath,
    args: [entry],
    cwd: getServiceRoot(),
    env: {
      ...baseEnv,
      ELECTRON_RUN_AS_NODE: "1",
    },
  };
}

/** 启动失败时是否已向用户解释原因（避免主流程重复弹窗）。 */
let startupFailureExplained = false;

async function startService(): Promise<boolean> {
  stopService();
  startupFailureExplained = false;
  const settings = loadSettings();
  if (!(await freeServicePort(settings.port))) {
    startupFailureExplained = true;
    serviceExited = true;
    return false;
  }
  serviceGeneration += 1;
  const generation = serviceGeneration;
  serviceExited = false;

  const entry = getServiceEntryPath();
  if (!fs.existsSync(entry)) {
    console.warn(`Node service entry not found: ${entry}`);
    serviceExited = true;
    startupFailureExplained = true;
    dialog.showErrorBox(
      "服务未找到",
      `未找到 Node 服务入口（@a3st/service）。\n\n请先执行：\nnpm run build:service\n\n路径：${entry}`
    );
    return false;
  }

  const spawnOptions = buildServiceSpawnOptions(entry);
  console.log(`Starting Node service: ${spawnOptions.executable} ${spawnOptions.args.join(" ")}`);

  const logPath = path.join(dataDir(), "service.log");
  serviceLogFd = fs.openSync(logPath, "a");

  const child = spawn(spawnOptions.executable, spawnOptions.args, {
    cwd: spawnOptions.cwd,
    env: spawnOptions.env,
    stdio: ["ignore", serviceLogFd, serviceLogFd],
    windowsHide: true,
  });
  serviceProcess = child;

  child.on("exit", (code) => {
    console.log(`Node service exited with code ${code}`);
    if (generation !== serviceGeneration) {
      return;
    }
    if (serviceProcess === child) {
      serviceProcess = null;
    }
    serviceExited = true;
  });

  child.on("error", (err) => {
    console.error("Node service process error:", err);
    if (generation !== serviceGeneration) {
      return;
    }
    if (serviceProcess === child) {
      serviceProcess = null;
    }
    serviceExited = true;
  });
  return true;
}

function stopService(options: { killGameServers?: boolean } = {}): void {
  const kill = options.killGameServers ? killPidTree : killProcessOnly;
  if (serviceProcess && serviceProcess.pid && !serviceProcess.killed) {
    console.log(
      `Stopping Node service (PID ${serviceProcess.pid}, killGameServers=${!!options.killGameServers})...`
    );
    kill(serviceProcess.pid);
    serviceProcess = null;
  }
  if (adoptedServicePid) {
    console.log(`Stopping adopted service PID ${adoptedServicePid}...`);
    kill(adoptedServicePid);
    adoptedServicePid = null;
  }
  if (serviceLogFd !== null) {
    fs.closeSync(serviceLogFd);
    serviceLogFd = null;
  }
}

function getServiceStatus(): { running: boolean; pid?: number } {
  if (serviceProcess && serviceProcess.pid && !serviceProcess.killed) {
    return { running: true, pid: serviceProcess.pid };
  }
  if (adoptedServicePid) {
    return { running: true, pid: adoptedServicePid };
  }
  return { running: false };
}

function themeBackgroundColor(): string {
  if (nativeTheme.shouldUseDarkColors) {
    return "#1e1e1e";
  }
  return "#ffffff";
}

function syncWindowTheme(): void {
  if (!mainWindow) {
    return;
  }
  mainWindow.setBackgroundColor(themeBackgroundColor());
  mainWindow.webContents.send("theme:changed", nativeTheme.shouldUseDarkColors);
}

const MAX_IPC_TEXT_FILE_BYTES = 10 * 1024 * 1024;
/** 仅允许读取用户通过原生文件选择器明确授权的文件，防止渲染进程被注入后任意读盘。 */
const allowedDialogReadFiles = new Set<string>();

function normalizeLocalPathKey(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function registerIpcHandlers(): void {
  ipcMain.handle("theme:shouldUseDarkColors", () => nativeTheme.shouldUseDarkColors);

  ipcMain.handle("service:status", () => getServiceStatus());

  ipcMain.handle("service:settings:get", () => loadSettings());

  ipcMain.handle("service:settings:save", (_event, settings: ServiceSettings) => {
    const current = loadSettings();
    const normalized: ServiceSettings = {
      port: settings.port ?? DEFAULT_SETTINGS.port,
      host: settings.host ?? DEFAULT_SETTINGS.host,
      // 留空表示「自动生成」，不允许把本机 Service 保存为无鉴权。
      apiToken: settings.apiToken?.trim() ? settings.apiToken.trim() : generateApiToken(),
      remoteAccessEnabled: !!settings.remoteAccessEnabled,
      // Preserve tray preference even when the web client posts settings
      // without this field.
      closeBehavior: settings.closeBehavior ?? current.closeBehavior ?? "ask",
    };
    saveSettings(normalized);
  });

  ipcMain.handle("service:restart", async () => {
    const started = await startService();
    if (!started) {
      preferFileUi = true;
      return getServiceStatus();
    }
    const settings = loadSettings();
    serviceExited = false;
    const probe = await waitForServiceReady(settings.port, 30000);
    preferFileUi = probe !== "ui";
    return getServiceStatus();
  });

  ipcMain.handle("app:version", () => app.getVersion());
  ipcMain.handle("app:path", () => app.getAppPath());

  ipcMain.handle("shell:openPath", (_event, targetPath: string) => {
    if (typeof targetPath !== "string" || !targetPath.trim()) {
      return "无效路径";
    }
    const trimmed = targetPath.trim();
    // 禁止 UNC 网络路径（如 \\attacker\share），防止 SMB 凭据泄露或远程执行。
    if (trimmed.startsWith("\\\\") || trimmed.startsWith("//")) {
      return "禁止打开网络共享路径";
    }
    const resolved = path.resolve(trimmed);
    try {
      const stat = fs.statSync(resolved);
      if (!stat.isDirectory()) {
        return "仅允许打开本地目录";
      }
    } catch {
      return "目录不存在";
    }
    return shell.openPath(resolved);
  });

  ipcMain.handle("dialog:openFile", async (_event, options: Electron.OpenDialogOptions) => {
    const result = await dialog.showOpenDialog(options);
    if (!result.canceled) {
      for (const filePath of result.filePaths) {
        allowedDialogReadFiles.add(normalizeLocalPathKey(filePath));
      }
      if (allowedDialogReadFiles.size > 100) {
        const first = allowedDialogReadFiles.values().next().value;
        if (first !== undefined) {
          allowedDialogReadFiles.delete(first);
        }
      }
    }
    return result;
  });

  ipcMain.handle("fs:readTextFile", (_event, filePath: string) => {
    if (typeof filePath !== "string" || !filePath.trim()) {
      throw new Error("无效文件路径");
    }
    const key = normalizeLocalPathKey(filePath);
    if (!allowedDialogReadFiles.has(key)) {
      throw new Error("未授权的文件读取请求");
    }
    const resolved = path.resolve(filePath);
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size > MAX_IPC_TEXT_FILE_BYTES) {
      throw new Error("文件不存在或超过大小限制");
    }
    return fs.readFileSync(resolved, "utf-8");
  });
}

function createWindow(): void {
  const preloadPath = getPreloadPath();
  console.log(`Using preload: ${preloadPath}`);

  mainWindow = new BrowserWindow({
    width: 1100,
    height: 740,
    minWidth: 780,
    minHeight: 500,
    title: "Arma3 Server Tools",
    backgroundColor: themeBackgroundColor(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
    show: false,
  });

  // 去掉默认 File/Edit 菜单，避免「只有菜单栏+白屏」被误认为正常界面。
  mainWindow.setMenuBarVisibility(false);

  mainWindow.webContents.on("preload-error", (_event, preloadScriptPath, error) => {
    console.error(`Preload failed (${preloadScriptPath}):`, error);
  });

  let loadFallbackTried = false;
  mainWindow.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || loadFallbackTried || !mainWindow) {
        return;
      }
      console.error(`UI did-fail-load code=${errorCode} url=${validatedURL}: ${errorDescription}`);
      loadFallbackTried = true;
      const indexPath = getWebIndexPath();
      if (fs.existsSync(indexPath)) {
        console.warn(`Falling back to file UI: ${indexPath}`);
        mainWindow.loadFile(indexPath).catch((err) => {
          console.error("Fallback file UI load failed:", err);
          dialog.showErrorBox(
            "界面加载失败",
            `无法加载控制台界面。\n\n错误: ${errorDescription}\n地址: ${validatedURL}\n\n请确认本机服务已启动，或查看 service.log。`
          );
          mainWindow?.show();
        });
        return;
      }
      dialog.showErrorBox(
        "界面加载失败",
        `无法加载控制台界面。\n\n错误: ${errorDescription}\n地址: ${validatedURL}`
      );
      mainWindow.show();
    }
  );

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    console.error("Renderer gone:", details);
    dialog.showErrorBox(
      "界面进程已退出",
      `渲染进程异常（${details.reason}）。将尝试重新加载。`
    );
    if (mainWindow) {
      loadUiIntoWindow(mainWindow);
    }
  });

  mainWindow.on("ready-to-show", () => {
    mainWindow?.show();
  });

  mainWindow.on("show", () => {
    if (!mainWindow) {
      return;
    }
    const url = mainWindow.webContents.getURL();
    if (!url || url === "about:blank") {
      loadUiIntoWindow(mainWindow);
    }
  });

  mainWindow.on("close", (event) => {
    const win = mainWindow;
    if (isQuitting || !tray || !win) {
      return;
    }
    const behavior = loadSettings().closeBehavior ?? "ask";
    if (behavior === "quit") {
      event.preventDefault();
      quitApplication({ ask: false });
      return;
    }
    if (behavior === "tray") {
      event.preventDefault();
      mainWindow?.hide();
      return;
    }
    // "ask": let the user choose instead of silently hiding forever, which
    // made many users believe the app was closed while it kept running.
    event.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: "question",
      title: "关闭窗口",
      message: "要最小化到托盘还是退出程序？",
      detail: "最小化后后台服务与已启动的游戏服务器继续运行。退出时可选择是否一并停止游戏服务器。也可以在托盘菜单里修改本提醒行为。",
      buttons: ["最小化到托盘", "退出程序", "取消"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (choice === 0) {
      mainWindow?.hide();
    } else if (choice === 1) {
      quitApplication({ ask: true });
    }
  });

  loadUiIntoWindow(mainWindow);
}

/**
 * 安装包优先走本机 Service 静态页（http://127.0.0.1:port/）。
 * file:// 下部分动态 chunk / 路由切换易白屏；preload 在 http 回环仍可用。
 */
function loadUiIntoWindow(win: BrowserWindow): void {
  if (isDev) {
    win.loadURL("http://localhost:5173").catch((e) => {
      console.error("Failed to load dev server:", e);
      win.loadFile(getWebIndexPath()).catch((err) => {
        console.error("Failed to load packaged web index:", err);
      });
    });
    return;
  }

  const settings = loadSettings();
  const serviceUrl = `http://127.0.0.1:${settings.port}/`;
  if (preferFileUi) {
    const indexPath = getWebIndexPath();
    if (fs.existsSync(indexPath)) {
      console.warn(`Loading file UI because service page is not ready: ${indexPath}`);
      win.loadFile(indexPath).catch((err) => {
        console.error("file:// UI load failed:", err);
        dialog.showErrorBox(
          "界面加载失败",
          `无法打开控制台。\nService: ${serviceUrl}\nfile: ${indexPath}`
        );
        win.show();
      });
      return;
    }
  }
  console.log(`Loading UI from service: ${serviceUrl}`);
  win.loadURL(serviceUrl).catch((err) => {
    console.error("Service UI load failed:", err);
    const indexPath = getWebIndexPath();
    if (fs.existsSync(indexPath)) {
      win.loadFile(indexPath).catch((fileErr) => {
        console.error("file:// UI load failed:", fileErr);
        dialog.showErrorBox(
          "界面加载失败",
          `无法打开控制台。\nService: ${serviceUrl}\nfile: ${indexPath}`
        );
        win.show();
      });
      return;
    }
    dialog.showErrorBox(
      "界面文件缺失",
      `未找到控制台页面，且无法连接 ${serviceUrl}。\n日志：${path.join(dataDir(), "service.log")}`
    );
    win.show();
  });
}

/**
 * Unified quit flow: unlike the old silent stopService()+exit, the user now
 * chooses whether running game servers (children of the service) are stopped
 * too. Default keeps them alive; the next service start re-adopts them.
 */
function quitApplication(options: { ask: boolean }): void {
  if (isQuitting) {
    return;
  }
  let killGameServers = false;
  if (options.ask) {
    const dialogOptions = {
      type: "question" as const,
      title: "退出程序",
      message: "正在运行的游戏服务器如何处理？",
      detail: "选择“保持运行”时，Arma3 服务器进程将继续运行，下次打开工具会自动接管管理。",
      buttons: ["退出并保持服务器运行", "退出并停止服务器", "取消"],
      defaultId: 0,
      cancelId: 2,
      noLink: true as const,
    };
    const choice = mainWindow
      ? dialog.showMessageBoxSync(mainWindow, dialogOptions)
      : dialog.showMessageBoxSync(dialogOptions);
    if (choice === 2) {
      return;
    }
    killGameServers = choice === 1;
  }
  isQuitting = true;
  stopService({ killGameServers });
  tray?.destroy();
  tray = null;
  app.exit(0);
}

function saveCloseBehavior(behavior: "ask" | "tray" | "quit"): void {
  const settings = loadSettings();
  settings.closeBehavior = behavior;
  saveSettings(settings);
}

function createTray(): void {
  const iconPath = getTrayIconPath();

  let icon: Electron.NativeImage;
  if (fs.existsSync(iconPath)) {
    icon = nativeImage.createFromPath(iconPath);
  } else {
    icon = nativeImage.createEmpty();
  }

  tray = new Tray(icon);
  tray.setToolTip("Arma3 Server Tools");
  const currentBehavior = loadSettings().closeBehavior ?? "ask";
  const contextMenu = Menu.buildFromTemplate([
    { label: "显示窗口", click: () => mainWindow?.show() },
    { type: "separator" },
    {
      label: "点击关闭按钮时",
      submenu: ([
        { value: "ask", label: "每次询问" },
        { value: "tray", label: "最小化到托盘" },
        { value: "quit", label: "退出程序" },
      ] as const).map((item) => ({
        label: item.label,
        type: "radio" as const,
        checked: currentBehavior === item.value,
        click: () => saveCloseBehavior(item.value),
      })),
    },
    { type: "separator" },
    {
      label: "退出…",
      click: () => quitApplication({ ask: true }),
    },
  ]);
  tray.setContextMenu(contextMenu);
  tray.on("double-click", () => mainWindow?.show());
}

function checkInstallPath(): boolean {
  const exePath = app.getPath("exe");
  if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(exePath)) {
    dialog.showErrorBox(
      "安装路径错误",
      `安装路径包含中文字符，可能导致运行异常。\n\n当前路径：${exePath}\n\n请重新安装到不含中文的目录。`
    );
    return false;
  }
  return true;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    if (!checkInstallPath()) {
      app.quit();
      return;
    }

    // 隐藏应用默认菜单（File/Edit/...），避免白屏时看起来像「空壳菜单程序」。
    Menu.setApplicationMenu(null);

    registerIpcHandlers();
    nativeTheme.themeSource = "system";
    nativeTheme.on("updated", syncWindowTheme);
    const settings = loadSettings();
    let probe = await probeService(settings.port);
    if (probe === "down") {
      const started = await startService();
      if (started) {
        probe = await waitForServiceReady(settings.port, 30000);
      }
    } else if (apiTokenGeneratedThisLaunch) {
      // 升级前遗留的旧 Service 以「无 Token」运行；Token 刚生成，必须重启它才能对齐，
      // 否则控制台的本机连接会全部 401。startService 只结束 Service，不动游戏服进程。
      console.log("Generated API token on first launch; restarting existing service to apply it");
      const started = await startService();
      probe = started ? await waitForServiceReady(settings.port, 30000) : "down";
    } else {
      await adoptListenerIfPresent(settings.port);
      console.log(`Reusing service already listening on ${settings.port} (${probe})`);
    }
    preferFileUi = probe !== "ui";
    if (probe === "down") {
      const startedEntry = fs.existsSync(getServiceEntryPath());
      if (startedEntry && !startupFailureExplained) {
        const tail = readServiceLogTail();
        let detail = `本机服务未能响应 http://127.0.0.1:${settings.port}/api/v1/health。\n\n日志：${path.join(dataDir(), "service.log")}`;
        if (tail.length > 0) {
          detail = `${detail}\n\n${tail}`;
        }
        dialog.showErrorBox("服务未就绪", detail);
      }
    } else if (probe === "api-only") {
      dialog.showErrorBox(
        "控制台页面未就绪",
        `服务已在 http://127.0.0.1:${settings.port}/ 响应，但首页不是控制台页面（常见为 HTTP 404）。\n已改用本地界面。若日志中是端口被占用或拒绝访问，可在被控设置里更换端口后重启服务。\n\n日志：${path.join(dataDir(), "service.log")}`
      );
    }
    createWindow();
    createTray();
  });

  app.on("before-quit", () => {
    stopService();
  });

  app.on("window-all-closed", () => {
    // keep running in tray
  });

  app.on("activate", () => {
    if (mainWindow) {
      mainWindow.show();
    }
  });
}
