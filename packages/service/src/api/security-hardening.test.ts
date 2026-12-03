import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createService } from "../app.js";
import { buildPlayersCsv, buildStatsCsv } from "../monitoring/export.js";
import { serverCfgPath, writeAll } from "../config/game-config-writer.js";
import type { ServerConfigPackage } from "../types/config.js";

describe("Security & cryptography hardening regressions", () => {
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

  it("sets hardened security headers and returns JSON Content-Type for monitoring export routes", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-sec-headers-"));
    app = await createService({ port: 0, host: "127.0.0.1", dataDir: tmpDir });

    const healthRes = await app.inject({ method: "GET", url: "/api/v1/health" });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(healthRes.headers["x-frame-options"]).toBe("DENY");
    expect(healthRes.headers["referrer-policy"]).toBe("no-referrer");
    expect(healthRes.headers["cache-control"]).toBe("no-store");

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/servers",
      payload: { configName: "ExportTest" },
    });
    const uuid = createRes.json().data.uuid as string;

    const htmlExportRes = await app.inject({
      method: "GET",
      url: `/api/v1/servers/${uuid}/monitoring/export/html`,
    });
    expect(htmlExportRes.statusCode).toBe(200);
    expect(String(htmlExportRes.headers["content-type"])).toContain("application/json");

    const csvExportRes = await app.inject({
      method: "GET",
      url: `/api/v1/servers/${uuid}/monitoring/export/csv`,
    });
    expect(csvExportRes.statusCode).toBe(200);
    expect(String(csvExportRes.headers["content-type"])).toContain("application/json");
  });

  it("neutralizes CSV formula injection and multiline values", () => {
    const playersCsv = buildPlayersCsv([
      {
        playerGuid: "=cmd|' /C calc'!A0",
        playerName: "+SUM(A1:A2)\n=HYPERLINK(\"http://evil\")",
        serverUuid: "u1",
        lastSeen: "@evil",
      },
    ]);
    expect(playersCsv).toContain("'=cmd");
    expect(playersCsv).toContain("\"'+" + "SUM(A1:A2)\n=HYPERLINK(\"\"http://evil\"\")\"");
    expect(playersCsv).toContain("'@evil");

    const statsCsv = buildStatsCsv([
      {
        serverUuid: "u1",
        timestamp: "=2+2",
        playerCount: 3,
        serverFps: 50,
      },
    ]);
    expect(statsCsv).toContain("'=2+2");
  });

  it("sanitizes newlines and quotes in server.cfg and BEServer*.cfg to prevent config injection", () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-cfg-inject-"));
    const uuid = "cfg-sec-test-1";
    const pkg: ServerConfigPackage = {
      formatVersion: 2,
      basic: {
        uuid,
        configName: "SecTest",
        hostname: 'MyServer"\npasswordAdmin = "hacked";',
        password: "pass\r\ninjected",
      },
      tasks: {
        missions: [
          { template: 'co10_escape"};evil={', difficulty: 2 },
        ],
      },
      server: {
        serverDir: tmpDir,
      },
      battleye: {
        rconPassword: "secret\nMaxPing 0\nRConPort 9999",
        rconPort: 2306,
      },
    };

    const result = writeAll(uuid, pkg);
    expect(result.success).toBe(true);

    const serverCfg = fs.readFileSync(serverCfgPath(tmpDir, uuid), "utf8");
    expect(serverCfg).not.toContain('\npasswordAdmin = "hacked"');
    expect(serverCfg).toContain('hostname="MyServer""passwordAdmin = ""hacked"";";');
    expect(serverCfg).toContain('password="passinjected";');
    expect(serverCfg).toContain('template = "co10_escape""};evil={";');

    const bePath = result.paths.find((p) => p.toLowerCase().includes("beserver"));
    expect(bePath).toBeTruthy();
    const beCfg = fs.readFileSync(bePath!, "utf8");
    const rconPassLines = beCfg.split(/\r?\n/).filter((l) => l.startsWith("RConPassword "));
    expect(rconPassLines.length).toBe(1);
    expect(beCfg).not.toContain("\nMaxPing 0");
  });

  it("blocks malformed percent-encoding and null bytes in static file server", async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-static-sec-"));
    const webDir = path.join(tmpDir, "web");
    fs.mkdirSync(webDir, { recursive: true });
    fs.writeFileSync(path.join(webDir, "index.html"), "<html>ok</html>");
    app = await createService({
      port: 0,
      host: "127.0.0.1",
      dataDir: tmpDir,
      webDistDir: webDir,
    });

    const badEncoding = await app.inject({ method: "GET", url: "/%E0%A4%A" });
    expect(badEncoding.statusCode).toBe(400);

    const nullByte = await app.inject({ method: "GET", url: "/index.html%00.js" });
    expect(nullByte.statusCode).toBe(400);
  });
});
