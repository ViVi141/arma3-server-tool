import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { createService } from "../app.js";
import type { OperationEventInput, WebhookDelivery, WebhookSettings } from "../types/operations.js";
import { OperationsStore } from "./store.js";
import {
  buildWebhookRequest,
  createWebhookSender,
  truncateUtf8,
  WebhookNotifier,
} from "./webhook.js";
import {
  DEFAULT_WEBHOOK_SETTINGS,
  InvalidWebhookSettings,
  validateWebhookSettings,
  webhookSecretEnvName,
} from "./webhook-settings.js";

const TELEGRAM_TOKEN = "123456789:ABCdefGHIjklMNOpqrsTUVwxyz_0123456789";

const settings: WebhookSettings = {
  enabled: true,
  channels: [
    { name: "ops-discord", kind: "discord", chatId: "" },
    { name: "tg", kind: "telegram", chatId: "-1001234567890" },
  ],
};

const event: OperationEventInput = {
  type: "download_failed",
  severity: "critical",
  reasonCode: "DOWNLOAD_FAILED",
  serverUuids: ["srv"],
  modIds: [123],
  batchId: "batch",
  message: "unit-secret 下载失败",
  suggestedAction: "查看事件",
  requiresAttention: true,
};

function delivery(overrides: Partial<WebhookDelivery> = {}): WebhookDelivery {
  return {
    id: "d1",
    channel: "ch",
    kind: "generic",
    chatId: "",
    eventId: "e1",
    sequence: 1,
    notificationKind: "attention",
    state: "pending",
    attempts: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    nextAttemptAt: "2026-01-01T00:00:00.000Z",
    sentAt: null,
    lastError: null,
    subject: "[A3ST] 需要人工介入",
    text: "正文",
    ...overrides,
  };
}

describe("validateWebhookSettings", () => {
  it("默认关闭且无通道", () => {
    expect(DEFAULT_WEBHOOK_SETTINGS).toEqual({ enabled: false, channels: [] });
  });

  it("接受合法设置并规范化空白", () => {
    const result = validateWebhookSettings({
      enabled: true,
      channels: [
        { name: " ops ", kind: "wecom" },
        { name: "tg", kind: "telegram", chatId: " @a3st_ops " },
      ],
    });
    expect(result.channels).toEqual([
      { name: "ops", kind: "wecom", chatId: "" },
      { name: "tg", kind: "telegram", chatId: "@a3st_ops" },
    ]);
  });

  it.each([
    ["非对象", null],
    ["数组", []],
    ["未知字段（想直接塞 URL）", { enabled: false, channels: [], url: "https://x" }],
    ["enabled 非布尔", { enabled: "yes", channels: [] }],
    ["channels 非数组", { enabled: false, channels: {} }],
    ["通道非对象", { enabled: false, channels: ["x"] }],
    ["通道含 url 字段", { enabled: false, channels: [{ name: "a", kind: "generic", url: "https://x" }] }],
    ["通道名含大写", { enabled: false, channels: [{ name: "Ops", kind: "generic" }] }],
    ["通道名为空", { enabled: false, channels: [{ name: "", kind: "generic" }] }],
    ["通道名过长", { enabled: false, channels: [{ name: "a".repeat(33), kind: "generic" }] }],
    ["未知类型", { enabled: false, channels: [{ name: "a", kind: "qq" }] }],
    ["- 与 _ 归一化后重名", { enabled: false, channels: [{ name: "a-b", kind: "generic" }, { name: "a_b", kind: "generic" }] }],
    ["保留名", { enabled: false, channels: [{ name: "allow-http", kind: "generic" }] }],
    ["Telegram 缺 chatId", { enabled: false, channels: [{ name: "t", kind: "telegram" }] }],
    ["Telegram chatId 非法", { enabled: false, channels: [{ name: "t", kind: "telegram", chatId: "abc" }] }],
    ["非 Telegram 设置了 chatId", { enabled: false, channels: [{ name: "d", kind: "discord", chatId: "1" }] }],
    ["启用但无通道", { enabled: true, channels: [] }],
  ])("拒绝：%s", (_name, value) => {
    expect(() => validateWebhookSettings(value)).toThrow(InvalidWebhookSettings);
  });

  it("通道数量有上限", () => {
    const channels = Array.from({ length: 11 }, (_, i) => ({ name: `c${i}`, kind: "generic" }));
    expect(() => validateWebhookSettings({ enabled: false, channels })).toThrow(InvalidWebhookSettings);
  });

  it("环境变量名由通道名派生", () => {
    expect(webhookSecretEnvName("ops-discord")).toBe("A3ST_WEBHOOK_OPS_DISCORD");
  });
});

describe("truncateUtf8", () => {
  it("短文本原样返回，长文本按字节截断且不破坏多字节字符", () => {
    expect(truncateUtf8("abc", 10)).toBe("abc");
    const result = truncateUtf8("汉".repeat(100), 20);
    expect(Buffer.byteLength(result, "utf8")).toBeLessThanOrEqual(20);
    expect(result.endsWith("…")).toBe(true);
    expect(result).not.toContain("\uFFFD");
  });
});

describe("buildWebhookRequest", () => {
  it("缺少环境变量时报 WEBHOOK_SECRET_MISSING", () => {
    expect(() => buildWebhookRequest(delivery(), {})).toThrow(expect.objectContaining({ code: "WEBHOOK_SECRET_MISSING" }));
  });

  it("generic 只发送结构化字段", () => {
    const request = buildWebhookRequest(delivery({ channel: "ch" }), { A3ST_WEBHOOK_CH: "https://hooks.example.test/a" });
    expect(request.url).toBe("https://hooks.example.test/a");
    expect(request.body).toMatchObject({ type: "a3st.notification", id: "d1", notificationKind: "attention", eventId: "e1" });
  });

  it("discord 禁用提及并截断到 2000 字符", () => {
    const request = buildWebhookRequest(
      delivery({ kind: "discord", text: "x".repeat(5000) }),
      { A3ST_WEBHOOK_CH: "https://discord.com/api/webhooks/1/abc" }
    );
    expect((request.body.content as string).length).toBeLessThanOrEqual(2000);
    expect(request.body.allowed_mentions).toEqual({ parse: [] });
  });

  it("telegram 用 Bot Token 拼接固定 API 地址，并校验 Token 格式", () => {
    const request = buildWebhookRequest(
      delivery({ kind: "telegram", chatId: "-100123" }),
      { A3ST_WEBHOOK_CH: TELEGRAM_TOKEN }
    );
    expect(request.url).toBe(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`);
    expect(request.body.chat_id).toBe("-100123");
    expect(() => buildWebhookRequest(delivery({ kind: "telegram", chatId: "1" }), { A3ST_WEBHOOK_CH: "http://evil/x?" }))
      .toThrow(expect.objectContaining({ code: "WEBHOOK_URL_INVALID" }));
  });

  it("wecom 使用 text 消息并按 UTF-8 字节截断", () => {
    const request = buildWebhookRequest(
      delivery({ kind: "wecom", text: "汉".repeat(2000) }),
      { A3ST_WEBHOOK_CH: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k" }
    );
    const content = (request.body.text as { content: string }).content;
    expect(request.body.msgtype).toBe("text");
    expect(Buffer.byteLength(content, "utf8")).toBeLessThanOrEqual(2048);
  });

  it.each([
    ["非法 URL", "not a url"],
    ["http（默认禁止）", "http://hooks.example.test/a"],
    ["file 协议", "file:///etc/passwd"],
    ["URL 内含凭据", "https://user:pass@hooks.example.test/a"],
  ])("拒绝 %s", (_name, url) => {
    expect(() => buildWebhookRequest(delivery(), { A3ST_WEBHOOK_CH: url }))
      .toThrow(expect.objectContaining({ code: "WEBHOOK_URL_INVALID" }));
  });

  it("A3ST_WEBHOOK_ALLOW_HTTP=1 时允许 http", () => {
    const request = buildWebhookRequest(delivery(), {
      A3ST_WEBHOOK_CH: "http://192.168.1.5:8080/hook",
      A3ST_WEBHOOK_ALLOW_HTTP: "1",
    });
    expect(request.url).toBe("http://192.168.1.5:8080/hook");
  });
});

describe("createWebhookSender", () => {
  const env = { A3ST_WEBHOOK_CH: "https://hooks.example.test/a" };
  const respond = (status: number, body = ""): typeof fetch =>
    vi.fn(async () => new Response(status === 204 ? null : body, { status })) as unknown as typeof fetch;

  it("2xx 视为成功，且不跟随重定向", async () => {
    const fetchImpl = respond(204);
    await createWebhookSender({ fetchImpl, env })(delivery());
    const init = vi.mocked(fetchImpl).mock.calls[0][1] as RequestInit;
    expect(init.redirect).toBe("manual");
    expect(init.method).toBe("POST");
  });

  it.each([[301], [400], [429], [500]])("HTTP %i 记为 WEBHOOK_HTTP", async (status) => {
    await expect(createWebhookSender({ fetchImpl: respond(status), env })(delivery()))
      .rejects.toMatchObject({ code: "WEBHOOK_HTTP" });
  });

  it("企业微信 HTTP 200 但 errcode 非 0 记为 WEBHOOK_REJECTED", async () => {
    const wecomEnv = { A3ST_WEBHOOK_CH: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k" };
    await expect(createWebhookSender({ fetchImpl: respond(200, '{"errcode":93000}'), env: wecomEnv })(delivery({ kind: "wecom" })))
      .rejects.toMatchObject({ code: "WEBHOOK_REJECTED" });
    await expect(createWebhookSender({ fetchImpl: respond(200, "not json"), env: wecomEnv })(delivery({ kind: "wecom" })))
      .rejects.toMatchObject({ code: "WEBHOOK_REJECTED" });
    await expect(createWebhookSender({ fetchImpl: respond(200, '{"errcode":0}'), env: wecomEnv })(delivery({ kind: "wecom" })))
      .resolves.toBeUndefined();
  });

  it("Telegram ok:false 记为 WEBHOOK_REJECTED，ok:true 成功", async () => {
    const tgEnv = { A3ST_WEBHOOK_CH: TELEGRAM_TOKEN };
    const tg = delivery({ kind: "telegram", chatId: "1" });
    await expect(createWebhookSender({ fetchImpl: respond(200, '{"ok":false}'), env: tgEnv })(tg))
      .rejects.toMatchObject({ code: "WEBHOOK_REJECTED" });
    await expect(createWebhookSender({ fetchImpl: respond(200, '{"ok":true}'), env: tgEnv })(tg))
      .resolves.toBeUndefined();
  });

  it.each([
    ["超时", Object.assign(new Error("t"), { name: "TimeoutError" }), "WEBHOOK_TIMEOUT"],
    ["拒绝连接", Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }), "WEBHOOK_CONNECT"],
    ["DNS 失败", Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }), "WEBHOOK_CONNECT"],
    ["证书错误", Object.assign(new TypeError("fetch failed"), { cause: { code: "CERT_HAS_EXPIRED" } }), "WEBHOOK_TLS"],
    ["连接超时", Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } }), "WEBHOOK_TIMEOUT"],
    ["未知错误", new Error("secret https://hooks.example.test/a"), "WEBHOOK_SEND_FAILED"],
  ])("网络错误：%s", async (_name, error, code) => {
    const fetchImpl = vi.fn(async () => { throw error; }) as unknown as typeof fetch;
    const failure = await createWebhookSender({ fetchImpl, env })(delivery()).catch((e: Error) => e);
    expect(failure).toMatchObject({ code });
    // 错误消息不得带出 URL。
    expect((failure as Error).message).not.toContain("hooks.example.test");
  });
});

describe("持久 Webhook 通知", () => {
  let dir = "";
  let now = 0;
  let store: OperationsStore;
  let worker: WebhookNotifier | undefined;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-webhook-"));
    now = Date.UTC(2026, 0, 1);
    store = new OperationsStore(dir, () => now, () => ["unit-secret"]);
    await store.waitReady();
  });

  afterEach(async () => {
    await worker?.close();
    worker = undefined;
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("默认关闭；启用后每个通道各生成一条，重复轮询不重复，正文已脱敏", () => {
    expect(store.webhookSettings()).toEqual(DEFAULT_WEBHOOK_SETTINGS);
    store.record(event);
    expect(store.webhookDeliveries()).toEqual([]);

    store.saveWebhookSettings(settings);
    const first = store.record({ ...event, batchId: "batch-2" });
    store.record({ ...event, batchId: "batch-2" });
    store.acknowledge(first.eventId);
    store.record({ ...event, type: "update_completed", requiresAttention: false }, true);

    const items = store.webhookDeliveries();
    expect(items).toHaveLength(2);
    expect(items.map((item) => item.channel).sort()).toEqual(["ops-discord", "tg"]);
    expect(JSON.stringify(items)).not.toContain("unit-secret");

    store.resolve(first.eventId);
    expect(store.webhookDeliveries().filter((item) => item.notificationKind === "recovery")).toHaveLength(2);
  });

  it("邮件与 Webhook 互不影响", () => {
    store.saveWebhookSettings(settings);
    store.record(event);
    expect(store.deliveries()).toEqual([]);
    expect(store.webhookDeliveries()).toHaveLength(2);
  });

  it("重启后保留待发送记录", async () => {
    store.saveWebhookSettings(settings);
    store.record(event);
    store.close();
    store = new OperationsStore(dir, () => now, () => []);
    await store.waitReady();
    expect(store.webhookDeliveries()).toHaveLength(2);
    expect(store.webhookSettings()).toEqual(settings);
  });

  it("按 1/5/15/60 分钟重试，耗尽后标记 failed，错误只保存原因码", async () => {
    store.saveWebhookSettings({ enabled: true, channels: [settings.channels[0]] });
    store.record(event);
    const send = vi.fn().mockRejectedValue(Object.assign(new Error("https://leak.example.test/token"), { code: "WEBHOOK_HTTP" }));
    worker = new WebhookNotifier(store, send);
    for (const minutes of [1, 5, 15, 60]) {
      await worker.tick();
      expect(store.webhookDeliveries()[0].nextAttemptAt).toBe(new Date(now + minutes * 60000).toISOString());
      const calls = send.mock.calls.length;
      await worker.tick();
      expect(send).toHaveBeenCalledTimes(calls);
      now += minutes * 60000;
    }
    await worker.tick();
    const final = store.webhookDeliveries()[0];
    expect(final).toMatchObject({ state: "failed", attempts: 5, nextAttemptAt: null, lastError: "WEBHOOK_HTTP" });
    expect(JSON.stringify(final)).not.toContain("leak.example.test");
    await worker.tick();
    expect(send).toHaveBeenCalledTimes(5);
  });

  it("未知异常归为 WEBHOOK_SEND_FAILED；成功后标记 sent", async () => {
    store.saveWebhookSettings({ enabled: true, channels: [settings.channels[0]] });
    store.record(event);
    const send = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue(undefined);
    worker = new WebhookNotifier(store, send);
    await worker.tick();
    expect(store.webhookDeliveries()[0].lastError).toBe("WEBHOOK_SEND_FAILED");
    now += 60000;
    await worker.tick();
    expect(store.webhookDeliveries()[0]).toMatchObject({ state: "sent", attempts: 2, lastError: null });
  });

  it("关闭通知或通道被删除后，待发送记录暂停；测试消息不受开关影响", async () => {
    store.saveWebhookSettings(settings);
    store.record(event);
    store.saveWebhookSettings({ enabled: false, channels: settings.channels });
    const send = vi.fn().mockResolvedValue(undefined);
    worker = new WebhookNotifier(store, send);
    await worker.tick();
    expect(send).not.toHaveBeenCalled();

    store.saveWebhookSettings({ enabled: true, channels: [settings.channels[1]] });
    await worker.tick();
    expect(send.mock.calls[0][0].channel).toBe("tg");

    store.saveWebhookSettings({ enabled: false, channels: settings.channels });
    store.enqueueTestWebhook("tg");
    await worker.tick();
    expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ notificationKind: "test", channel: "tg" });
  });

  it("测试消息需要已保存的通道，且可指定通道", () => {
    expect(() => store.enqueueTestWebhook()).toThrow("请先添加");
    store.saveWebhookSettings(settings);
    expect(() => store.enqueueTestWebhook("missing")).toThrow("未找到该通道");
    expect(store.enqueueTestWebhook("tg").map((item) => item.channel)).toEqual(["tg"]);
    expect(store.enqueueTestWebhook().map((item) => item.channel)).toEqual(["ops-discord", "tg"]);
  });

  it("非法设置保存失败时保留原有设置", () => {
    store.saveWebhookSettings(settings);
    expect(store.webhookDeliveries()).toEqual([]);
    expect(() => store.saveWebhookSettings({ enabled: true, channels: [] })).toThrow(InvalidWebhookSettings);
    expect(store.webhookSettings()).toEqual(settings);
  });
});

describe("Webhook 端到端", () => {
  let dir = "";
  let server: http.Server | undefined;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "a3st-webhook-e2e-"));
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it("API 保存设置 → 测试消息真实投递到本地 HTTP 接收端，秘密不回显", async () => {
    const received: { body: string; contentType: string | undefined }[] = [];
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({ body: Buffer.concat(chunks).toString("utf8"), contentType: req.headers["content-type"] });
        res.statusCode = 204;
        res.end();
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const hookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook/very-secret-token`;
    vi.stubEnv("A3ST_WEBHOOK_ALLOW_HTTP", "1");
    vi.stubEnv("A3ST_WEBHOOK_LOCAL", hookUrl);

    const app = await createService({ port: 0, host: "127.0.0.1", dataDir: dir });
    try {
      const empty = await app.inject({ method: "GET", url: "/api/v1/ops/notifications/webhooks" });
      expect(empty.json().data).toMatchObject({ enabled: false, channels: [] });

      const bad = await app.inject({
        method: "PUT",
        url: "/api/v1/ops/notifications/webhooks",
        payload: { enabled: true, channels: [{ name: "local", kind: "generic", url: hookUrl }] },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error).toBe("INVALID_SETTINGS");

      const saved = await app.inject({
        method: "PUT",
        url: "/api/v1/ops/notifications/webhooks",
        payload: { enabled: true, channels: [{ name: "local", kind: "generic", chatId: "" }] },
      });
      expect(saved.statusCode).toBe(200);
      expect(saved.json().data.secretConfigured).toEqual({ local: true });
      expect(saved.json().data.secretEnvNames).toEqual({ local: "A3ST_WEBHOOK_LOCAL" });
      expect(saved.body).not.toContain("very-secret-token");

      const badTest = await app.inject({ method: "POST", url: "/api/v1/ops/notifications/webhooks/test", payload: { channel: 1 } });
      expect(badTest.statusCode).toBe(400);
      const missing = await app.inject({ method: "POST", url: "/api/v1/ops/notifications/webhooks/test", payload: { channel: "nope" } });
      expect(missing.statusCode).toBe(400);

      const test = await app.inject({ method: "POST", url: "/api/v1/ops/notifications/webhooks/test", payload: {} });
      expect(test.statusCode).toBe(202);
      expect(test.json().data).toHaveLength(1);

      const deadline = Date.now() + 8000;
      let status = "pending";
      while (Date.now() < deadline && status === "pending") {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const list = await app.inject({ method: "GET", url: "/api/v1/ops/notifications/webhooks/deliveries" });
        status = list.json().data[0].state;
      }
      expect(status).toBe("sent");
      expect(received).toHaveLength(1);
      expect(received[0].contentType).toContain("application/json");
      expect(JSON.parse(received[0].body)).toMatchObject({ type: "a3st.notification", notificationKind: "test" });
    } finally {
      await app.close();
    }
  }, 15000);
});
