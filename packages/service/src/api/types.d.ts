import type { FastifyInstance } from "fastify";
import type { ConfigStore } from "../config/store.js";
import type { ConfigSnapshotStore } from "../config/snapshot.js";
import type { ProcessManager } from "../process/manager.js";
import type { SteamCmdManager } from "../steamcmd/manager.js";
import type { ModScanner } from "../mods/scanner.js";
import type { MonitoringDb } from "../monitoring/db.js";
import type { Scheduler } from "../scheduling/cron.js";
import type { AsyncTaskManager } from "../task/manager.js";
import type { RptLogReader } from "../logs/reader.js";
import type { UiSettingsStore } from "../settings/ui-settings.js";
import type { ModScanPathStore } from "../mods/scan-path-store.js";
import type { SteamCmdSettingsStore } from "../settings/steamcmd-settings.js";
import type { ServiceOptions } from "../app.js";
import type { ServerHealthService } from "../health/service.js";
import type { OperationsStore } from "../operations/store.js";
import type { MaintenancePlanner } from "../maintenance/planner.js";
import type { MaintenanceExecutor } from "../maintenance/executor.js";
import type { SessionStore } from "../util/session-store.js";
import type { AuthFailureLimiter } from "../util/auth-rate-limit.js";

declare module "fastify" {
  interface FastifyInstance {
    configStore: ConfigStore;
    snapshotStore: ConfigSnapshotStore;
    processManager: ProcessManager;
    steamCmd: SteamCmdManager;
    modScanner: ModScanner;
    monitorDb: MonitoringDb;
    scheduler: Scheduler;
    rptLogReader: RptLogReader;
    serverHealth: ServerHealthService;
    operations: OperationsStore;
    maintenancePlanner: MaintenancePlanner;
    maintenanceExecutor: MaintenanceExecutor;
    uiSettingsStore: UiSettingsStore;
    modScanPathStore: ModScanPathStore;
    steamCmdSettingsStore: SteamCmdSettingsStore;
    asyncTaskManager: AsyncTaskManager;
    sessionStore: SessionStore;
    authFailureLimiter: AuthFailureLimiter;
    dataDir: string;
    serviceOptions: ServiceOptions;
  }
  interface FastifyRequest {
    authenticated: boolean;
    authMethod?: "open" | "cookie" | "bearer" | "api_key" | "query_token" | "sse_ticket" | "read_only";
  }
}
