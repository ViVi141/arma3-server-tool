import type { WebhookDelivery } from "../types/operations.js";
import { webhookSecretEnvName } from "./webhook-settings.js";
import type { OperationsStore } from "./store.js";

export type SendWebhook = (delivery: WebhookDelivery) => Promise<void>;

/** 对外只暴露固定原因码；服务端返回文本、URL 与 Token 一律不落盘。 */
export const WEBHOOK_ERROR_CODES = [
  "WEBHOOK_SECRET_MISSING",
  "WEBHOOK_URL_INVALID",
  "WEBHOOK_TLS",
  "WEBHOOK_CONNECT",
  "WEBHOOK_TIMEOUT",
  "WEBHOOK_HTTP",
  "WEBHOOK_REJECTED",
  "WEBHOOK_SEND_FAILED",
] as const;

type WebhookErrorCode = (typeof WEBHOOK_ERROR_CODES)[number];

const REQUEST_TIMEOUT_MS = 10_000;
const TELEGRAM_API = "https://api.telegram.org";

function codedError(code: WebhookErrorCode): Error {
  return Object.assign(new Error(code), { code });
}

/** 按字节截断（企业微信按 UTF-8 字节限制），避免切断多字节字符。 */
export function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) {
    return value;
  }
  const marker = "…";
  let result = "";
  let bytes = Buffer.byteLength(marker, "utf8");
  for (const char of value) {
    const size = Buffer.byteLength(char, "utf8");
    if (bytes + size > maxBytes) {
      break;
    }
    result += char;
    bytes += size;
  }
  return result + marker;
}

function truncateChars(value: string, max: number): string {
  const chars = [...value];
  return chars.length <= max ? value : `${chars.slice(0, max - 1).join("")}…`;
}

function validatedUrl(raw: string, env: NodeJS.ProcessEnv): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw codedError("WEBHOOK_URL_INVALID");
  }
  const allowHttp = env.A3ST_WEBHOOK_ALLOW_HTTP === "1";
  const protocolOk = url.protocol === "https:" || (allowHttp && url.protocol === "http:");
  if (!protocolOk || !url.hostname || url.username || url.password) {
    throw codedError("WEBHOOK_URL_INVALID");
  }
  return url.toString();
}

export interface WebhookRequest {
  url: string;
  body: Record<string, unknown>;
}

export function buildWebhookRequest(
  delivery: WebhookDelivery,
  env: NodeJS.ProcessEnv = process.env
): WebhookRequest {
  const secret = (env[webhookSecretEnvName(delivery.channel)] ?? "").trim();
  if (!secret) {
    throw codedError("WEBHOOK_SECRET_MISSING");
  }
  const content = `${delivery.subject}\n${delivery.text}`;
  switch (delivery.kind) {
    case "discord":
      return {
        url: validatedUrl(secret, env),
        // 不允许消息内容触发 @everyone / 角色提及。
        body: { content: truncateChars(content, 2000), allowed_mentions: { parse: [] } },
      };
    case "telegram":
      if (!/^[0-9]{3,20}:[A-Za-z0-9_-]{20,100}$/.test(secret)) {
        throw codedError("WEBHOOK_URL_INVALID");
      }
      return {
        url: `${TELEGRAM_API}/bot${secret}/sendMessage`,
        body: {
          chat_id: delivery.chatId,
          text: truncateChars(content, 4096),
          disable_web_page_preview: true,
        },
      };
    case "wecom":
      return {
        url: validatedUrl(secret, env),
        body: { msgtype: "text", text: { content: truncateUtf8(content, 2000) } },
      };
    case "generic":
      return {
        url: validatedUrl(secret, env),
        body: {
          type: "a3st.notification",
          id: delivery.id,
          notificationKind: delivery.notificationKind,
          eventId: delivery.eventId,
          sequence: delivery.sequence,
          subject: delivery.subject,
          text: delivery.text,
          createdAt: delivery.createdAt,
        },
      };
  }
}

function classifyFetchError(error: unknown): WebhookErrorCode {
  if (error && typeof error === "object" && "code" in error) {
    const own = String((error as { code: unknown }).code);
    if ((WEBHOOK_ERROR_CODES as readonly string[]).includes(own)) {
      return own as WebhookErrorCode;
    }
  }
  const name = error && typeof error === "object" && "name" in error ? String((error as { name: unknown }).name) : "";
  if (name === "TimeoutError" || name === "AbortError") {
    return "WEBHOOK_TIMEOUT";
  }
  const cause = error && typeof error === "object" && "cause" in error ? (error as { cause: unknown }).cause : null;
  const code = cause && typeof cause === "object" && "code" in cause ? String((cause as { code: unknown }).code) : "";
  if (
    ["CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "ERR_TLS_CERT_ALTNAME_INVALID"]
      .includes(code)
  ) {
    return "WEBHOOK_TLS";
  }
  if (["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH"].includes(code)) {
    return "WEBHOOK_CONNECT";
  }
  if (["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"].includes(code)) {
    return "WEBHOOK_TIMEOUT";
  }
  return "WEBHOOK_SEND_FAILED";
}

export interface WebhookSenderOptions {
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

/**
 * 发送一条 Webhook。不跟随重定向（防止被跳转到内网地址），10 秒超时，
 * 失败时只抛出固定原因码的错误。
 */
export function createWebhookSender(options: WebhookSenderOptions = {}): SendWebhook {
  const fetchImpl = options.fetchImpl ?? fetch;
  const env = options.env ?? process.env;
  return async (delivery) => {
    const request = buildWebhookRequest(delivery, env);
    let response: Response;
    try {
      response = await fetchImpl(request.url, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8", "user-agent": "arma3-server-tool" },
        body: JSON.stringify(request.body),
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw codedError(classifyFetchError(error));
    }
    if (!response.ok) {
      throw codedError("WEBHOOK_HTTP");
    }
    if (delivery.kind === "wecom" || delivery.kind === "telegram") {
      // 这两个平台在应用层错误时也可能返回 HTTP 200，需看响应体。
      try {
        const body = (await response.json()) as { errcode?: unknown; ok?: unknown };
        if ((delivery.kind === "wecom" && body.errcode !== 0) || (delivery.kind === "telegram" && body.ok !== true)) {
          throw codedError("WEBHOOK_REJECTED");
        }
      } catch (error) {
        if (error && typeof error === "object" && (error as { code?: unknown }).code === "WEBHOOK_REJECTED") {
          throw error;
        }
        throw codedError("WEBHOOK_REJECTED");
      }
    } else {
      await response.body?.cancel().catch(() => undefined);
    }
  };
}

export const sendWebhook: SendWebhook = createWebhookSender();

/** 与 EmailNotifier 同构：单实例串行、失败只记录原因码，由 store 负责重试时间表。 */
export class WebhookNotifier {
  private timer: ReturnType<typeof setInterval> | null = null;
  private pending: Promise<void> | null = null;
  private closed = false;

  constructor(
    private store: OperationsStore,
    private send: SendWebhook = sendWebhook,
    private onPersistenceError: () => void = () => {}
  ) {}

  start(): void {
    if (this.timer || this.closed) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, 1000);
    this.timer.unref();
    void this.tick();
  }

  tick(): Promise<void> {
    if (this.closed) {
      return Promise.resolve();
    }
    if (this.pending) {
      return this.pending;
    }
    this.pending = this.deliverOne()
      .catch(() => {
        this.onPersistenceError();
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  private async deliverOne(): Promise<void> {
    const delivery = this.store.nextWebhook();
    if (!delivery) {
      return;
    }
    let failure: string | null = null;
    try {
      await this.send(delivery);
    } catch (error) {
      failure = classifyFetchError(error);
    }
    this.store.settleWebhook(delivery.id, failure);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) {
      clearInterval(this.timer);
    }
    this.timer = null;
    await this.pending;
  }
}
