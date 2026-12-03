import type { FastifyInstance } from "fastify";
import type { ServerConfigPackage } from "../types/config.js";
import { collectRconPlayers } from "../rcon/helpers.js";
import { executeCronAction } from "./server-lifecycle.js";

export function clearCronJobsForServer(app: FastifyInstance, uuid: string): void {
  const prefix = `${uuid}-`;
  for (const job of app.scheduler.list()) {
    if (job.name.startsWith(prefix)) {
      app.scheduler.remove(job.name);
    }
  }
}

export function syncCronJobsForServer(
  app: FastifyInstance,
  uuid: string,
  config?: ServerConfigPackage | null
): { success: boolean; message: string; count: number } {
  const cfg = config ?? app.configStore.load(uuid);
  if (!cfg) {
    return { success: false, message: "未找到配置", count: 0 };
  }

  clearCronJobsForServer(app, uuid);
  let count = 0;
  const skipped: string[] = [];
  const schedulerCfg = cfg.scheduler ?? {};

  const restartCron = schedulerCfg.restartCron?.trim() ?? "";
  if (restartCron) {
    const ok = app.scheduler.add({
      name: `${uuid}-restart`,
      schedule: restartCron,
      handler: async () => {
        const latest = app.configStore.load(uuid);
        if (!latest) {
          return { success: false, message: "未找到服务器配置" };
        }
        const state = await app.processManager.getState(uuid, latest);
        if (!state.isRunning) {
          const message = "服务器当前未运行，跳过定时重启";
          app.log.info({ uuid, schedule: restartCron }, message);
          return { success: true, message };
        }
        const result = await executeCronAction(app, uuid, "restart");
        if (!result.success) {
          app.log.warn({ uuid, schedule: restartCron, message: result.message }, "scheduled restart failed");
        } else {
          app.log.info({ uuid, schedule: restartCron, message: result.message }, "scheduled restart ok");
        }
        return result;
      },
      onError: (error) => {
        app.log.error({ uuid, schedule: restartCron, err: error }, "scheduled restart threw an error");
      },
    });
    if (ok) {
      count += 1;
    } else {
      skipped.push(`restart("${restartCron}")`);
    }
  }

  const monitoringCron = schedulerCfg.monitoringCron?.trim() ?? "";
  if (monitoringCron) {
    const ok = app.scheduler.add({
      name: `${uuid}-monitoring`,
      schedule: monitoringCron,
      handler: async () => {
        const latest = app.configStore.load(uuid);
        if (!latest) {
          return { success: true, message: "配置不存在，跳过采集" };
        }
        const state = await app.processManager.getState(uuid, latest);
        if (!state.isRunning) {
          return { success: true, message: "服务器未运行，跳过采集" };
        }
        // Single RCon round-trip per tick, on the shared per-server session.
        const snapshot = await collectRconPlayers(uuid, latest);
        if (snapshot.ok) {
          const nowIso = new Date().toISOString();
          const playerRecords = snapshot.players
            .filter((player) => Boolean(player.guid))
            .map((player) => ({
              playerGuid: player.guid,
              playerName: player.name ?? player.guid,
              serverUuid: uuid,
              lastSeen: nowIso,
            }));
          app.monitorDb.recordCollectionTick(uuid, snapshot.players.length, playerRecords);
          return { success: true, message: `已采集在线人数: ${snapshot.players.length}` };
        }
        return { success: false, message: "RCon 采集未返回有效玩家列表" };
      },
      onError: (error) => {
        app.log.warn({ uuid, schedule: monitoringCron, err: error }, "scheduled monitoring threw an error");
      },
    });
    if (ok) {
      count += 1;
    } else {
      skipped.push(`monitoring("${monitoringCron}")`);
    }
  }

  const cronJobs = schedulerCfg.cronJobs ?? {};
  for (const [taskId, job] of Object.entries(cronJobs)) {
    if (!job || !job.cron?.trim()) {
      continue;
    }
    const enabled = job.enabled ?? job.status === 1;
    if (!enabled) {
      continue;
    }
    const actionText = String(job.actionText ?? job.action ?? "restart");
    const quietHoursStart = job.quietHoursStart;
    const quietHoursEnd = job.quietHoursEnd;
    const ok = app.scheduler.add({
      name: `${uuid}-cron-${taskId}`,
      schedule: job.cron.trim(),
      handler: async () => {
        const result = await executeCronAction(app, uuid, actionText, {
          quietHoursStart,
          quietHoursEnd,
        });
        if (!result.success) {
          app.log.warn({ uuid, taskId, message: result.message }, "cron job failed");
        } else {
          app.log.info({ uuid, taskId, message: result.message }, "cron job ok");
        }
        return result;
      },
      onError: (error) => {
        app.log.error({ uuid, taskId, err: error }, "cron job threw an error");
      },
    });
    if (ok) {
      count += 1;
    } else {
      skipped.push(`task ${taskId}("${job.cron}")`);
    }
  }

  if (skipped.length > 0) {
    return {
      success: true,
      message: `定时任务已同步 (${count} 个)，已跳过 ${skipped.length} 个非法表达式: ${skipped.join(", ")}`,
      count,
    };
  }
  return { success: true, message: `定时任务已同步 (${count} 个)`, count };
}

export function syncAllCronJobs(app: FastifyInstance): number {
  let total = 0;
  for (const server of app.configStore.listServers()) {
    const result = syncCronJobsForServer(app, server.uuid);
    if (result.success) {
      total += result.count;
    }
  }
  return total;
}
