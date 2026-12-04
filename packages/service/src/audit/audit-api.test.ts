import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createService } from "../app.js";

const TOKEN = "k3J9xQ2vL8mR5tY1uW7zB4nC6dF0gH2s";
const READ_TOKEN = "r7P2wQ9xL4mT8vY3uN6zB1cD5fG0hJ2k";
const admin = { authorization: `Bearer ${TOKEN}` };
const REMOTE = "203.0.113.5";

describe("审计与安全告警", () => {
  let dir = "";
  let app: Awaited<ReturnType<typeof createService>>;

  async function start(options: { allowQueryToken?: boolean } = {}) {
    app = await createService({
      port: 0,
      host: "127.0.0.1",
      dataDir: dir,
      apiToken: TOKEN,
      opsReadToken: READ_TOKEN,
      ...options,
    });
    app.operations.saveWebhookSettings({
      enabled: true,
      channels: [{ name: "alerts", kind: "generic", chatId: "" }],
    });
  }

  const securityNotices = () =>
    app.operations.webhookDeliveries().filter((item) => item.notificationKind === "security");

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-audit-api-"));
  });

  afterEach(async () => {
    await app?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("?token= 默认被拒绝并给出明确提示，Bearer 不受影响", async () => {
    await start();
    const query = await app.inject({ url: `/api/v1/servers?token=${TOKEN}` });
    expect(query.statusCode).toBe(401);
    expect(query.json().code).toBe("QUERY_TOKEN_DISABLED");
    expect((await app.inject({ url: "/api/v1/servers", headers: admin })).statusCode).toBe(200);
  });

  it("设置 allowQueryToken 后恢复兼容，并在自检中告警", async () => {
    await start({ allowQueryToken: true });
    expect((await app.inject({ url: `/api/v1/servers?token=${TOKEN}` })).statusCode).toBe(200);
    const posture = await app.inject({ url: "/api/v1/security/posture", headers: admin });
    expect(posture.json().data.findings.map((item: { code: string }) => item.code)).toContain("QUERY_TOKEN_ENABLED");
  });

  it("记录写请求的路由模板与认证方式，不记录 GET、请求体和凭据", async () => {
    await start();
    await app.inject({ url: "/api/v1/servers", headers: admin });
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/servers",
      headers: admin,
      payload: { configName: "secret-name-marker", serverDir: path.join(dir, "srv") },
    });
    const uuid = created.json().data.uuid as string;
    await app.inject({ method: "PUT", url: `/api/v1/servers/${uuid}/config`, headers: admin, payload: { formatVersion: 2, startup: { port: 70000 } } });

    const res = await app.inject({ url: "/api/v1/audit", headers: admin });
    expect(res.statusCode).toBe(200);
    const items = res.json().data.items as { action: string; route: string; status: number; auth: string }[];
    const actions = items.map((item) => item.action);
    expect(actions).toContain("POST /api/v1/servers");
    expect(actions).toContain("PUT /api/v1/servers/:uuid/config");
    expect(actions).not.toContain("GET /api/v1/servers");
    expect(items.find((item) => item.action === "PUT /api/v1/servers/:uuid/config")).toMatchObject({ status: 400, auth: "bearer" });

    const raw = fs.readFileSync(path.join(dir, "audit", "audit.jsonl"), "utf8");
    expect(raw).not.toContain(TOKEN);
    expect(raw).not.toContain("secret-name-marker");
    expect(raw).not.toContain(uuid);
  });

  it("认证失败被记录（按 IP 节流），且不泄露提交的凭据", async () => {
    await start();
    for (let i = 0; i < 3; i++) {
      await app.inject({ url: "/api/v1/servers", headers: { authorization: "Bearer wrong-token-value" }, remoteAddress: REMOTE });
    }
    const items = (await app.inject({ url: "/api/v1/audit", headers: admin })).json().data.items as { action: string; ip: string }[];
    const denied = items.filter((item) => item.action === "denied GET /api/v1/servers" && item.ip === REMOTE);
    expect(denied).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, "audit", "audit.jsonl"), "utf8")).not.toContain("wrong-token-value");
  });

  it("非本机 IP 首次成功认证只告警一次；本机访问不告警", async () => {
    await start();
    await app.inject({ url: "/api/v1/servers", headers: admin });
    expect(securityNotices()).toHaveLength(0);

    await app.inject({ url: "/api/v1/servers", headers: admin, remoteAddress: REMOTE });
    await app.inject({ url: "/api/v1/servers", headers: admin, remoteAddress: REMOTE });
    const notices = securityNotices();
    expect(notices).toHaveLength(1);
    expect(notices[0].subject).toContain("新来源 IP");
    expect(notices[0].text).toContain(REMOTE);
    expect(notices[0].text).not.toContain(TOKEN);

    const entries = (await app.inject({ url: "/api/v1/audit", headers: admin })).json().data.items as { action: string }[];
    expect(entries.filter((item) => item.action === "auth.new_ip")).toHaveLength(1);
  });

  it("重启后已知 IP 不再告警", async () => {
    await start();
    await app.inject({ url: "/api/v1/servers", headers: admin, remoteAddress: REMOTE });
    expect(securityNotices()).toHaveLength(1);
    await app.close();
    await start();
    await app.inject({ url: "/api/v1/servers", headers: admin, remoteAddress: REMOTE });
    expect(securityNotices()).toHaveLength(1);
  });

  it("认证失败超限触发 429 时告警，每个 IP 一小时内只发一次", async () => {
    await start();
    let last = 0;
    for (let i = 0; i < 25; i++) {
      last = (await app.inject({ url: "/api/v1/servers", headers: { authorization: "Bearer nope" }, remoteAddress: "198.51.100.7" })).statusCode;
    }
    expect(last).toBe(429);
    const notices = securityNotices().filter((item) => item.subject.includes("限流"));
    expect(notices).toHaveLength(1);
    expect(notices[0].text).toContain("198.51.100.7");
  });

  it("修改 server.executable 写审计并告警，其他字段不触发", async () => {
    await start();
    const created = await app.inject({
      method: "POST", url: "/api/v1/servers", headers: admin,
      payload: { configName: "exe", serverDir: path.join(dir, "srv") },
    });
    const uuid = created.json().data.uuid as string;

    await app.inject({ method: "PATCH", url: `/api/v1/servers/${uuid}/config`, headers: admin, payload: { basic: { maxPlayers: 20 } } });
    expect(securityNotices()).toHaveLength(0);

    const patch = await app.inject({ method: "PATCH", url: `/api/v1/servers/${uuid}/config`, headers: admin, payload: { server: { executable: "arma3server_alt.exe" } } });
    expect(patch.statusCode).toBe(200);
    const notices = securityNotices();
    expect(notices).toHaveLength(1);
    expect(notices[0].subject).toContain("可执行文件");
    expect(notices[0].text).toContain("arma3server_alt.exe");

    const entries = (await app.inject({ url: "/api/v1/audit", headers: admin })).json().data.items as { action: string; detail?: string }[];
    expect(entries.find((item) => item.action === "config.executable_changed")?.detail).toContain("arma3server_alt.exe");

    // 值未变化时不重复告警（含 PUT 整包保存）。
    const same = app.configStore.load(uuid)!;
    await app.inject({ method: "PUT", url: `/api/v1/servers/${uuid}/config`, headers: admin, payload: same });
    expect(securityNotices()).toHaveLength(1);
  });

  it("可执行文件策略：PATCH / PUT 拒绝危险值，不写入也不告警", async () => {
    await start();
    const created = await app.inject({
      method: "POST", url: "/api/v1/servers", headers: admin,
      payload: { configName: "exe2", serverDir: path.join(dir, "srv2") },
    });
    const uuid = created.json().data.uuid as string;
    const url = `/api/v1/servers/${uuid}/config`;
    for (const executable of ["cmd.exe", "run.bat", "..\\evil\\arma3server_x.exe", path.join(dir, "elsewhere", "arma3server.exe")]) {
      const patch = await app.inject({ method: "PATCH", url, headers: admin, payload: { server: { executable } } });
      expect(patch.statusCode).toBe(400);
      expect(patch.body).toContain("INVALID_EXECUTABLE");
    }
    const loaded = app.configStore.load(uuid)!;
    const put = await app.inject({ method: "PUT", url, headers: admin, payload: { ...loaded, server: { ...loaded.server, executable: "cmd.exe" } } });
    expect(put.statusCode).toBe(400);
    expect(app.configStore.load(uuid)!.server?.executable ?? "").not.toBe("cmd.exe");
    expect(securityNotices()).toHaveLength(0);
  });

  it("两个通知渠道都关闭时不入队", async () => {
    await start();
    app.operations.saveWebhookSettings({ enabled: false, channels: [] });
    await app.inject({ url: "/api/v1/servers", headers: admin, remoteAddress: "203.0.113.77" });
    expect(securityNotices()).toHaveLength(0);
    expect(app.operations.deliveries()).toEqual([]);
  });

  it("审计与自检接口：参数校验，只读 Token 无权访问", async () => {
    await start();
    expect((await app.inject({ url: "/api/v1/audit?limit=abc", headers: admin })).statusCode).toBe(400);
    expect((await app.inject({ url: "/api/v1/audit?limit=5", headers: admin })).statusCode).toBe(200);
    for (const url of ["/api/v1/audit", "/api/v1/security/posture"]) {
      expect((await app.inject({ url, headers: { authorization: `Bearer ${READ_TOKEN}` } })).statusCode).toBe(403);
      expect((await app.inject({ url })).statusCode).toBe(401);
    }
  });
});
