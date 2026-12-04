import type { WebhookChannel, WebhookKind, WebhookSettings } from "../types/operations.js";

export const WEBHOOK_KINDS: readonly WebhookKind[] = ["generic", "discord", "telegram", "wecom"];
export const MAX_WEBHOOK_CHANNELS = 10;

export const DEFAULT_WEBHOOK_SETTINGS: WebhookSettings = { enabled: false, channels: [] };

const CHANNEL_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const TELEGRAM_CHAT_ID = /^(?:-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/;

export class InvalidWebhookSettings extends Error {}

/** 通道名 → 保存 URL / Token 的环境变量名；`-` 与 `_` 等价，因此校验时按归一化结果去重。 */
export function webhookSecretEnvName(channelName: string): string {
  return `A3ST_WEBHOOK_${channelName.toUpperCase().replace(/-/g, "_")}`;
}

/** 只接受白名单字段；URL / Bot Token 绝不进入配置数据库或浏览器。 */
export function validateWebhookSettings(value: unknown): WebhookSettings {
  const fail = (message: string): never => {
    throw new InvalidWebhookSettings(message);
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return fail("Webhook 设置必须是对象");
  }
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== "enabled" && key !== "channels")) {
    return fail("Webhook 设置包含不支持的字段；URL 与 Token 只通过服务端环境变量配置");
  }
  if (typeof data.enabled !== "boolean") {
    return fail("启用状态无效");
  }
  if (!Array.isArray(data.channels) || data.channels.length > MAX_WEBHOOK_CHANNELS) {
    return fail(`通道列表无效，最多 ${MAX_WEBHOOK_CHANNELS} 个`);
  }

  const seen = new Set<string>();
  const channels: WebhookChannel[] = data.channels.map((item): WebhookChannel => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return fail("通道必须是对象");
    }
    const channel = item as Record<string, unknown>;
    if (Object.keys(channel).some((key) => key !== "name" && key !== "kind" && key !== "chatId")) {
      return fail("通道包含不支持的字段；URL 与 Token 只通过服务端环境变量配置");
    }
    const name = typeof channel.name === "string" ? channel.name.trim() : "";
    if (!CHANNEL_NAME.test(name)) {
      return fail("通道名须为 1—32 位小写字母、数字、下划线或连字符，且以字母或数字开头");
    }
    const envName = webhookSecretEnvName(name);
    if (envName === "A3ST_WEBHOOK_ALLOW_HTTP") {
      return fail("通道名 allow-http 为保留名称");
    }
    if (seen.has(envName)) {
      return fail(`通道名重复（- 与 _ 视为相同）：${name}`);
    }
    seen.add(envName);
    if (typeof channel.kind !== "string" || !WEBHOOK_KINDS.includes(channel.kind as WebhookKind)) {
      return fail("通道类型须为 generic、discord、telegram 或 wecom");
    }
    const kind = channel.kind as WebhookKind;
    const chatId = typeof channel.chatId === "string" ? channel.chatId.trim() : "";
    if (kind === "telegram") {
      if (!TELEGRAM_CHAT_ID.test(chatId)) {
        return fail("Telegram 通道须填写 chatId（数字 ID 或 @频道名）");
      }
    } else if (chatId) {
      return fail("只有 Telegram 通道可以设置 chatId");
    }
    return { name, kind, chatId };
  });
  if (data.enabled && channels.length === 0) {
    return fail("启用 Webhook 通知前请至少添加一个通道");
  }
  return { enabled: data.enabled, channels };
}
