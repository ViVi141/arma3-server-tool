import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createService } from "../app.js";
import { loadLocalBans } from "../bans/bans-service.js";
import { serverCfgExists } from "../config/game-config-writer.js";
import { executeCommand, executeCommandWithFollowUps } from "./routes/task-commands.js";

describe("task-commands 命令分发", () => {
  let tmpDir = "";
  let serverDir = "";
  let app: Awaited<ReturnType<typeof createService>>;
  let uuid = "";

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-task-commands-"));
    serverDir = path.join(tmpDir, "srv");
    fs.mkdirSync(serverDir, { recursive: true });
    app = await createService({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/servers",
      payload: { configName: "命令", serverDir },
    });
    uuid = created.json().data.uuid as string;
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("未知 action 返回失败而不是抛异常", async () => {
    const result = await executeCommand(app, uuid, { action: "no_such_action" });
    expect(result).toEqual({ success: false, message: "未知 action: no_such_action" });
  });

  it("help 列出支持的 action", async () => {
    const result = await executeCommand(app, uuid, { action: "help" });
    expect(result.success).toBe(true);
    expect(result.message).toContain("switch_mission");
    expect(result.message).toContain("maintenance_check");
  });

  it("status 返回进程状态 JSON", async () => {
    const result = await executeCommand(app, uuid, { action: "status" });
    expect(result.success).toBe(true);
    expect(JSON.parse(result.message).isRunning).toBe(false);
  });

  it("save 保存已有配置，不存在的实例则失败", async () => {
    expect((await executeCommand(app, uuid, { action: "save" })).success).toBe(true);
    const missing = await executeCommand(app, "missing-uuid", { action: "save" });
    expect(missing).toEqual({ success: false, message: "未找到配置" });
  });

  it.each(["start", "write_cfg", "apply", "sync_cron_jobs", "start_headless_client"])(
    "%s 在实例不存在时失败",
    async (action) => {
      const result = await executeCommand(app, "missing-uuid", { action });
      expect(result.success).toBe(false);
      expect(result.message).toContain("未找到");
    }
  );

  it("write_cfg 写出 server.cfg", async () => {
    const result = await executeCommand(app, uuid, { action: "write_cfg" });
    expect(result.success).toBe(true);
  });

  it("switch_mission 缺少参数或目录时失败", async () => {
    expect(await executeCommand(app, uuid, { action: "switch_mission" })).toEqual({
      success: false,
      message: "缺少 missionTemplate",
    });
    const missing = await executeCommand(app, "missing-uuid", {
      action: "switch_mission",
      missionTemplate: "x.Altis",
    });
    expect(missing).toEqual({ success: false, message: "未设置服务器目录" });
  });

  it("switch_mission 在 restartAfterMission=false 时只写配置不启动", async () => {
    const result = await executeCommand(app, uuid, {
      action: "switch_mission",
      missionTemplate: "co40_test.Altis",
      restartAfterMission: false,
    });
    expect(result.success).toBe(true);
    expect(result.message).toContain("co40_test.Altis");
    expect(result.message).toContain("需重启生效");
    expect(app.configStore.load(uuid)?.tasks?.missions?.[0]?.template).toBe("co40_test.Altis");
  });

  it("enable_mods 缺少 modIds 时失败", async () => {
    const result = await executeCommand(app, uuid, { action: "enable_mods" });
    expect(result).toEqual({ success: false, message: "缺少 modIds" });
  });

  it("本地封禁：缺少 GUID 失败，添加与解除（不区分大小写）成功", async () => {
    expect((await executeCommand(app, uuid, { action: "local_ban_add" })).message).toBe("缺少 playerGuid");

    const add = await executeCommand(app, uuid, {
      action: "local_ban_add",
      playerGuid: "ABCDEF0123456789ABCDEF0123456789",
      reason: "测试",
    });
    expect(add.success).toBe(true);
    expect(loadLocalBans(serverDir, uuid).map((b) => b.guid.toLowerCase())).toContain(
      "abcdef0123456789abcdef0123456789"
    );

    const remove = await executeCommand(app, uuid, {
      action: "local_ban_remove",
      playerGuid: "abcdef0123456789abcdef0123456789",
    });
    expect(remove.success).toBe(true);
    expect(loadLocalBans(serverDir, uuid)).toEqual([]);
  });

  it("stop_headless_client 在没有无头客户端时也返回成功", async () => {
    const result = await executeCommand(app, uuid, { action: "stop_headless_client" });
    expect(result.success).toBe(true);
  });

  it("read_logs 在没有日志文件时返回「无日志文件」", async () => {
    const result = await executeCommand(app, uuid, { action: "read_logs" });
    expect(result).toEqual({ success: true, message: "无日志文件" });
    const noDir = await executeCommand(app, "missing-uuid", { action: "read_rpt" });
    expect(noDir).toEqual({ success: false, message: "未设置服务器目录" });
  });

  it("维护命令：缺少实例、缺少确认、缺少批次均被拒绝", async () => {
    expect((await executeCommand(app, "missing-uuid", { action: "maintenance_check" })).success).toBe(false);
    expect((await executeCommand(app, "missing-uuid", { action: "maintenance_preview", keys: [] })).success).toBe(false);
    expect(await executeCommand(app, uuid, { action: "maintenance_resolve", batchId: "b" })).toEqual({
      success: false,
      message: "人工释放必须显式确认 confirm=manual_handled",
    });
    expect(
      (await executeCommand(app, uuid, { action: "maintenance_resolve", batchId: "nope", confirm: "manual_handled" }))
        .success
    ).toBe(false);
    expect((await executeCommand(app, uuid, { action: "maintenance_cancel", batchId: "nope" })).message).toBe(
      "未找到维护批次"
    );
    expect((await executeCommand(app, uuid, { action: "maintenance_retry", batchId: "nope" })).message).toBe(
      "仅可重试存在的维护批次"
    );
  });

  describe("executeCommandWithFollowUps", () => {
    it("维护操作不允许附带写配置或重启", async () => {
      const viaCmd = await executeCommandWithFollowUps(app, uuid, {
        action: "maintenance_check",
        writeCfgAfter: true,
      });
      expect(viaCmd.success).toBe(false);
      expect(viaCmd.message).toContain("维护操作不允许");

      const viaDefaults = await executeCommandWithFollowUps(
        app,
        uuid,
        { action: "maintenance_cancel", batchId: "x" },
        { restartAfter: true }
      );
      expect(viaDefaults.success).toBe(false);
      expect(viaDefaults.message).toContain("维护操作不允许");
    });

    it("主命令失败时不会继续执行后续写配置", async () => {
      const result = await executeCommandWithFollowUps(app, uuid, {
        action: "no_such_action",
        writeCfgAfter: true,
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("未知 action");
    });

    it("writeCfgAfter 在主命令成功后追加写配置", async () => {
      expect(serverCfgExists(serverDir, uuid)).toBe(false);
      const result = await executeCommandWithFollowUps(app, uuid, { action: "help", writeCfgAfter: true });
      // 追加 write_cfg 成功后返回主命令结果。
      expect(result.success).toBe(true);
      expect(result.message).toContain("Arma3 Server Tools");
      expect(serverCfgExists(serverDir, uuid)).toBe(true);
    });

    it("任务默认值 writeCfgAfter 生效，命令显式 false 可覆盖", async () => {
      const overridden = await executeCommandWithFollowUps(
        app,
        uuid,
        { action: "help", writeCfgAfter: false },
        { writeCfgAfter: true }
      );
      expect(overridden.success).toBe(true);
      expect(serverCfgExists(serverDir, uuid)).toBe(false);

      const viaDefault = await executeCommandWithFollowUps(app, uuid, { action: "help" }, { writeCfgAfter: true });
      expect(viaDefault.success).toBe(true);
      expect(serverCfgExists(serverDir, uuid)).toBe(true);
    });

    it("disable_mods 指定具体 modIds 且 scope=all 时仅禁用指定模组而非清空全部", async () => {
      const cfg = app.configStore.load(uuid)!;
      cfg.mods = {
        ...cfg.mods,
        enabledIds: [111, 222],
        clientModIds: [111, 222],
        serverModIds: [222],
      };
      app.configStore.save(uuid, cfg);

      const res = await executeCommandWithFollowUps(app, uuid, {
        action: "disable_mods",
        modIds: [111],
        scope: "all",
      });
      expect(res.success).toBe(true);
      const updated = app.configStore.load(uuid)!;
      expect(updated.mods?.enabledIds).toEqual([222]);
      expect(updated.mods?.clientModIds).toEqual([222]);
      expect(updated.mods?.serverModIds).toEqual([222]);
    });
  });
});
