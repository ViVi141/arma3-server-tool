import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createService } from "../app.js";

describe("设置路由", () => {
  let tmpDir = "";
  let app: Awaited<ReturnType<typeof createService>>;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-settings-routes-"));
    app = await createService({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("GET /settings/ui 返回默认设置", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/settings/ui" });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
    expect(typeof res.json().data.showAdvancedSettings).toBe("boolean");
  });

  it("PUT /settings/ui 只合并提供的字段并持久化", async () => {
    const before = (await app.inject({ method: "GET", url: "/api/v1/settings/ui" })).json().data;
    const put = await app.inject({
      method: "PUT",
      url: "/api/v1/settings/ui",
      payload: { showAdvancedSettings: !before.showAdvancedSettings },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().data.showAdvancedSettings).toBe(!before.showAdvancedSettings);
    expect(put.json().data.autoSnapshotMode).toBe(before.autoSnapshotMode);

    const after = (await app.inject({ method: "GET", url: "/api/v1/settings/ui" })).json().data;
    expect(after.showAdvancedSettings).toBe(!before.showAdvancedSettings);
  });

  it("GET /settings/mod-scan-paths 初始为空列表", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/settings/mod-scan-paths" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.paths).toEqual([]);
  });

  it.each([
    ["缺少 paths", {}],
    ["paths 不是数组", { paths: "C:\\mods" }],
  ])("PUT /settings/mod-scan-paths %s 返回 400 INVALID_PATHS", async (_name, payload) => {
    const res = await app.inject({ method: "PUT", url: "/api/v1/settings/mod-scan-paths", payload });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("INVALID_PATHS");
  });

  it("PUT /settings/mod-scan-paths 保存后可读回", async () => {
    const modulePath = path.join(tmpDir, "workshop", "content", "107410");
    fs.mkdirSync(modulePath, { recursive: true });
    const put = await app.inject({
      method: "PUT",
      url: "/api/v1/settings/mod-scan-paths",
      payload: { paths: [{ modulePath }] },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().data.message).toBe("模组扫描路径已保存");

    const got = await app.inject({ method: "GET", url: "/api/v1/settings/mod-scan-paths" });
    expect(got.json().data.paths.length).toBe(put.json().data.paths.length);
  });
});
