import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createService } from "../app.js";
import { DEFAULT_SCHEDULER_CONFIG } from "./cron.js";
import { syncCronJobsForServer } from "./cron-sync.js";
import { resolveCronAction } from "./server-lifecycle.js";

describe("Default restart cron & scheduler auto-sync", () => {
  let tmpDir = "";
  let app: Awaited<ReturnType<typeof createService>> | null = null;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("persists default scheduler config and registers restart/monitoring cron on server creation", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-cron-default-"));
    app = await createService({ port: 0, host: "127.0.0.1", dataDir: tmpDir });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/servers",
      payload: { configName: "DefaultCronServer" },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json().data as { uuid: string };

    const cfgRes = await app.inject({
      method: "GET",
      url: `/api/v1/servers/${created.uuid}/config`,
    });
    expect(cfgRes.statusCode).toBe(200);
    const sched = cfgRes.json().data.scheduler as Record<string, unknown>;
    expect(sched.restartCron).toBe(DEFAULT_SCHEDULER_CONFIG.restartCron);
    expect(sched.monitoringCron).toBe(DEFAULT_SCHEDULER_CONFIG.monitoringCron);

    const scheduleRes = await app.inject({
      method: "GET",
      url: `/api/v1/schedule?serverUuid=${created.uuid}`,
    });
    expect(scheduleRes.statusCode).toBe(200);
    const scheduleBody = scheduleRes.json().data as {
      jobs: Array<{ name: string; schedule: string; nextRun: string | null }>;
      serverTimeZone: string;
      serverTime: string;
    };
    expect(scheduleBody.serverTimeZone.length).toBeGreaterThan(0);
    expect(scheduleBody.serverTime.length).toBeGreaterThan(0);

    const restartJob = scheduleBody.jobs.find((j) => j.name === `${created.uuid}-restart`);
    const monJob = scheduleBody.jobs.find((j) => j.name === `${created.uuid}-monitoring`);
    expect(restartJob).toBeDefined();
    expect(restartJob?.schedule).toBe("0 4 * * *");
    expect(restartJob?.nextRun).toBeTruthy();
    expect(monJob).toBeDefined();
    expect(monJob?.schedule).toBe("*/5 * * * *");
  });

  it("auto-syncs scheduler immediately on PATCH/PUT config and server clone", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-cron-sync-"));
    app = await createService({ port: 0, host: "127.0.0.1", dataDir: tmpDir });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/servers",
      payload: { configName: "SyncServer" },
    });
    const uuid = createRes.json().data.uuid as string;

    // PATCH 修改 restartCron
    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/servers/${uuid}/config`,
      payload: { scheduler: { restartCron: "30 5 * * *", monitoringCron: "" } },
    });
    expect(patchRes.statusCode).toBe(200);

    let jobs = app.scheduler.list().filter((j) => j.name.startsWith(`${uuid}-`));
    expect(jobs.map((j) => [j.name, j.schedule])).toEqual([[`${uuid}-restart`, "30 5 * * *"]]);

    // PUT 整体保存（清空 restartCron、设置 monitoringCron）
    const currentCfg = app.configStore.load(uuid)!;
    const putRes = await app.inject({
      method: "PUT",
      url: `/api/v1/servers/${uuid}/config`,
      payload: {
        ...currentCfg,
        scheduler: { restartCron: "", monitoringCron: "*/10 * * * *" },
      },
    });
    expect(putRes.statusCode).toBe(200);
    jobs = app.scheduler.list().filter((j) => j.name.startsWith(`${uuid}-`));
    expect(jobs.map((j) => [j.name, j.schedule])).toEqual([[`${uuid}-monitoring`, "*/10 * * * *"]]);

    // Clone 后新服自动继承并注册调度任务
    const cloneRes = await app.inject({
      method: "POST",
      url: `/api/v1/servers/${uuid}/clone`,
      payload: { configName: "ClonedServer" },
    });
    expect(cloneRes.statusCode).toBe(201);
    const clonedUuid = cloneRes.json().data.uuid as string;
    const clonedJobs = app.scheduler.list().filter((j) => j.name.startsWith(`${clonedUuid}-`));
    expect(clonedJobs.map((j) => [j.name, j.schedule])).toEqual([
      [`${clonedUuid}-monitoring`, "*/10 * * * *"],
    ]);
  });

  it("exposes nextRun snapshot after syncCronJobsForServer", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-cron-run-"));
    app = await createService({ port: 0, host: "127.0.0.1", dataDir: tmpDir });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/servers",
      payload: { configName: "StoppedServer" },
    });
    const uuid = createRes.json().data.uuid as string;

    syncCronJobsForServer(app, uuid);
    const internalJob = app.scheduler.list().find((j) => j.name === `${uuid}-restart`);
    expect(internalJob).toBeDefined();
    expect(internalJob?.nextRun).toBeTruthy();
  });

  it("resolveCronAction resolves restart and 重新启动 to restart rather than start", () => {
    expect(resolveCronAction("restart")).toBe("restart");
    expect(resolveCronAction("重启")).toBe("restart");
    expect(resolveCronAction("重新启动")).toBe("restart");
    expect(resolveCronAction("start")).toBe("start");
    expect(resolveCronAction("启动")).toBe("start");
    expect(resolveCronAction("stop")).toBe("stop");
  });
});
