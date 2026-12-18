import { execFileSync } from "node:child_process";
import * as path from "node:path";
import * as fs from "node:fs";
import { finished } from "node:stream/promises";
import { EventEmitter } from "node:events";
import { spawnConsoleCapture, type ConsoleCaptureHandle } from "./console-capture.js";
import {
  buildDedicatedServerUpdateArguments,
  buildGuardCodeLoginArguments,
  buildLoginClause,
  buildWorkshopDownloadArguments,
  redactPasswordInArguments,
  redactSteamCmdConsoleChunk,
} from "./arguments.js";
import {
  authStateLabel,
  detectAuthStateFromOutput,
  type SteamCmdAuthState,
  type SteamCmdLoginMode,
} from "./login-mode.js";
import { sanitizeSteamCmdOutput } from "./output-sanitize.js";
import {
  hasWorkshopDownloadFailure,
  parseWorkshopDownloadSuccessIds,
  resolveWorkshopDownloadMissingIds,
} from "./workshop-download-result.js";
import {
  normalizeWorkshopRoot,
  type SteamCmdPathContext,
} from "./path-helper.js";
import { markWorkshopModsSynced } from "./workshop-update.js";
import { ensureWorkshopContentDirectory } from "../settings/steamcmd-settings.js";
import {
  isLinux,
  isWindows,
  resolveSteamCmdPath,
  steamCmdArchiveFileName,
  steamCmdBootstrapRelativePath,
  steamCmdDownloadUrl,
  steamCmdEntryName,
} from "../platform/index.js";
import { killProcessTree } from "../process/identity.js";
import { describeNetworkError, proxyFetch } from "./proxy-fetch.js";
import { SteamCmdQueue } from "./queue.js";
import { operationSignal } from "../util/operation-context.js";
import { maintenanceLocks, physicalLockPath, type LockScope } from "../maintenance/locks.js";

export class MaintenanceSteamError extends Error {
  constructor(readonly code: "AUTH_REQUIRED" | "AUTH_FAILED" | "DOWNLOAD_FAILED" | "STEAM_PATH_MISMATCH" | "STEAM_NOT_INSTALLED") { super(code); }
}
export interface MaintenanceSteamSession {
  readonly signal: AbortSignal;
  authenticateCached(): Promise<void>;
  downloadOnce(ids: number[]): Promise<void>;
}

const BOOTSTRAP_MARKER = steamCmdBootstrapRelativePath();
const SESSION_OUTPUT_MAX_CHARS = 500000;

export interface SteamCmdOptions {
  installDir: string;
  username?: string;
  password?: string;
}

interface SessionRunCapture {
  console: string;
  exitCode: number | null;
  exePath: string;
  argumentsString: string;
}

export class SteamCmdManager extends EventEmitter {
  private activeCapture: ConsoleCaptureHandle | null = null;
  private installDir: string;
  private _pathContext: SteamCmdPathContext;
  private sessionLogDir: string;
  private _username = "";
  private _password = "";
  private _loginMode: SteamCmdLoginMode = "password";
  private _authState: SteamCmdAuthState = "idle";
  private _workshopRoot = "";
  private _serverInstallPath = "";
  private _proxyUrl = "";
  private sessionOutput = "";
  private latestSessionLogPath = "";
  private _aborted = false;
  /** 整次 SteamCMD 业务操作互斥（下载/更新/安装），不仅限单个子进程。 */
  private _busy = false;
  private readonly queue = new SteamCmdQueue();
  /**
   * 每次开始操作 +1；取消时再 +1，使旧协程即使被 clearAbort 也无法继续拉起进程。
   */
  private _runId = 0;

  constructor(installDir: string, pathContext?: SteamCmdPathContext) {
    super();
    this.installDir = installDir;
    this._pathContext = pathContext ?? {
      applicationBase: installDir,
      userDataDirectory: installDir,
    };
    this.sessionLogDir = path.join(installDir, "logs", "steamcmd");
    fs.mkdirSync(this.sessionLogDir, { recursive: true });
    // 上次异常退出可能留下 steamcmd 占着安装目录，导致新任务立刻失败或被系统锁死。
    // 该清理在 Windows 上要拉起 PowerShell（最长 3s），不能同步阻塞服务启动：
    // 延后到事件循环空闲执行，首次下载前足够完成。
    setImmediate(() => {
      try {
        if (!this.isBusy) this.purgeOrphanSteamCmdProcesses();
      } catch {
        /* ignore cleanup errors */
      }
    });
  }

  setCredentials(username: string, password: string): void {
    this.assertSettingsMutable(username !== this._username || password !== this._password);
    this._username = username;
    this._password = password;
  }

  setLoginMode(mode: SteamCmdLoginMode): void {
    const next = mode === "cached" ? "cached" : "password";
    this.assertSettingsMutable(next !== this._loginMode);
    this._loginMode = next;
  }

  setWorkshopRoot(workshopRoot: string): void {
    const next = normalizeWorkshopRoot(this._pathContext, workshopRoot);
    this.assertSettingsMutable(next !== this._workshopRoot);
    this._workshopRoot = next;
  }

  setServerInstallPath(serverInstallPath: string): void {
    const next = serverInstallPath.trim();
    this.assertSettingsMutable(next !== this._serverInstallPath);
    this._serverInstallPath = next;
  }

  setProxyUrl(proxyUrl: string): void {
    this._proxyUrl = proxyUrl.trim();
  }

  get proxyUrl(): string {
    return this._proxyUrl;
  }

  get workshopRoot(): string {
    return this._workshopRoot;
  }

  get pathContext(): SteamCmdPathContext {
    return this._pathContext;
  }

  get serverInstallPath(): string {
    return this._serverInstallPath;
  }

  get loginMode(): SteamCmdLoginMode {
    return this._loginMode;
  }

  get authState(): SteamCmdAuthState {
    return this._authState;
  }

  get hasCredentials(): boolean {
    if (!this._username) {
      return false;
    }
    if (this._loginMode === "cached") {
      return true;
    }
    return !!this._password;
  }

  get isInstalled(): boolean {
    const entryPath = resolveSteamCmdPath(this.installDir);
    const bootstrapPath = path.join(this.installDir, BOOTSTRAP_MARKER);
    return fs.existsSync(entryPath) && fs.existsSync(bootstrapPath);
  }

  get isRunning(): boolean {
    return this.queue.isBusy || this.activeCapture !== null;
  }

  get isBusy(): boolean {
    return this.queue.isBusy;
  }

  get pendingCount(): number { return this.queue.pendingCount; }

  /** 禁止新业务并等待当前协程/捕获进程收尾；关闭依赖前必须等待此方法。 */
  close(): Promise<void> { return this.queue.close(); }

  private assertSettingsMutable(changed: boolean): void {
    if (changed && this.isBusy) throw new Error("SteamCMD 队列尚未结束，不能更改目录或登录设置");
  }

  get steamCmdDir(): string {
    return this.installDir;
  }

  async ensureInstalled(): Promise<void> {
    return this.withExclusiveLock(async (runId) => {
      await this.ensureInstalledBody(runId);
    });
  }

  private async ensureInstalledBody(runId: number): Promise<void> {
    this.throwIfStaleOrAborted(runId);
    if (this.isInstalled) {
      return;
    }
    fs.mkdirSync(this.installDir, { recursive: true });
    this.emit("progress", "下载 SteamCMD...");
    const archiveName = steamCmdArchiveFileName();
    const archivePath = path.join(this.installDir, archiveName);
    const downloadUrl = steamCmdDownloadUrl();
    let response;
    try {
      response = await proxyFetch(downloadUrl, { timeoutMs: 180000 });
    } catch (e) {
      throw new Error(
        `无法下载 SteamCMD（${downloadUrl}）。${describeNetworkError(e)}。请检查该域名是否被 hosts 拦截、能否访问 Steam CDN，或配置 HTTPS_PROXY；也可手动把 steamcmd.zip 解压到 SteamCMD 目录。`
      );
    }
    this.throwIfStaleOrAborted(runId);
    if (!response.ok || !response.body) {
      throw new Error(`下载 SteamCMD 失败: HTTP ${response.status}（${downloadUrl}）`);
    }
    const reader = response.body.getReader();
    const writer = fs.createWriteStream(archivePath);
    let streamError: unknown = null;
    writer.on("error", (err) => {
      streamError = err;
    });
    const total = parseInt(response.headers.get("content-length") ?? "0", 10);
    let received = 0;
    try {
      while (true) {
        this.throwIfStaleOrAborted(runId);
        if (streamError) {
          throw streamError;
        }
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        received += value.length;
        writer.write(value);
        if (total > 0) {
          this.emit("progress", `下载 SteamCMD... ${Math.round((received / total) * 100)}%`);
        }
      }
      writer.end();
      await finished(writer);
    } catch (err) {
      await new Promise<void>((resolve) => {
        if (writer.closed) {
          resolve();
          return;
        }
        const fallback = setTimeout(resolve, 200);
        writer.once("close", () => {
          clearTimeout(fallback);
          resolve();
        });
        writer.destroy();
      });
      await reader.cancel().catch(() => {});
      try {
        if (fs.existsSync(archivePath)) {
          fs.unlinkSync(archivePath);
        }
      } catch {
        /* ignore cleanup error */
      }
      throw err;
    }

    this.throwIfStaleOrAborted(runId);
    this.emit("progress", "解压 SteamCMD...");
    if (isWindows()) {
      await this.extractSteamCmdWindowsArchive(archivePath, this.installDir);
    } else if (isLinux()) {
      await this.extractSteamCmdLinuxArchive(archivePath, this.installDir);
    } else {
      throw new Error(`当前平台 (${process.platform}) 不支持自动安装 SteamCMD，请手动安装。`);
    }

    const entryPath = resolveSteamCmdPath(this.installDir);
    if (!fs.existsSync(entryPath)) {
      throw new Error(`解压完成但未找到 ${steamCmdEntryName()}，请检查网络或手动下载 SteamCMD。`);
    }
    if (isLinux()) {
      fs.chmodSync(entryPath, 0o755);
    }
    if (fs.existsSync(archivePath)) {
      fs.unlinkSync(archivePath);
    }

    if (!this.isInstalled) {
      this.throwIfStaleOrAborted(runId);
      this.emit("progress", "初始化 SteamCMD...");
      await this.runBootstrapUpdate(runId);
      if (!this.isInstalled) {
        throw new Error(
          "SteamCMD 初始化未完成，缺少 public 资源文件。请确认可访问 Steam CDN 后重试。"
        );
      }
    }

    this.emit("progress", "SteamCMD 安装完成");
  }

  private async runBootstrapUpdate(runId: number): Promise<void> {
    const timeoutMs = 180000;
    let output = "";
    const timer = setTimeout(() => {
      this.kill();
    }, timeoutMs);

    try {
      this.sessionOutput = "";
      const exitCode = await this.runCapturedProcess(runId, "+quit", (chunk) => {
        output += chunk;
      });
      this.throwIfStaleOrAborted(runId);
      if (!this.isInstalled) {
        throw new Error(`SteamCMD 初始化未完成\n${output.slice(-500)}`);
      }
      if (exitCode !== 0 && exitCode !== null) {
        throw new Error(`SteamCMD 初始化退出码: ${exitCode}\n${output.slice(-500)}`);
      }
      this.emit("complete", output);
    } finally {
      clearTimeout(timer);
    }
  }

  /** 安装/更新 Arma 3 专用服务器 */
  async updateServer(serverDir?: string, onOutput?: (line: string) => void): Promise<void> {
    return this.withExclusiveLock(async (runId) => {
      await this.ensureInstalledBody(runId);
      this.requireCredentials();
      this.throwIfStaleOrAborted(runId);
      const installDir = serverDir ?? (this._serverInstallPath || this.installDir);
      this.markLoginAttempt();
      const argumentsString = buildDedicatedServerUpdateArguments(
        this._username,
        this._password,
        installDir,
        { loginMode: this._loginMode },
      );
      await this.runSteamCmdArguments(runId, argumentsString, onOutput, { isAppUpdate: true });
    }, () => ({ paths: [{ path: path.resolve(serverDir ?? (this._serverInstallPath || this.installDir)), mode: "write" }] }));
  }

  /** 下载 Workshop 模组 */
  async downloadWorkshopMods(modIds: number[], onOutput?: (line: string) => void): Promise<void> {
    modIds = [...modIds];
    return this.withExclusiveLock(async (runId) => {
      await this.ensureInstalledBody(runId);
      this.requireCredentials();

      if (!modIds.length) {
        throw new Error("没有要下载的 Workshop 模组 ID。");
      }

      const workshopRoot = normalizeWorkshopRoot(this._pathContext, this._workshopRoot);
      if (!workshopRoot.trim()) {
        throw new Error(
          "SteamCMD 程序目录未配置。请在「工具 → SteamCMD 设置」中填写，或点「下载 SteamCMD」使用工具内置目录。"
        );
      }

      ensureWorkshopContentDirectory(workshopRoot);

      const uniqueIds = dedupePositiveIds(modIds);
      this.markLoginAttempt();
      const batchArgs = buildWorkshopDownloadArguments(
        this._username,
        this._password,
        workshopRoot,
        uniqueIds,
        { loginMode: this._loginMode },
      );
      let batchOutput = "";
      try {
        this.throwIfStaleOrAborted(runId);
        batchOutput = await this.runSteamCmdArguments(runId, batchArgs, onOutput, {
          isWorkshop: true,
          emitComplete: false,
        });
      } catch (err) {
        this.throwIfStaleOrAborted(runId);
        const msg = err instanceof Error ? err.message : String(err);
        // Guard/手机确认必须立即上抛：继续重试会再次拉起 SteamCMD 登录，
        // 形成连续认证请求（登录风暴），极易触发 Steam 风控。
        if (this._authState === "waiting_guard" || this.needsSteamGuard(msg)) {
          throw err;
        }
        const hint = `[提示] 批量下载未完全成功，将检查失败项并重试。详情: ${msg.slice(0, 200)}\n`;
        this.appendSessionOutput(hint);
        this.emit("output", hint);
        onOutput?.(hint);
      }

      // Retry remaining items in ONE merged SteamCMD process per attempt
      // (single login), instead of one process per mod (which caused the
      // "crazy login storm"). validate only on the final attempt.
      let remaining = resolveWorkshopDownloadMissingIds(uniqueIds, batchOutput);
      const maxRounds = 2;
      for (let round = 1; round <= maxRounds && remaining.length > 0; round++) {
        this.throwIfStaleOrAborted(runId);
        const isLastRound = round === maxRounds;
        const hint =
          `[重试] 尚有 ${remaining.length} 个模组未确认完成，合并为单个 SteamCMD 进程重试 `
          + `第 ${round}/${maxRounds} 轮${isLastRound ? "（含 validate 校验）" : ""}: ${remaining.join(", ")}\n`;
        this.appendSessionOutput(hint);
        this.emit("output", hint);
        onOutput?.(hint);

        await new Promise<void>((resolve) => setTimeout(resolve, 1500));
        this.throwIfStaleOrAborted(runId);

        const retryArgs = buildWorkshopDownloadArguments(
          this._username,
          this._password,
          workshopRoot,
          remaining,
          { validate: isLastRound, loginMode: this._loginMode },
        );
        let retryOutput = "";
        try {
          retryOutput = await this.runSteamCmdArguments(runId, retryArgs, onOutput, {
            isWorkshop: true,
            emitComplete: false,
          });
        } catch (err) {
          this.throwIfStaleOrAborted(runId);
          const msg = err instanceof Error ? err.message : String(err);
          // 与批量轮一致：Guard 场景禁止任何后续重试。
          if (this._authState === "waiting_guard" || this.needsSteamGuard(msg)) {
            throw err;
          }
          const failHint = `[失败] 重试轮出错: ${msg}\n`;
          this.appendSessionOutput(failHint);
          this.emit("output", failHint);
          onOutput?.(failHint);
        }
        // If the retry produced no parseable output at all, keep all as remaining
        // so we don't silently drop them.
        remaining = resolveWorkshopDownloadMissingIds(remaining, retryOutput);
      }

      this.throwIfStaleOrAborted(runId);

      if (remaining.length > 0) {
        throw new Error(
          `以下 Workshop 模组下载失败（超时或未完成）: ${remaining.join(", ")}。`
          + `大体积模组（如 CUP Terrains - Core / 583496184）可稍后再单独下载，或检查磁盘空间与网络。`,
        );
      }

      // Pack mtimes often lag Workshop time_updated; stamp synced folders so the
      // UI / cron stop reporting permanent "有更新" after a confirmed download.
      markWorkshopModsSynced(workshopRoot, uniqueIds);

      this.emit("complete", this.sessionOutput);
    }, () => {
      const root = normalizeWorkshopRoot(this._pathContext, this._workshopRoot);
      return { paths: [
        ...dedupePositiveIds(modIds).map((id) => ({ path: path.join(root, "steamapps", "workshop", "content", "107410", String(id)), mode: "write" as const })),
        { path: path.join(root, "steamapps", "workshop", "appworkshop_107410.acf"), mode: "write" as const },
      ] };
    });
  }

  /** 整批占用现有 FIFO，直到验证/回滚结束才放行其他下载。会话不可逃逸或重复下载。 */
  withMaintenanceSession<T>(fn: (session: MaintenanceSteamSession) => Promise<T>): Promise<T> {
    return this.withExclusiveLock(async (runId, signal) => {
      let active = true, authenticated = false, attempted = false, downloading = false;
      const assertActive = () => { if (!active) throw new Error("维护 SteamCMD 会话已结束"); this.throwIfStaleOrAborted(runId); };
      const assertPaths = () => {
        if (!this.isInstalled) throw new MaintenanceSteamError("STEAM_NOT_INSTALLED");
        const actual = path.join(this.installDir, "steamapps", "workshop");
        const configured = path.join(this._workshopRoot, "steamapps", "workshop");
        if (!this._workshopRoot || physicalLockPath(actual) !== physicalLockPath(configured)) throw new MaintenanceSteamError("STEAM_PATH_MISMATCH");
      };
      try {
        return await fn({ signal,
          authenticateCached: async () => {
            assertActive(); assertPaths();
            if (attempted) throw new MaintenanceSteamError("AUTH_FAILED");
            attempted = true;
            if (!this._username) throw new MaintenanceSteamError("AUTH_REQUIRED");
            this._authState = "cached_login";
            const output = await this.runMaintenanceProcess(runId, `${buildLoginClause(this._username, "", "cached")} +quit`, false);
            // “正在使用缓存登录”及退出码 0 均不足以证明认证完成。
            if (!/Logged in OK|Logging in user[^\r\n]*\.\.\.\s*OK/i.test(output)) throw new MaintenanceSteamError("AUTH_FAILED");
            authenticated = true; this._authState = "authenticated";
          },
          downloadOnce: async (ids) => {
            assertActive(); assertPaths();
            if (!authenticated || downloading) throw new MaintenanceSteamError("DOWNLOAD_FAILED");
            if (!ids.length || ids.some((id) => !Number.isSafeInteger(id) || id <= 0) || new Set(ids).size !== ids.length) throw new MaintenanceSteamError("DOWNLOAD_FAILED");
            downloading = true;
            const args = buildWorkshopDownloadArguments(this._username, "", this._workshopRoot, ids, { loginMode: "cached", validate: true });
            const output = await maintenanceLocks.run({ paths: ids.map((id) => ({ path: path.join(this.installDir, "steamapps", "workshop", "content", "107410", String(id)), mode: "write" })) }, () => this.runMaintenanceProcess(runId, args, true));
            if (hasWorkshopDownloadFailure(output) || resolveWorkshopDownloadMissingIds(ids, output).length) throw new MaintenanceSteamError("DOWNLOAD_FAILED");
            // 不依赖 .a3st-synced 标记，也不在底层宣布维护成功；上层必须复查 ACF、签名和健康。
          },
        });
      } finally { active = false; }
    }, () => ({ paths: [{ path: path.join(this.installDir, "steamapps", "workshop", "appworkshop_107410.acf"), mode: "write" }] }));
  }

  private async runMaintenanceProcess(runId: number, args: string, workshop: boolean): Promise<string> {
    let output = "", timedOut = false;
    const timer = setTimeout(() => { timedOut = true; this.kill(); }, workshop ? 6 * 3600000 : 120000);
    try {
      this.sessionOutput = "";
      const exitCode = await this.runCapturedProcess(runId, args, (chunk) => { output += chunk; }, true);
      this.throwIfStaleOrAborted(runId);
      this.writeSessionLogFile(this.createSessionLogPath(), { console: output, exitCode, exePath: resolveSteamCmdPath(this.installDir), argumentsString: args }, { isWorkshop: workshop });
      if (this.needsSteamGuard(output)) { this._authState = "waiting_guard"; throw new MaintenanceSteamError("AUTH_REQUIRED"); }
      if (timedOut || exitCode !== 0 || detectAuthStateFromOutput(output) === "auth_failed") throw new MaintenanceSteamError(workshop ? "DOWNLOAD_FAILED" : "AUTH_FAILED");
      return output;
    } finally { clearTimeout(timer); }
  }

  /**
   * 全局互斥：同一时刻只允许一次 SteamCMD 业务操作。
   * 取消时提升 runId，旧协程在检查点会失败，且不会被新操作的 clearAbort 复活。
   */
  private async withExclusiveLock<T>(fn: (runId: number, signal: AbortSignal) => Promise<T>, scope: () => LockScope = () => ({})): Promise<T> {
    return this.queue.enqueue(async (signal) => maintenanceLocks.run(scope(), async () => {
      this._busy = true;
      this._aborted = false;
      const runId = ++this._runId;
      const abort = () => this.abortActive();
      signal.addEventListener("abort", abort, { once: true });
      try {
        this.throwIfStaleOrAborted(runId);
        const result = await fn(runId, signal);
        this.throwIfStaleOrAborted(runId);
        return result;
      } finally {
        signal.removeEventListener("abort", abort);
        this._busy = false;
      }
    }), operationSignal.getStore());
  }

  private requireCredentials(): void {
    if (!this._username) {
      throw new Error("SteamCMD 账号未配置。请在「工具 → SteamCMD 设置」中填写账号。");
    }
    if (this._loginMode === "password" && !this._password) {
      throw new Error(
        "SteamCMD 密码未配置。请填写密码，或将登录模式改为「优先使用本机登录缓存」。",
      );
    }
  }

  private markLoginAttempt(): void {
    this._authState = this._loginMode === "cached" ? "cached_login" : "password_login";
    const hint =
      this._loginMode === "cached"
        ? "[登录] 优先使用本机登录缓存（仅用户名，省略密码参数）\n"
        : "[登录] 使用用户名/密码登录\n";
    this.appendSessionOutput(hint);
    this.emit("output", hint);
  }

  private updateAuthStateFromOutput(output: string): void {
    const detected = detectAuthStateFromOutput(output);
    if (detected) {
      this._authState = detected;
    }
  }

  private throwIfGuardPending(output: string): void {
    this.updateAuthStateFromOutput(output);
    if (this._authState !== "waiting_guard" && !this.needsSteamGuard(output)) {
      return;
    }
    this._authState = "waiting_guard";
    const label = authStateLabel(this._authState);
    throw new Error(
      `SteamCMD 需要手机确认（${label}）。已停止自动重试以避免连续认证请求；`
      + `请在手机上批准后，再手动重新触发一次下载/更新以完成重新授权。`,
    );
  }

  /** 使用一次性 Steam Guard 令牌验证登录并写入本机缓存（令牌仅在内存使用，不落盘）。 */
  async loginWithGuardCode(options: {
    username: string;
    password: string;
    guardCode: string;
    onOutput?: (line: string) => void;
  }): Promise<{ authenticated: boolean; authState: SteamCmdAuthState; output: string }> {
    const username = options.username.trim();
    const password = options.password;
    const guardCode = options.guardCode.replace(/\s+/g, "").trim();
    if (!username) {
      throw new Error("请填写 Steam 用户名。");
    }
    if (!password) {
      throw new Error("令牌登录需要提供 Steam 密码（或先保存密码）。");
    }
    if (!guardCode) {
      throw new Error("请输入 Steam Guard 令牌验证码。");
    }

    return this.withExclusiveLock(async (runId) => {
      await this.ensureInstalledBody(runId);
      this.throwIfStaleOrAborted(runId);

      this._authState = "password_login";
      this.sessionOutput = "";
      const startHint = "[登录] 使用用户名、密码与一次性 Steam Guard 令牌验证登录...\n";
      this.appendSessionOutput(startHint);
      this.emit("output", startHint);
      options.onOutput?.(startHint);

      const args = buildGuardCodeLoginArguments(username, password, guardCode);
      const sessionLogPath = this.createSessionLogPath();
      let combined = "";
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        this.kill();
      }, 120_000);

      let exitCode: number | null = null;
      try {
        exitCode = await this.runCapturedProcess(
          runId,
          args,
          (chunk) => {
            combined += chunk;
            options.onOutput?.(chunk);
          },
          false,
          { password, guardCode },
        );
      } finally {
        clearTimeout(timer);
      }

      this.throwIfStaleOrAborted(runId);
      this.writeSessionLogFile(
        sessionLogPath,
        {
          console: combined,
          exitCode,
          exePath: resolveSteamCmdPath(this.installDir),
          argumentsString: args,
        },
        {},
        { password, guardCode },
      );

      if (timedOut) {
        this._authState = "guard_timeout";
        throw new Error("SteamCMD 令牌验证超时，请检查网络连接或稍后重试。");
      }
      if (/Rate Limit Exceeded/i.test(combined)) {
        this._authState = "auth_failed";
        throw new Error("Steam 登录尝试过于频繁（Rate Limit Exceeded），请稍后再试。");
      }
      if (/Invalid Login Auth Code|Two-factor code mismatch/i.test(combined)) {
        this._authState = "auth_failed";
        throw new Error("Steam Guard 令牌无效或已过期，请刷新手机/邮箱验证码后重试。");
      }
      if (detectAuthStateFromOutput(combined) === "auth_failed") {
        this._authState = "auth_failed";
        throw new Error("Steam 账号或密码错误，登录失败。");
      }
      if (this.needsSteamGuard(combined)) {
        this._authState = "waiting_guard";
        throw new Error("仍需 Steam Guard 验证（令牌可能已过期），请刷新动态码后重试。");
      }

      const succeeded =
        exitCode === 0
        || /Logged in OK|Logging in user[^\r\n]*\.\.\.\s*OK|Waiting for user info\.\.\.\s*OK/i.test(combined);
      if (succeeded) {
        this._authState = "authenticated";
        this.emit("complete", combined);
        return {
          authenticated: true,
          authState: this._authState,
          output: combined,
        };
      }

      this._authState = "auth_failed";
      throw new Error(`SteamCMD 令牌登录失败（退出码 ${exitCode ?? "null"}）`);
    });
  }

  /** 使用与 C# ProcessStartInfo.Arguments 相同的参数字符串启动 SteamCMD。 */
  private async runSteamCmdArguments(
    runId: number,
    argumentsString: string,
    onOutput?: (line: string) => void,
    flags: {
      isWorkshop?: boolean;
      isAppUpdate?: boolean;
      emitComplete?: boolean;
    } = {},
    retryCount = 0,
  ): Promise<string> {
    this.throwIfStaleOrAborted(runId);
    if (this.activeCapture !== null) {
      throw new Error("SteamCMD 进程已在运行，请等待当前任务完成");
    }

    const sessionLogPath = this.createSessionLogPath();
    this.sessionOutput = "";
    const shouldEmitComplete = flags.emitComplete !== false;

    let combined = "";
    const exitCode = await this.runCapturedProcess(runId, argumentsString, (chunk) => {
      const clean = sanitizeSteamCmdOutput(chunk);
      combined += clean;
      onOutput?.(clean);
    });

    // 用户取消后不得再走 Workshop 早退/内部重试，否则会继续拉起 SteamCMD。
    this.throwIfStaleOrAborted(runId);

    const captureResult: SessionRunCapture = {
      console: combined,
      exitCode,
      exePath: resolveSteamCmdPath(this.installDir),
      argumentsString,
    };
    this.writeSessionLogFile(sessionLogPath, captureResult, flags);
    this.updateAuthStateFromOutput(combined);

    // Guard / 手机确认：仅根据本次输出判定。已批准并成功的日志不得因上次
    // 残留的 waiting_guard 状态被误杀；未完成时绝不自动重试。
    if (this.needsSteamGuard(combined)) {
      this.throwIfGuardPending(combined);
    }

    if (flags.isWorkshop && hasWorkshopDownloadFailure(combined)) {
      // 部分失败：不抛错，交由调用方按缺失列表统一重试/判定，避免重复登录风暴。
      return combined;
    }

    if (exitCode === 0 || this.isSteamCmdOutputSuccess(combined, flags)) {
      if (!this.needsSteamGuard(combined)) {
        this._authState = "authenticated";
      }
      if (shouldEmitComplete) {
        this.emit("complete", combined);
      }
      return combined;
    }
    if (
      !this._aborted
      && runId === this._runId
      && retryCount < 1
      && this.shouldRetrySteamCmd(exitCode, combined)
      && !this.needsSteamGuard(combined)
    ) {
      this.throwIfStaleOrAborted(runId);
      const retryHint = "Update complete, launching SteamCMD...\n";
      this.appendSessionOutput(retryHint);
      this.emit("output", retryHint);
      onOutput?.(retryHint);
      await new Promise<void>((resolve) => setTimeout(resolve, 2000));
      this.throwIfStaleOrAborted(runId);
      return this.runSteamCmdArguments(runId, argumentsString, onOutput, flags, retryCount + 1);
    }
    throw new Error(`SteamCMD 退出代码: ${exitCode}\n${combined.slice(-500)}`);
  }

  private async runCapturedProcess(
    runId: number,
    argumentsString: string,
    onChunk: (chunk: string) => void,
    stopOnGuard = false,
    secrets?: { password?: string; guardCode?: string },
  ): Promise<number | null> {
    this.throwIfStaleOrAborted(runId);
    let guardPending = false, authTail = "";
    const password = secrets?.password ?? this._password;
    const guardCode = secrets?.guardCode;
    const exePath = resolveSteamCmdPath(this.installDir);
    const capture = await spawnConsoleCapture(
      exePath,
      argumentsString,
      this.installDir,
      (chunk) => {
        const clean = redactSteamCmdConsoleChunk(
          sanitizeSteamCmdOutput(chunk),
          password,
          guardCode,
        );
        this.appendSessionOutput(clean);
        this.emit("output", clean);
        onChunk(clean);
        if (stopOnGuard) {
          authTail = (authTail + clean).slice(-4096);
          if (this.needsSteamGuard(authTail)) { guardPending = true; this.kill(); }
        }
      },
      this.installDir,
      { password, guardCode, proxyUrl: this._proxyUrl || undefined },
    );
    this.activeCapture = capture;
    try {
      // 异步创建 capture 期间可能已取消；迟到的进程也必须终止并等待退出，不能释放队列空窗。
      if (guardPending || this._aborted || runId !== this._runId) this.kill();
      return await capture.waitForExit();
    } finally {
      if (this.activeCapture === capture) {
        this.activeCapture = null;
      }
    }
  }

  private createSessionLogPath(): string {
    const stamp = formatSessionLogStamp();
    return path.join(this.sessionLogDir, `steamcmd_${stamp}.log`);
  }

  private writeSessionLogFile(
    logFilePath: string,
    capture: SessionRunCapture,
    flags: { isWorkshop?: boolean; isAppUpdate?: boolean },
    secrets?: { password?: string; guardCode?: string },
  ): void {
    const safeArgs = redactPasswordInArguments(
      capture.argumentsString,
      secrets?.password ?? this._password,
      secrets?.guardCode,
    );
    const success =
      capture.exitCode === 0 ||
      this.isSteamCmdOutputSuccess(capture.console, flags);
    const builder: string[] = [
      `时间: ${new Date().toISOString().replace("T", " ").slice(0, 19)}`,
      `程序: ${capture.exePath}`,
      `参数: ${safeArgs}`,
      `退出码: ${capture.exitCode ?? "null"}`,
      `成功: ${success}`,
      `捕获: ${isWindows() ? "静默运行 + console_log.txt" : "stdout/stderr 管道"}`,
      "",
      "--- console ---",
      capture.console.trimEnd(),
    ];
    try {
      fs.writeFileSync(logFilePath, builder.join("\n"), "utf-8");
      this.latestSessionLogPath = logFilePath;
    } catch {
      /* best effort */
    }
  }

  private isSteamCmdOutputSuccess(
    output: string,
    flags: { isWorkshop?: boolean; isAppUpdate?: boolean },
  ): boolean {
    if (/Success!\s+App\s+['"]233780['"]/i.test(output)) {
      return true;
    }
    if (flags.isAppUpdate && /fully installed|already up to date/i.test(output)) {
      return true;
    }
    if (flags.isWorkshop) {
      if (hasWorkshopDownloadFailure(output)) {
        return false;
      }
      // Accept any success/up-to-date phrasing SteamCMD emits, not just
      // "Success. Downloaded item" — otherwise already-current mods read as
      // failures and trigger needless retries (and re-logins).
      return parseWorkshopDownloadSuccessIds(output).length > 0;
    }
    return false;
  }

  private appendSessionOutput(text: string): void {
    this.sessionOutput += text;
    if (this.sessionOutput.length > SESSION_OUTPUT_MAX_CHARS) {
      this.sessionOutput = this.sessionOutput.slice(-SESSION_OUTPUT_MAX_CHARS);
    }
  }

  private shouldRetrySteamCmd(exitCode: number | null, output: string): boolean {
    if (exitCode === 7 && /Update complete, launching/i.test(output)) {
      return true;
    }
    return false;
  }

  /** 检查 Steam 是否仍卡在 Guard（已批准并登录成功时必须返回 false）。 */
  needsSteamGuard(logText: string): boolean {
    return detectAuthStateFromOutput(logText) === "waiting_guard";
  }

  async getLatestLog(maxLines = 300): Promise<string> {
    return this.getAggregatedLog(maxLines);
  }

  getAggregatedLog(maxLines = 300): string {
    if (this.sessionOutput.trim()) {
      return tailTextLines(this.sessionOutput, maxLines);
    }
    return sanitizeSteamCmdOutput(this.readLatestSessionLogTail(maxLines));
  }

  private readLatestSessionLogTail(maxLines: number): string {
    const latest = this.findLatestSessionLogPath();
    if (!latest) {
      return "";
    }
    try {
      const content = fs.readFileSync(latest, "utf-8");
      const marker = "--- console ---";
      const idx = content.indexOf(marker);
      if (idx >= 0) {
        return tailTextLines(content.slice(idx + marker.length), maxLines);
      }
      const legacyStdout = "--- stdout ---";
      const legacyIdx = content.indexOf(legacyStdout);
      if (legacyIdx >= 0) {
        return tailTextLines(content.slice(legacyIdx), maxLines);
      }
      return tailTextLines(content, maxLines);
    } catch (err) {
      return `无法读取日志: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private findLatestSessionLogPath(): string {
    if (this.latestSessionLogPath && fs.existsSync(this.latestSessionLogPath)) {
      return this.latestSessionLogPath;
    }
    if (!fs.existsSync(this.sessionLogDir)) {
      return "";
    }
    const files = fs
      .readdirSync(this.sessionLogDir)
      .filter((name) => name.startsWith("steamcmd_") && name.endsWith(".log"))
      .sort();
    if (files.length === 0) {
      return "";
    }
    return path.join(this.sessionLogDir, files[files.length - 1]);
  }

  kill(): void {
    const capture = this.activeCapture;
    const pid = capture?.pid;
    if (capture) {
      try {
        capture.kill();
      } catch {
        /* ignore */
      }
      // 保持 activeCapture 直到 waitForExit 结束，避免互斥空窗期再起一个进程。
    }
    if (pid) {
      killProcessTree(pid);
    }
  }

  /** 全局停止会同时撤销等待项；单任务取消只作用于该任务自己的信号。 */
  requestAbort(): void {
    const active = this._busy;
    this.queue.cancelAll();
    if (!active) this.abortActive();
  }

  private abortActive(): void {
    this._aborted = true;
    // 使进行中的 runId 立刻失效；即便随后有人清 abort 标志，旧协程也不能继续。
    this._runId += 1;
    const hint = "[取消] 用户已请求停止 SteamCMD，将不再重试。\n";
    this.appendSessionOutput(hint);
    this.emit("output", hint);
    this.kill();
    this.purgeOrphanSteamCmdProcesses();
  }

  clearAbort(): void {
    this._aborted = false;
  }

  get isAborted(): boolean {
    return this._aborted;
  }

  /**
   * 杀掉本工具 SteamCMD 安装目录下仍存活的 steamcmd 进程（含自更新拉起的孤儿）。
   * 服务重启后构造时也会调用，避免「已占用」残留。
   */
  purgeOrphanSteamCmdProcesses(): number {
    return killSteamCmdProcessesUnderDir(this.installDir);
  }

  private throwIfStaleOrAborted(runId: number): void {
    if (this._aborted || runId !== this._runId) {
      throw new Error("SteamCMD 操作已取消");
    }
  }

  private async extractSteamCmdWindowsArchive(archivePath: string, destDir: string): Promise<void> {
    // execFile + 参数数组：路径经环境变量传给 PowerShell，不拼接 shell 字符串，消除引号/元字符注入面。
    try {
      execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Expand-Archive -LiteralPath $env:A3ST_ZIP -DestinationPath $env:A3ST_DEST -Force",
        ],
        {
          stdio: "pipe",
          timeout: 180000,
          windowsHide: true,
          env: { ...process.env, A3ST_ZIP: archivePath, A3ST_DEST: destDir },
        }
      );
    } catch (err) {
      throw new Error(`解压 SteamCMD 失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async extractSteamCmdLinuxArchive(archivePath: string, destDir: string): Promise<void> {
    try {
      execFileSync("tar", ["-xzf", archivePath, "-C", destDir], {
        stdio: "pipe",
        timeout: 180000,
      });
    } catch (err) {
      throw new Error(`解压 SteamCMD 失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

let sessionLogSeq = 0;

function formatSessionLogStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  sessionLogSeq = (sessionLogSeq + 1) % 10000;
  const seq = String(sessionLogSeq).padStart(4, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}_${ms}_${seq}`;
}

function dedupePositiveIds(modIds: readonly number[]): number[] {
  const seen = new Set<number>();
  const result: number[] = [];
  for (const modId of modIds) {
    if (modId === 0 || seen.has(modId)) {
      continue;
    }
    seen.add(modId);
    result.push(modId);
  }
  return result;
}

function tailTextLines(text: string, maxLines: number): string {
  const lines = text.split(/\r?\n/);
  if (lines.length <= maxLines) {
    return lines.join("\n").trimEnd();
  }
  return lines.slice(-maxLines).join("\n").trimEnd();
}

/** 仅终止位于 steamCmdInstallDir 下的 steamcmd 进程，避免误杀其它目录实例。 */
export function killSteamCmdProcessesUnderDir(steamCmdInstallDir: string): number {
  const root = path.resolve(steamCmdInstallDir);
  if (!root) {
    return 0;
  }
  try {
    if (isWindows()) {
      return killSteamCmdWindows(root);
    }
    return killSteamCmdUnix(root);
  } catch {
    return 0;
  }
}

function killSteamCmdWindows(root: string): number {
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$root = $env:A3ST_STEAMCMD_ROOT",
    "$n = 0",
    // Get-Process 比 Get-CimInstance 轻；避免 powershell -Command - + stdin 在 CI 上挂死。
    "Get-Process -Name steamcmd -ErrorAction SilentlyContinue | ForEach-Object {",
    "  $exe = $_.Path",
    "  if ($exe -and $exe.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) {",
    "    Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue",
    "    $script:n++",
    "  }",
    "}",
    "Write-Output $n",
  ].join("\n");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  try {
    const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      encoding: "utf-8",
      timeout: 3000,
      env: { ...process.env, A3ST_STEAMCMD_ROOT: root },
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const parsed = parseInt(String(out).trim().split(/\r?\n/).pop() ?? "0", 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  } catch {
    return 0;
  }
  return 0;
}

function killSteamCmdUnix(root: string): number {
  const entry = resolveSteamCmdPath(root);
  let killed = 0;
  try {
    const out = execFileSync("ps", ["-eo", "pid=,args="], {
      encoding: "utf-8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of out.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      const space = trimmed.indexOf(" ");
      if (space <= 0) {
        continue;
      }
      const pid = parseInt(trimmed.slice(0, space), 10);
      const args = trimmed.slice(space + 1);
      if (!Number.isFinite(pid) || pid <= 0) {
        continue;
      }
      if (pid === process.pid) {
        continue;
      }
      const hit =
        args.includes(entry)
        || (args.includes("steamcmd") && args.includes(root));
      if (!hit) {
        continue;
      }
      if (killProcessTree(pid)) {
        killed += 1;
      }
    }
  } catch {
    return killed;
  }
  return killed;
}
