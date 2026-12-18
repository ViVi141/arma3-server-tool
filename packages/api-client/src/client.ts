import type {
  ApiResponse,
  LegacyTaskResponse,
  HealthData,
  AuthStatusData,
  AuthLoginData,
  SseTicketData,
  ScheduleData,
  ServerHealthData,
  ActionsData,
  ServerSummary,
  ServerStatus,
  ArmaServerConfig,
  TaskPayload,
  TaskData,
  AsyncTaskResponse,
  TaskStatus,
  MissionUploadResult,
  ModHtmlUploadData,
  PreflightData,
  LogData,
  SteamCmdStatusData,
  SteamCmdSettingsData,
  SteamNetworkOptimizeResult,
  DashboardData,
  RconPlayersData,
  BikeySummaryData,
  SteamWorkshopModInfo,
  WorkshopLocalModRef,
  ModScanData,
  BanEntry,
  MissionEntry,
  LogFileEntry,
  ServerPathsData,
  BikeyFileEntry,
  SnapshotEntry,
  MonitoringStatsPoint,
  MonitoringPlayerRow,
  MonitoringSummaryData,
  CreateServerResult,
  UiSettings,
  ModScanPathEntry,
  ServerSyncState,
} from "./types";

import type { OperationEvent, OperationEventPage, MaintenanceResult, NotificationSettings, NotificationSettingsData, EmailDelivery, WebhookSettings, WebhookSettingsData, WebhookDelivery, PostureFinding, AuditEntry } from "./operations";
import type { MaintenanceDiscovery, MaintenancePreview } from "./maintenance";

export type * from "./types";

export interface ClientOptions {
  baseUrl: string;
  token?: string;
  useCredentials?: boolean;
  csrfToken?: string;
  fetchImpl?: typeof fetch;
}

/** 仅保存在进程/页面内存中的会话 CSRF Token，永不写入 localStorage。 */
const csrfTokenByBaseUrl = new Map<string, string>();

export function setSessionCsrfToken(baseUrl: string, csrfToken: string | null | undefined): void {
  const key = baseUrl.trim().replace(/\/+$/, "");
  if (!csrfToken) {
    csrfTokenByBaseUrl.delete(key);
    return;
  }
  csrfTokenByBaseUrl.set(key, csrfToken);
}

export function getSessionCsrfToken(baseUrl: string): string | undefined {
  return csrfTokenByBaseUrl.get(baseUrl.trim().replace(/\/+$/, ""));
}

export class A3stClient {
  readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly useCredentials: boolean;
  private readonly explicitCsrfToken: string | undefined;
  private readonly f: typeof fetch;

  constructor(options: ClientOptions) {
    this.baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
    this.token = options.token;
    this.useCredentials = options.useCredentials === true;
    this.explicitCsrfToken = options.csrfToken;
    this.f = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  }

  // ---- helpers ----

  private credentialsMode(): RequestCredentials {
    return this.useCredentials ? "include" : "same-origin";
  }

  private headers(extra?: Record<string, string>, includeCsrf = false): Record<string, string> {
    const h: Record<string, string> = { ...extra };
    if (this.token) {
      h["Authorization"] = `Bearer ${this.token}`;
    } else if (includeCsrf) {
      const csrf = this.explicitCsrfToken ?? getSessionCsrfToken(this.baseUrl);
      if (csrf) {
        h["X-A3ST-CSRF"] = csrf;
      }
    }
    return h;
  }

  private async parseJsonSafe<T>(r: Response): Promise<T> {
    const text = await r.text();
    if (!text.trim()) {
      return {
        success: false,
        data: null,
        error: `HTTP ${r.status}`,
      } as T;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      return {
        success: false,
        data: null,
        error: `HTTP ${r.status}`,
      } as T;
    }
  }

  private async get<T>(path: string): Promise<ApiResponse<T>> {
    const r = await this.f(`${this.baseUrl}${path}`, {
      headers: this.headers(),
      credentials: this.credentialsMode(),
    });
    return this.parseJsonSafe<ApiResponse<T>>(r);
  }

  private async post<T>(path: string, body?: unknown): Promise<ApiResponse<T>> {
    const r = await this.f(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: this.headers(body != null ? { "Content-Type": "application/json" } : undefined, true),
      body: body != null ? JSON.stringify(body) : undefined,
      credentials: this.credentialsMode(),
    });
    return this.parseJsonSafe<ApiResponse<T>>(r);
  }

  private async put<T>(path: string, body?: unknown): Promise<ApiResponse<T>> {
    const r = await this.f(`${this.baseUrl}${path}`, {
      method: "PUT",
      headers: this.headers(body != null ? { "Content-Type": "application/json" } : undefined, true),
      body: body != null ? JSON.stringify(body) : undefined,
      credentials: this.credentialsMode(),
    });
    return this.parseJsonSafe<ApiResponse<T>>(r);
  }

  private async deleteReq<T>(path: string): Promise<ApiResponse<T>> {
    const r = await this.f(`${this.baseUrl}${path}`, {
      method: "DELETE",
      headers: this.headers(undefined, true),
      credentials: this.credentialsMode(),
    });
    return this.parseJsonSafe<ApiResponse<T>>(r);
  }

  async postRaw(path: string, init: RequestInit): Promise<Response> {
    return this.f(`${this.baseUrl}${path}`, {
      ...init,
      credentials: init.credentials ?? this.credentialsMode(),
      headers: { ...this.headers(undefined, true), ...(init.headers as Record<string, string> | undefined) },
    });
  }

  // ---- Health & Auth ----

  async health(): Promise<ApiResponse<HealthData>> {
    return this.get("/api/v1/health");
  }

  async authStatus(): Promise<ApiResponse<AuthStatusData>> {
    const res = await this.get<AuthStatusData>("/api/v1/auth/status");
    if (res.success && res.data) {
      setSessionCsrfToken(this.baseUrl, res.data.csrfToken);
    }
    return res;
  }

  async login(token: string, remember = true): Promise<ApiResponse<AuthLoginData>> {
    const res = await this.post<AuthLoginData>("/api/v1/auth/login", { token, remember });
    if (res.success && res.data?.csrfToken) {
      setSessionCsrfToken(this.baseUrl, res.data.csrfToken);
    }
    return res;
  }

  async logout(): Promise<ApiResponse<{ message: string }>> {
    const res = await this.post<{ message: string }>("/api/v1/auth/logout");
    setSessionCsrfToken(this.baseUrl, null);
    return res;
  }

  async createSseTicket(): Promise<ApiResponse<SseTicketData>> {
    return this.post<SseTicketData>("/api/v1/auth/sse-ticket");
  }

  async getSchedule(serverUuid?: string): Promise<ApiResponse<ScheduleData>> {
    const qs = serverUuid ? `?serverUuid=${encodeURIComponent(serverUuid)}` : "";
    return this.get<ScheduleData>(`/api/v1/schedule${qs}`);
  }

  // ---- Actions ----

  async actions(): Promise<ApiResponse<ActionsData>> {
    return this.get("/api/v1/actions");
  }

  // ---- 运维事件与通知 ----

  async opsEvents(after?: number, limit = 100): Promise<ApiResponse<OperationEventPage>> {
    const query = new URLSearchParams({ limit: String(limit) });
    if (after !== undefined) query.set("after", String(after));
    return this.get(`/api/v1/ops/events?${query}`);
  }

  async acknowledgeOpsEvent(id: string): Promise<ApiResponse<OperationEvent>> {
    return this.post(`/api/v1/ops/events/${encodeURIComponent(id)}/acknowledge`);
  }

  async getMaintenance(id: string): Promise<ApiResponse<MaintenanceResult>> {
    return this.get(`/api/v1/ops/maintenance/${encodeURIComponent(id)}`);
  }

  async getMaintenanceUpdates(uuid: string): Promise<ApiResponse<MaintenanceDiscovery[]>> {
    return this.get(`/api/v1/servers/${encodeURIComponent(uuid)}/maintenance/updates`);
  }

  async checkMaintenanceUpdates(uuid: string): Promise<ApiResponse<MaintenanceDiscovery[]>> {
    return this.post(`/api/v1/servers/${encodeURIComponent(uuid)}/maintenance/check`);
  }

  async previewMaintenance(uuid: string, keys: string[]): Promise<ApiResponse<MaintenancePreview>> {
    return this.post(`/api/v1/servers/${encodeURIComponent(uuid)}/maintenance/preview`, { keys });
  }

  /** 执行／重试必须带幂等 requestId；接口立即返回批次 ID，进度从检查点查询。 */
  async executeMaintenance(uuid: string, keys: string[], requestId: string): Promise<ApiResponse<{ id: string; state: string }>> {
    return this.post(`/api/v1/servers/${encodeURIComponent(uuid)}/maintenance/execute`, { keys, requestId });
  }

  async retryMaintenance(id: string, requestId: string): Promise<ApiResponse<{ id: string; state: string }>> {
    return this.post(`/api/v1/ops/maintenance/${encodeURIComponent(id)}/retry`, { requestId });
  }

  async cancelMaintenance(id: string): Promise<ApiResponse<{ cancelled: boolean }>> {
    return this.post(`/api/v1/ops/maintenance/${encodeURIComponent(id)}/cancel`);
  }

  /** 仅用于需人工介入的批次：确认现场已处理后显式释放维护锁，备份与事件证据保留。 */
  async resolveMaintenance(id: string): Promise<ApiResponse<{ id: string; state: string; result: string | null }>> {
    return this.post(`/api/v1/ops/maintenance/${encodeURIComponent(id)}/resolve`, { confirm: "manual_handled" });
  }

  async listMaintenance(): Promise<ApiResponse<MaintenanceResult[]>> {
    return this.get("/api/v1/ops/maintenance");
  }

  async getNotificationSettings(): Promise<ApiResponse<NotificationSettingsData>> {
    return this.get("/api/v1/ops/notifications/settings");
  }

  async saveNotificationSettings(settings: NotificationSettings): Promise<ApiResponse<NotificationSettingsData>> {
    return this.put("/api/v1/ops/notifications/settings", settings);
  }

  async testNotification(): Promise<ApiResponse<EmailDelivery>> {
    return this.post("/api/v1/ops/notifications/test");
  }

  async emailDeliveries(): Promise<ApiResponse<EmailDelivery[]>> {
    return this.get("/api/v1/ops/notifications/deliveries");
  }

  async getWebhookSettings(): Promise<ApiResponse<WebhookSettingsData>> {
    return this.get("/api/v1/ops/notifications/webhooks");
  }

  async saveWebhookSettings(settings: WebhookSettings): Promise<ApiResponse<WebhookSettingsData>> {
    return this.put("/api/v1/ops/notifications/webhooks", settings);
  }

  async testWebhook(channel?: string): Promise<ApiResponse<WebhookDelivery[]>> {
    return this.post("/api/v1/ops/notifications/webhooks/test", channel === undefined ? {} : { channel });
  }

  async webhookDeliveries(): Promise<ApiResponse<WebhookDelivery[]>> {
    return this.get("/api/v1/ops/notifications/webhooks/deliveries");
  }

  async securityPosture(): Promise<ApiResponse<{ findings: PostureFinding[] }>> {
    return this.get("/api/v1/security/posture");
  }

  async auditLog(limit = 100): Promise<ApiResponse<{ items: AuditEntry[] }>> {
    return this.get(`/api/v1/audit?limit=${encodeURIComponent(String(limit))}`);
  }

  // ---- Servers ----

  async listServers(reload = false): Promise<ServerSummary[]> {
    const qs = reload ? "?reload=true" : "";
    const r = await this.f(`${this.baseUrl}/api/v1/servers${qs}`, {
      headers: this.headers(),
      credentials: this.credentialsMode(),
    });
    const parsed = await this.parseJsonSafe<ServerSummary[] | ApiResponse<unknown>>(r);
    if (!r.ok) {
      const msg = !Array.isArray(parsed) && parsed?.error ? parsed.error : `HTTP ${r.status}`;
      const err = new Error(msg) as Error & { status?: number };
      err.status = r.status;
      throw err;
    }
    return Array.isArray(parsed) ? parsed : [];
  }

  async serverStatus(uuid: string): Promise<ServerStatus> {
    const r = await this.f(`${this.baseUrl}/api/v1/servers/${uuid}/status`, {
      headers: this.headers(),
      credentials: this.credentialsMode(),
    });
    const parsed = await this.parseJsonSafe<ServerStatus & { error?: string }>(r);
    if (!r.ok) {
      const err = new Error(parsed?.error ?? `HTTP ${r.status}`) as Error & { status?: number };
      err.status = r.status;
      throw err;
    }
    return parsed;
  }

  async serverHealth(uuid: string): Promise<ApiResponse<ServerHealthData>> {
    return this.get(`/api/v1/servers/${uuid}/health`);
  }

  async getDashboard(uuid: string): Promise<ApiResponse<DashboardData>> {
    return this.get(`/api/v1/servers/${uuid}/dashboard`);
  }

  async getRconPlayers(uuid: string): Promise<ApiResponse<RconPlayersData>> {
    return this.get(`/api/v1/servers/${uuid}/rcon/players`);
  }

  async getBikeySummary(uuid: string): Promise<ApiResponse<BikeySummaryData>> {
    return this.get(`/api/v1/servers/${uuid}/mods/bikeys`);
  }

  async getConfig(uuid: string, reload = false): Promise<ApiResponse<ArmaServerConfig>> {
    const qs = reload ? "?reload=true" : "";
    return this.get(`/api/v1/servers/${uuid}/config${qs}`);
  }

  async patchConfig(uuid: string, patch: Partial<ArmaServerConfig>, writeCfg = false): Promise<ApiResponse<ArmaServerConfig>> {
    const qs = writeCfg ? "?writeCfg=true" : "";
    const r = await this.f(`${this.baseUrl}/api/v1/servers/${uuid}/config${qs}`, {
      method: "PATCH",
      headers: this.headers({ "Content-Type": "application/json" }, true),
      body: JSON.stringify(patch),
      credentials: this.credentialsMode(),
    });
    return r.json();
  }

  async createServer(configName: string, serverDir?: string): Promise<ApiResponse<CreateServerResult>> {
    return this.post("/api/v1/servers", { configName, serverDir });
  }

  async cloneServer(uuid: string): Promise<ApiResponse<CreateServerResult>> {
    return this.post(`/api/v1/servers/${uuid}/clone`);
  }

  async deleteServer(uuid: string): Promise<ApiResponse<{ message: string }>> {
    return this.deleteReq(`/api/v1/servers/${uuid}`);
  }

  async renameServer(uuid: string, newName: string): Promise<ApiResponse<{ message: string }>> {
    return this.put(`/api/v1/servers/${uuid}/rename`, { newName });
  }

  async getModScan(
    uuid: string,
    options?: { bikeyMode?: "shallow" | "full" }
  ): Promise<ApiResponse<ModScanData>> {
    const mode = options?.bikeyMode;
    const qs = mode === "full" ? "?bikeyMode=full" : "";
    return this.get(`/api/v1/servers/${uuid}/mods${qs}`);
  }

  async getBans(uuid: string): Promise<ApiResponse<BanEntry[]>> {
    return this.get(`/api/v1/servers/${uuid}/bans`);
  }

  async saveBans(uuid: string, bans: BanEntry[]): Promise<ApiResponse<{ message: string; count: number }>> {
    return this.put(`/api/v1/servers/${uuid}/bans`, bans);
  }

  async getBikeyFiles(uuid: string): Promise<ApiResponse<{ keysDir: string; files: BikeyFileEntry[] }>> {
    return this.get(`/api/v1/servers/${uuid}/mods/bikeys/files`);
  }

  async scanMissions(uuid: string): Promise<ApiResponse<{ missions: MissionEntry[]; scanned: number }>> {
    return this.get(`/api/v1/servers/${uuid}/missions/scan`);
  }

  async getDiagnostics(uuid: string): Promise<ApiResponse<PreflightData>> {
    return this.get(`/api/v1/servers/${uuid}/diagnostics`);
  }

  async listLogFiles(
    uuid: string,
    kind: "rpt" | "battleye" | "console" | "all" = "all"
  ): Promise<
    ApiResponse<{
      files: LogFileEntry[];
      serverDir: string;
      noLogs?: boolean;
      searchedDirs?: { path: string; exists: boolean; note: string }[];
    }>
  > {
    return this.get(`/api/v1/servers/${uuid}/logs?kind=${kind}`);
  }

  async syncMonitoringPlayers(uuid: string): Promise<ApiResponse<{ synced: number }>> {
    return this.post(`/api/v1/servers/${uuid}/monitoring/sync-players`);
  }

  async exportMonitoringHtml(uuid: string): Promise<ApiResponse<{ html: string }>> {
    return this.get(`/api/v1/servers/${uuid}/monitoring/export/html`);
  }

  async exportMonitoringCsv(
    uuid: string,
    kind: "stats" | "players" = "stats"
  ): Promise<ApiResponse<{ csv: string }>> {
    return this.get(`/api/v1/servers/${uuid}/monitoring/export/csv?kind=${kind}`);
  }

  async getServerPaths(uuid: string): Promise<ApiResponse<ServerPathsData>> {
    return this.get(`/api/v1/servers/${uuid}/paths`);
  }

  async listSnapshots(uuid: string): Promise<ApiResponse<SnapshotEntry[]>> {
    return this.get(`/api/v1/servers/${uuid}/snapshots`);
  }

  async createSnapshot(uuid: string, label: string): Promise<ApiResponse<SnapshotEntry>> {
    return this.post(`/api/v1/servers/${uuid}/snapshots`, { label });
  }

  async restoreSnapshot(uuid: string, snapshotId: string): Promise<ApiResponse<{ message: string }>> {
    return this.post(`/api/v1/servers/${uuid}/snapshots/${snapshotId}/restore`);
  }

  async getMonitoringSummary(uuid: string): Promise<ApiResponse<MonitoringSummaryData>> {
    return this.get(`/api/v1/servers/${uuid}/monitoring/summary`);
  }

  async getMonitoringStats(uuid: string, hours = 24): Promise<ApiResponse<{ stats: MonitoringStatsPoint[] }>> {
    return this.get(`/api/v1/servers/${uuid}/monitoring/stats?hours=${hours}`);
  }

  async getMonitoringPlayers(uuid: string): Promise<ApiResponse<{ players: MonitoringPlayerRow[] }>> {
    return this.get(`/api/v1/servers/${uuid}/monitoring/players`);
  }

  async getSyncState(uuid: string): Promise<ApiResponse<ServerSyncState>> {
    return this.get(`/api/v1/servers/${uuid}/sync-state`);
  }

  async getUiSettings(): Promise<ApiResponse<UiSettings>> {
    return this.get("/api/v1/settings/ui");
  }

  async saveUiSettings(settings: UiSettings): Promise<ApiResponse<UiSettings>> {
    return this.put("/api/v1/settings/ui", settings);
  }

  async getModScanPaths(): Promise<ApiResponse<{ paths: ModScanPathEntry[] }>> {
    return this.get("/api/v1/settings/mod-scan-paths");
  }

  async saveModScanPaths(paths: ModScanPathEntry[]): Promise<ApiResponse<{ paths: ModScanPathEntry[]; message: string }>> {
    return this.put("/api/v1/settings/mod-scan-paths", { paths });
  }

  async fetchWorkshopModDetails(
    modIds: number[],
    localMods?: WorkshopLocalModRef[]
  ): Promise<ApiResponse<{ mods: SteamWorkshopModInfo[] }>> {
    return this.post("/api/v1/workshop/mod-details", { modIds, localMods });
  }

  async validateModPath(modPath: string): Promise<ApiResponse<{ valid: boolean }>> {
    return this.post("/api/v1/mods/validate-path", { path: modPath });
  }

  // ---- Tasks ----

  async submitTask(payload: TaskPayload): Promise<ApiResponse<TaskData | AsyncTaskResponse>> {
    // Detect: if async, the server returns different shape
    return this.post("/api/v1/task", payload);
  }

  async submitTaskLegacy(payload: TaskPayload): Promise<LegacyTaskResponse> {
    const r = await this.f(`${this.baseUrl}/api/v1/task`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }, true),
      body: JSON.stringify(payload),
      credentials: this.credentialsMode(),
    });
    return r.json();
  }

  async getTask(taskId: string): Promise<ApiResponse<TaskStatus>> {
    return this.get(`/api/v1/tasks/${taskId}`);
  }

  async cancelTask(taskId: string): Promise<ApiResponse<{ message: string; status?: string }>> {
    return this.deleteReq(`/api/v1/tasks/${taskId}`);
  }

  async pollTask(
    taskId: string,
    intervalMs = 2000,
    timeoutMs = 600000
  ): Promise<TaskStatus> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const res = await this.getTask(taskId);
      if (!res.success || !res.data) {
        throw new Error(res.error ?? "任务查询失败");
      }
      const status = res.data.status;
      if (status === "Succeeded" || status === "Failed" || status === "Cancelled") {
        return res.data;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, intervalMs);
      });
    }
    throw new Error("任务等待超时");
  }

  // ---- Files ----

  async uploadMissionPbo(
    uuid: string,
    file: File | Blob,
    options?: { addToMissionList?: boolean; writeCfg?: boolean }
  ): Promise<ApiResponse<MissionUploadResult>> {
    const qs = new URLSearchParams();
    if (options?.addToMissionList) qs.set("addToMissionList", "true");
    if (options?.writeCfg) qs.set("writeCfg", "true");

    const form = new FormData();
    form.append("file", file);

    const r = await this.f(`${this.baseUrl}/api/v1/servers/${uuid}/files/mission-pbo?${qs}`, {
      method: "POST",
      headers: this.headers(undefined, true),
      body: form,
      credentials: this.credentialsMode(),
    });
    return r.json();
  }

  async uploadModHtml(
    uuid: string,
    html: string,
    options?: { mode?: string; writeCfg?: boolean }
  ): Promise<ApiResponse<ModHtmlUploadData>> {
    const qs = new URLSearchParams();
    if (options?.mode) qs.set("mode", options.mode);
    if (options?.writeCfg) qs.set("writeCfg", "true");

    const r = await this.f(`${this.baseUrl}/api/v1/servers/${uuid}/files/mod-list-html?${qs}`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "text/html" }, true),
      body: html,
      credentials: this.credentialsMode(),
    });
    return r.json();
  }

  // ---- Preflight ----

  async preflight(uuid: string): Promise<ApiResponse<PreflightData>> {
    return this.get(`/api/v1/servers/${uuid}/preflight`);
  }

  // ---- Logs ----

  async readLogs(
    uuid: string,
    logKind: "rpt" | "battleye" | "console" | "all" = "rpt",
    options?: { tail?: number; file?: string }
  ): Promise<ApiResponse<LogData>> {
    const qs = new URLSearchParams();
    qs.set("kind", logKind);
    if (options?.tail) {
      qs.set("tail", String(options.tail));
    }
    if (options?.file) {
      qs.set("file", options.file);
    }
    return this.get(`/api/v1/servers/${uuid}/logs/read?${qs.toString()}`);
  }

  // ---- SteamCMD ----

  async steamCmdStatus(): Promise<ApiResponse<SteamCmdStatusData>> {
    return this.get("/api/v1/steamcmd/status");
  }

  async getSteamCmdSettings(): Promise<ApiResponse<SteamCmdSettingsData>> {
    return this.get("/api/v1/settings/steamcmd");
  }

  async saveSteamCmdSettings(body: {
    username?: string;
    password?: string;
    loginMode?: "cached" | "password";
    workshopRoot?: string;
    serverInstallPath?: string;
    proxyUrl?: string;
    hostOverrides?: Record<string, string>;
  }): Promise<ApiResponse<SteamCmdSettingsData>> {
    return this.put("/api/v1/settings/steamcmd", body);
  }

  async optimizeSteamNetwork(body?: {
    apply?: boolean;
  }): Promise<ApiResponse<SteamNetworkOptimizeResult>> {
    return this.post("/api/v1/steamcmd/network/optimize", body ?? {});
  }

  async stopSteamCmd(): Promise<ApiResponse<{ message?: string; cancelledTaskIds?: string[] }>> {
    return this.post("/api/v1/steamcmd/stop");
  }

  async loginSteamCmdWithCode(body: {
    username?: string;
    password?: string;
    guardCode: string;
    switchToCached?: boolean;
  }): Promise<ApiResponse<{ message?: string; loginMode?: "cached" | "password"; authState?: string }>> {
    return this.post("/api/v1/steamcmd/login-with-code", body);
  }
}

// convenience factory
export function createClient(baseUrl: string, token?: string): A3stClient {
  return new A3stClient({ baseUrl, token });
}
