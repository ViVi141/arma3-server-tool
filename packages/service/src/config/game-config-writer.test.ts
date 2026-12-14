import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import {
  writeAll,
  serverCfgExists,
  serverCfgPath,
  buildStartCommandLine,
  buildHeadlessClientCommandLine,
  splitCommandLine,
  getConfigRoot,
  getServerExecutablePath,
} from "./game-config-writer.js";
import { serverExecutableName } from "../platform/index.js";
import type { ServerConfigPackage } from "../types/config.js";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-writer-test-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("GameConfigWriter", () => {
  const sampleConfig = (): ServerConfigPackage => ({
    formatVersion: 2,
    server: {
      serverDir: tmpDir,
      executable: "arma3server_x64.exe",
    },
    basic: {
      hostname: "Test Server",
      maxPlayers: 32,
      passwordAdmin: "admin",
      port: 2402,
    },
    startup: {
      port: 2402,
      enableHT: true,
      limitFps: 60,
    },
    battleye: {
      rconPort: 2402,
      rconPassword: "secret",
    },
    tasks: {
      missions: [{ template: "Altis_Conflict", difficulty: 1 }],
    },
  });

  it("writes cfg files under a3st_serverconfig/{uuid}", () => {
    const result = writeAll("uuid-1", sampleConfig());
    expect(result.success).toBe(true);
    expect(serverCfgExists(tmpDir, "uuid-1")).toBe(true);

    const serverCfg = fs.readFileSync(serverCfgPath(tmpDir, "uuid-1"), "utf-8");
    expect(serverCfg).toContain('hostname="Test Server"');
    expect(serverCfg).toContain("maxPlayers=32;");
    expect(serverCfg).toContain("class Missions");
    const expectedConsoleLog = path.resolve(getConfigRoot(tmpDir, "uuid-1"), "server_console.log");
    expect(serverCfg).toContain(`logFile="${expectedConsoleLog}"`);

    const basicCfg = fs.readFileSync(path.join(getConfigRoot(tmpDir, "uuid-1"), "basic.cfg"), "utf-8");
    expect(basicCfg).toContain("MaxMsgSend=128;");

    const profile = fs.readFileSync(
      path.join(getConfigRoot(tmpDir, "uuid-1"), "Users", "uuid-1", "uuid-1.Arma3Profile"),
      "utf-8"
    );
    expect(profile).toContain("CustomDifficulty");

    const beDir = path.join(getConfigRoot(tmpDir, "uuid-1"), "BattlEye");
    const beCfg = fs.readFileSync(path.join(beDir, "BEServer_x64.cfg"), "utf-8");
    expect(beCfg).toContain("RConPassword secret");
    // rconPort was saved equal to the game port (2402); reserved ports are
    // remapped to game+3 (2405).
    expect(beCfg).toContain("RConPort 2405");
    // Linux is case-sensitive and loads lowercase beserver_x64.cfg.
    expect(fs.readFileSync(path.join(beDir, "beserver_x64.cfg"), "utf-8")).toBe(beCfg);
    expect(fs.readFileSync(path.join(beDir, "beserver.cfg"), "utf-8")).toBe(beCfg);
  });

  it("clears stale BattlEye active cfgs and copies Linux .so runtime", () => {
    const serverDir = path.join(tmpDir, "game");
    const srcBe = path.join(serverDir, "battleye");
    fs.mkdirSync(srcBe, { recursive: true });
    fs.writeFileSync(path.join(srcBe, "beserver_x64.so"), "so-bytes");

    const cfg = {
      ...sampleConfig(),
      server: { serverDir, executable: "arma3server_x64" },
      battleye: { rconPort: 2305, rconPassword: "secret" },
    };
    const beDir = path.join(getConfigRoot(serverDir, "uuid-be"), "BattlEye");
    fs.mkdirSync(beDir, { recursive: true });
    fs.writeFileSync(path.join(beDir, "beserver_x64_active_deadbeef.cfg"), "stale");

    const result = writeAll("uuid-be", cfg);
    expect(result.success).toBe(true);
    expect(fs.existsSync(path.join(beDir, "beserver_x64_active_deadbeef.cfg"))).toBe(false);
    expect(fs.readFileSync(path.join(beDir, "beserver_x64.so"), "utf-8")).toBe("so-bytes");
    expect(fs.readFileSync(path.join(beDir, "beserver_x64.cfg"), "utf-8")).toContain("RConPort 2305");
  });

  it("builds start command line with config paths and mod flags", () => {
    const serverDir = path.join(tmpDir, "server");
    const clientModDir = path.join(serverDir, "client");
    const serverModDir = path.join(serverDir, "servermod");
    fs.mkdirSync(path.join(clientModDir, "addons"), { recursive: true });
    fs.mkdirSync(path.join(serverModDir, "addons"), { recursive: true });

    const cfg: ServerConfigPackage = {
      ...sampleConfig(),
      server: { serverDir, executable: "arma3server_x64.exe" },
      startup: {
        port: 2402,
        enableHT: true,
        limitFps: 60,
        dlcWs: true,
        dlcContact: true,
      },
    };

    const mods = [{
      workshopId: 1,
      name: "Client",
      dirName: "client",
      path: clientModDir,
      enabled: true,
      isServerMod: false,
      isClientMod: true,
      isHcMod: false,
      isLocalMod: false,
      inputLocalMod: false,
      scanOrder: 0,
    }, {
      workshopId: 2,
      name: "Server",
      dirName: "servermod",
      path: serverModDir,
      enabled: true,
      isServerMod: true,
      isClientMod: false,
      isHcMod: false,
      isLocalMod: false,
      inputLocalMod: false,
      scanOrder: 1,
    }];

    const cmd = buildStartCommandLine("uuid-1", cfg, mods);
    expect(cmd).toContain("-port=2402");
    expect(cmd).toContain("a3st_serverconfig");
    // Without -bepath the game ignores the generated BEServer*.cfg.
    expect(cmd).toContain("-bepath=");
    expect(cmd).toContain("-mod=");
    expect(cmd).toContain("-serverMod=");
    expect(cmd).toContain("WS;");
    expect(cmd).toContain("contact;");
    expect(cmd).toContain("@client");
    expect(cmd).toContain("@servermod");
    expect(splitCommandLine(cmd).length).toBeGreaterThan(3);
  });

  it("writes motd array with Arma-compatible syntax", () => {
    const cfg: ServerConfigPackage = {
      ...sampleConfig(),
      basic: {
        ...sampleConfig().basic,
        motd: ["Welcome", "Have fun"],
      },
    };
    writeAll("uuid-1", cfg);
    const serverCfg = fs.readFileSync(serverCfgPath(tmpDir, "uuid-1"), "utf-8");
    expect(serverCfg).toContain("motd[]={");
    expect(serverCfg).toContain('"Welcome"');
    expect(serverCfg).not.toContain("motd[]{");
  });

  it("writes mission whitelist and params", () => {
    const cfg: ServerConfigPackage = {
      ...sampleConfig(),
      tasks: {
        missions: [
          { template: "Altis_Conflict", difficulty: 1, whiteList: true },
          { template: "Other_Mission", difficulty: 2, whiteList: false },
        ],
        autoSelectMission: true,
      },
      missionParams: {
        params: { TimeOfDay: "12" },
      },
    };
    writeAll("uuid-1", cfg);
    const serverCfg = fs.readFileSync(serverCfgPath(tmpDir, "uuid-1"), "utf-8");
    expect(serverCfg).toContain("missionWhitelist[]");
    expect(serverCfg).toContain("Altis_Conflict");
    expect(serverCfg).toContain("class Params");
    expect(serverCfg).toContain("TimeOfDay = 12;");
    expect(serverCfg).toContain("autoSelectMission=1;");
    // class Missions 只写当前激活任务（首项），备选不进引擎池
    expect(serverCfg).toContain("class Mission1");
    expect(serverCfg).not.toContain("class Mission2");
    expect(serverCfg).not.toContain('template = "Other_Mission"');
  });

  it("writes only the first mission into class Missions", () => {
    const cfg: ServerConfigPackage = {
      ...sampleConfig(),
      tasks: {
        missions: [
          { template: "Active.Altis", difficulty: 3 },
          { template: "Spare.Malden", difficulty: 1 },
          { template: "Spare.Tanoa", difficulty: 2 },
        ],
      },
    };
    writeAll("uuid-missions", cfg);
    const serverCfg = fs.readFileSync(serverCfgPath(tmpDir, "uuid-missions"), "utf-8");
    expect(serverCfg).toContain('template = "Active.Altis"');
    expect(serverCfg).not.toContain("Spare.Malden");
    expect(serverCfg).not.toContain("Spare.Tanoa");
    expect(serverCfg.match(/class Mission\d+/g)).toEqual(["class Mission1"]);
  });

  it("appends base64 startConfigArgs and rejects long command lines", () => {
    const encoded = Buffer.from("-customFlag=1", "utf-8").toString("base64");
    const cfg: ServerConfigPackage = {
      ...sampleConfig(),
      startup: {
        port: 2402,
        startConfigArgs: encoded,
      },
    };
    const cmd = buildStartCommandLine("uuid-1", cfg);
    expect(cmd).toContain("-customFlag=1");

    const longModPath = "X".repeat(9000);
    const longCmd = buildStartCommandLine("uuid-1", cfg, [{
      workshopId: 1,
      name: "Huge",
      dirName: "huge",
      path: longModPath,
      enabled: true,
      isServerMod: false,
      isClientMod: true,
      isHcMod: false,
      isLocalMod: false,
      inputLocalMod: false,
      scanOrder: 0,
    }]);
    expect(longCmd.length).toBeGreaterThan(8191);
  });

  it("builds headless client command line with hc mods", () => {
    const serverDir = path.join(tmpDir, "server");
    const hcModDir = path.join(serverDir, "hcmod");
    fs.mkdirSync(path.join(hcModDir, "addons"), { recursive: true });

    const cfg: ServerConfigPackage = {
      ...sampleConfig(),
      server: { serverDir, executable: "arma3server_x64.exe" },
      startup: { port: 2302 },
    };
    const mods = [{
      workshopId: 1,
      name: "HC",
      dirName: "hcmod",
      path: hcModDir,
      enabled: true,
      isServerMod: false,
      isClientMod: false,
      isHcMod: true,
      isLocalMod: false,
      inputLocalMod: false,
      scanOrder: 0,
    }];

    const cmd = buildHeadlessClientCommandLine("uuid-1", cfg, mods);
    expect(cmd).toContain("-client");
    expect(cmd).toContain("-connect=127.0.0.1:2302");
    expect(cmd).toContain("-prot=");
    expect(cmd).toContain("-noPause");
    expect(cmd).toContain("-noSound");
    expect(cmd).toContain("@hcmod");
  });

  it("getServerExecutablePath uses x64 flag for default executable names", () => {
    const x64Path = getServerExecutablePath({
      formatVersion: 2,
      server: { serverDir: "C:\\arma3", executable: "arma3server", x64: true },
    });
    expect(x64Path).toBe(path.join("C:\\arma3", serverExecutableName(true)));

    const x32Path = getServerExecutablePath({
      formatVersion: 2,
      server: { serverDir: "C:\\arma3", executable: "arma3server_x64.exe", x64: false },
    });
    expect(x32Path).toBe(path.join("C:\\arma3", serverExecutableName(false)));
  });

  it("writes thirdPersonView=0/1/2 into Arma3Profile based on basic.thirdPerson", () => {
    for (const [thirdPerson, expected] of [
      [undefined, "thirdPersonView=0;"],
      [0, "thirdPersonView=0;"],
      [1, "thirdPersonView=1;"],
      [2, "thirdPersonView=2;"],
    ] as const) {
      const uuid = `uuid-3pp-${String(thirdPerson ?? "default")}`;
      const base = sampleConfig();
      const cfg: ServerConfigPackage = {
        ...base,
        basic: {
          ...base.basic,
          ...(thirdPerson === undefined ? {} : { thirdPerson }),
        },
      };
      writeAll(uuid, cfg);
      const profile = fs.readFileSync(
        path.join(getConfigRoot(tmpDir, uuid), "Users", uuid, `${uuid}.Arma3Profile`),
        "utf-8"
      );
      expect(profile).toContain(expected);
    }
  });

  it("preserves spaces in multi-line motd and writes file-security arrays, MaxPing, AdvancedOptions, tacticalPing=3, and deduplicated -enableHT", () => {
    const cfg: ServerConfigPackage = {
      ...sampleConfig(),
      basic: {
        ...sampleConfig().basic,
        motd: "Welcome to Arma 3\nHave fun!",
        allowedLoadFile: "sqf, hpp",
        allowedPreprocess: "sqf",
        allowedHtmlLoad: "html",
        allowedHtmlUri: "https://example.com/",
        tacticalPing: 3,
      },
      startup: {
        ...sampleConfig().startup,
        logObjectNotFound: false,
        enableHT: true,
        parameters: "-world=empty -enableHT",
      },
      battleye: {
        rconPort: 2305,
        rconPassword: "secret",
        beMaxPing: 250,
      },
    };
    writeAll("uuid-fixes", cfg);

    const serverCfg = fs.readFileSync(serverCfgPath(tmpDir, "uuid-fixes"), "utf-8");
    expect(serverCfg).toContain('"Welcome to Arma 3"');
    expect(serverCfg).toContain('"Have fun!"');
    expect(serverCfg).toContain("allowedLoadFileExtensions[]={");
    expect(serverCfg).toContain("allowedPreprocessFileExtensions[]={");
    expect(serverCfg).toContain("allowedHTMLLoadExtensions[]={");
    expect(serverCfg).toContain("allowedHTMLLoadURIs[]={");
    expect(serverCfg).toContain("class AdvancedOptions {");
    expect(serverCfg).toContain("LogObjectNotFound=0;");

    const beCfg = fs.readFileSync(
      path.join(getConfigRoot(tmpDir, "uuid-fixes"), "BattlEye", "BEServer_x64.cfg"),
      "utf-8"
    );
    expect(beCfg).toContain("MaxPing 250");

    const profile = fs.readFileSync(
      path.join(getConfigRoot(tmpDir, "uuid-fixes"), "Users", "uuid-fixes", "uuid-fixes.Arma3Profile"),
      "utf-8"
    );
    expect(profile).toContain("tacticalPing=3;");

    const cmd = buildStartCommandLine("uuid-fixes", cfg);
    expect(cmd.match(/-enableHT/gi)?.length).toBe(1);
  });
});
