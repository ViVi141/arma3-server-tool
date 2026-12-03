import { Cron } from "croner";

export type CronJobHandlerResult = void | { success?: boolean; message?: string };
export type CronJobHandler = () => CronJobHandlerResult | Promise<CronJobHandlerResult>;

export interface CronJobDef {
  name: string;
  schedule: string; // cron expression
  handler: CronJobHandler;
  onError?: (error: unknown) => void;
}

export interface CronJobSnapshot {
  name: string;
  schedule: string;
  nextRun: string | null;
  lastRunAt: string | null;
  lastSuccess: boolean | null;
  lastMessage: string | null;
}

/**
 * 新建服务器的内置默认调度配置。
 * 后端落盘并与前端展示保持单一真相源，避免“前端显示默认开启、后端未注册”的割裂。
 */
export const DEFAULT_SCHEDULER_CONFIG = {
  restartCron: "0 4 * * *",
  monitoringCron: "*/5 * * * *",
} as const;

/** Validate a cron expression without scheduling anything. */
export function isValidCron(schedule: string): boolean {
  if (!schedule || !schedule.trim()) {
    return false;
  }
  try {
    // Constructor throws synchronously on invalid patterns; stop() cancels the
    // freshly scheduled tick so the probe never fires.
    const probe = new Cron(schedule);
    probe.stop();
    return true;
  } catch {
    return false;
  }
}

interface JobRuntimeState {
  lastRunAt: string | null;
  lastSuccess: boolean | null;
  lastMessage: string | null;
}

export class Scheduler {
  private jobs: Map<string, Cron> = new Map();
  private schedules: Map<string, string> = new Map();
  private runtime: Map<string, JobRuntimeState> = new Map();

  /**
   * Register a job. Invalid expressions are skipped (returns false) instead of
   * throwing — a single bad cron in a config package must never crash the
   * whole service on startup.
   */
  add(def: CronJobDef): boolean {
    const trimmedSchedule = def.schedule.trim();
    if (!isValidCron(trimmedSchedule)) {
      this.remove(def.name);
      return false;
    }
    this.remove(def.name);
    const state: JobRuntimeState = {
      lastRunAt: null,
      lastSuccess: null,
      lastMessage: null,
    };
    try {
      const job = new Cron(trimmedSchedule, () => {
        // Handler failures must not kill the scheduler or leak unhandled rejections,
        // while preserving observable run status and logging hooks.
        state.lastRunAt = new Date().toISOString();
        Promise.resolve()
          .then(() => def.handler())
          .then((result) => {
            if (result && typeof result === "object") {
              state.lastSuccess = result.success ?? true;
              state.lastMessage = result.message ?? null;
            } else {
              state.lastSuccess = true;
              state.lastMessage = null;
            }
          })
          .catch((error: unknown) => {
            state.lastSuccess = false;
            state.lastMessage = error instanceof Error ? error.message : String(error);
            def.onError?.(error);
          });
      });
      this.jobs.set(def.name, job);
      this.schedules.set(def.name, trimmedSchedule);
      this.runtime.set(def.name, state);
      return true;
    } catch {
      this.remove(def.name);
      return false;
    }
  }

  remove(name: string): void {
    const job = this.jobs.get(name);
    if (job) {
      job.stop();
      this.jobs.delete(name);
      this.schedules.delete(name);
      this.runtime.delete(name);
    }
  }

  clear(): void {
    for (const [, job] of this.jobs) {
      job.stop();
    }
    this.jobs.clear();
    this.schedules.clear();
    this.runtime.clear();
  }

  list(): CronJobSnapshot[] {
    const items: CronJobSnapshot[] = [];
    for (const [name, schedule] of this.schedules.entries()) {
      const job = this.jobs.get(name);
      const state = this.runtime.get(name);
      const next = job?.nextRun() ?? null;
      items.push({
        name,
        schedule,
        nextRun: next ? next.toISOString() : null,
        lastRunAt: state?.lastRunAt ?? null,
        lastSuccess: state?.lastSuccess ?? null,
        lastMessage: state?.lastMessage ?? null,
      });
    }
    return items;
  }
}

// Example cron patterns
export const CRON_EVERY_5_MIN = "*/5 * * * *";
export const CRON_EVERY_HOUR = "0 * * * *";
export const CRON_DAILY_3AM = "0 3 * * *";
export const CRON_SERVER_RESTART = stringifyServerRestart(6, 18); // 06:00 & 18:00

/**
 * Generate a daily-restart cron expression for the given HOURS (fired at
 * minute 0 of each hour). Fields are "minute hour dom mon dow".
 * e.g. stringifyServerRestart(6, 18) => "0 6,18 * * *" (06:00 and 18:00 daily).
 */
export function stringifyServerRestart(...hours: number[]): string {
  const normalized = hours
    .map((h) => ((Math.trunc(h) % 24) + 24) % 24)
    .filter((h) => Number.isFinite(h));
  const unique = Array.from(new Set(normalized)).sort((a, b) => a - b);
  return `0 ${unique.join(",")} * * *`;
}
