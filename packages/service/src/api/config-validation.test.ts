import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createService } from "../app.js";

describe("配置写入入口的结构校验", () => {
  let tmpDir = "";
  let app: Awaited<ReturnType<typeof createService>>;
  let uuid = "";

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-config-validation-"));
    app = await createService({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/servers",
      payload: { configName: "校验", serverDir: path.join(tmpDir, "srv") },
    });
    uuid = created.json().data.uuid as string;
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("PUT 越界端口返回 400 INVALID_CONFIG 且不落库", async () => {
    const before = app.configStore.load(uuid);
    const res = await app.inject({
      method: "PUT",
      url: `/api/v1/servers/${uuid}/config`,
      payload: { formatVersion: 2, startup: { port: 70000 }, basic: { hostname: { a: 1 } } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("INVALID_CONFIG");
    expect(res.json().data.message).toContain("startup.port");
    expect(res.json().data.issues.map((i: { path: string }) => i.path)).toEqual([
      "startup.port",
      "basic.hostname",
    ]);
    expect(app.configStore.load(uuid)).toEqual(before);
  });

  it("PATCH 非法补丁返回 400，合法补丁（含数字字符串端口）通过", async () => {
    const bad = await app.inject({
      method: "PATCH",
      url: `/api/v1/servers/${uuid}/config`,
      payload: { mods: { enabledIds: [123, "abc"] } },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("INVALID_CONFIG");

    const ok = await app.inject({
      method: "PATCH",
      url: `/api/v1/servers/${uuid}/config`,
      payload: { startup: { port: "2302" }, basic: { maxPlayers: 32 } },
    });
    expect(ok.statusCode).toBe(200);
  });

  it("请求体不是对象时返回 400 而不是 500", async () => {
    const res = await app.inject({
      method: "PUT",
      url: `/api/v1/servers/${uuid}/config`,
      headers: { "content-type": "application/json" },
      payload: "[1,2,3]",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("INVALID_CONFIG");
  });
});
