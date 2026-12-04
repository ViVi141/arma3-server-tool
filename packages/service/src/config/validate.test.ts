import { describe, expect, it } from "vitest";
import { summarizeConfigIssues, validateConfigPackage } from "./validate.js";

function paths(input: unknown): string[] {
  return validateConfigPackage(input).map((issue) => issue.path);
}

describe("validateConfigPackage", () => {
  it("接受典型的完整配置与空补丁", () => {
    expect(
      validateConfigPackage({
        formatVersion: 2,
        server: { configName: "主服", serverDir: "D:\\arma3", executable: "arma3server_x64.exe", x64: true, modPaths: ["D:\\mods"] },
        startup: { port: 2302, restartOnCrash: true, restartDelay: 30, cpuCount: 4, startConfigArgs: "LW5vTG9ncw==" },
        mods: { enabledIds: [450814997, 843577117], serverModIds: [], autoCopyBikey: true },
        basic: { hostname: "My Server", maxPlayers: 64, port: 2302, password: "" },
        battleye: { rconHost: "127.0.0.1", rconPort: 2303, rconPassword: "secret" },
        tasks: { missions: [{ template: "co40_x.Altis", difficulty: 3 }] },
        scheduler: { restartCron: "0 5 * * *" },
      })
    ).toEqual([]);
    expect(validateConfigPackage({})).toEqual([]);
  });

  it("拒绝非对象根与非对象分区", () => {
    for (const bad of [null, [], "x", 1]) {
      expect(validateConfigPackage(bad)).toHaveLength(1);
    }
    expect(paths({ startup: [] })).toEqual(["startup"]);
    expect(paths({ basic: "x" })).toEqual(["basic"]);
  });

  it("端口越界、非整数和非数字都会被指出", () => {
    expect(paths({ startup: { port: 70000 } })).toEqual(["startup.port"]);
    expect(paths({ startup: { port: -1 } })).toEqual(["startup.port"]);
    expect(paths({ basic: { port: 2302.5 } })).toEqual(["basic.port"]);
    expect(paths({ battleye: { rconPort: "abc" } })).toEqual(["battleye.rconPort"]);
    expect(paths({ battleye: { rconPort: {} } })).toEqual(["battleye.rconPort"]);
  });

  it("兼容数字字符串，旧版前端和导入配置常见", () => {
    expect(validateConfigPackage({ startup: { port: "2302" }, basic: { maxPlayers: " 64 " } })).toEqual([]);
    expect(validateConfigPackage({ mods: { enabledIds: ["450814997"] } })).toEqual([]);
  });

  it("字符串字段拒绝对象/数组冒充、超长与空字符", () => {
    expect(paths({ basic: { hostname: { a: 1 } } })).toEqual(["basic.hostname"]);
    expect(paths({ basic: { hostname: "x".repeat(513) } })).toEqual(["basic.hostname"]);
    expect(paths({ server: { serverDir: "D:\\arma\0evil" } })).toEqual(["server.serverDir"]);
    expect(paths({ server: { executable: ["a"] } })).toEqual(["server.executable"]);
  });

  it("布尔字段只接受布尔与 0/1", () => {
    expect(validateConfigPackage({ startup: { restartOnCrash: 1, autoInit: false } })).toEqual([]);
    expect(paths({ startup: { restartOnCrash: "yes" } })).toEqual(["startup.restartOnCrash"]);
  });

  it("模组 ID 列表要求正整数并限制数量", () => {
    expect(paths({ mods: { enabledIds: [1, 0, -5, 1.5, "x", null] } })).toEqual([
      "mods.enabledIds[1]",
      "mods.enabledIds[2]",
      "mods.enabledIds[3]",
      "mods.enabledIds[4]",
      "mods.enabledIds[5]",
    ]);
    expect(paths({ mods: { serverModIds: "123" } })).toEqual(["mods.serverModIds"]);
    expect(paths({ mods: { hcModIds: new Array(10_001).fill(1) } })).toEqual(["mods.hcModIds"]);
  });

  it("路径列表限制数量、长度与类型", () => {
    expect(paths({ server: { modPaths: "D:\\mods" } })).toEqual(["server.modPaths"]);
    expect(paths({ mods: { modPaths: [1] } })).toEqual(["mods.modPaths[0]"]);
    expect(paths({ mods: { enabledLocalPaths: new Array(257).fill("a") } })).toEqual(["mods.enabledLocalPaths"]);
  });

  it("任务列表要求对象、非空 template、合法难度", () => {
    expect(paths({ tasks: { missions: "x" } })).toEqual(["tasks.missions"]);
    expect(paths({ tasks: { missions: [1] } })).toEqual(["tasks.missions[0]"]);
    expect(paths({ tasks: { missions: [{ template: "  " }] } })).toEqual(["tasks.missions[0].template"]);
    expect(paths({ tasks: { missions: [{ template: "x".repeat(257) }] } })).toEqual(["tasks.missions[0].template"]);
    expect(paths({ tasks: { missions: [{ template: "a", difficulty: 9 }] } })).toEqual(["tasks.missions[0].difficulty"]);
    expect(paths({ tasks: { missions: new Array(1001).fill({ template: "a" }) } })).toEqual(["tasks.missions"]);
  });

  it("formatVersion 与 cron 字段类型检查；未知字段放行", () => {
    expect(paths({ formatVersion: "v2" })).toEqual(["formatVersion"]);
    expect(paths({ scheduler: { restartCron: 5 } })).toEqual(["scheduler.restartCron"]);
    expect(validateConfigPackage({ futureSection: { anything: [1, 2] }, basic: { custom: { a: 1 } } })).toEqual([]);
  });

  it("一次性收集多个问题，并生成不超过 5 项的摘要", () => {
    const issues = validateConfigPackage({
      startup: { port: 99999, cpuCount: -1, maxMem: "a", limitFps: 5000, viewDistance: -5, terrainGrid: 500 },
    });
    expect(issues.length).toBe(6);
    const summary = summarizeConfigIssues(issues);
    expect(summary).toContain("startup.port");
    expect(summary).toContain("另有 1 项");
    expect(summarizeConfigIssues([{ path: "", message: "配置必须是 JSON 对象" }])).toBe("配置必须是 JSON 对象");
  });
});
