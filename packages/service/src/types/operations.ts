export type OperationSeverity = "info" | "warning" | "critical";
export type OperationEventType = "authentication_required" | "download_failed" | "signature_degraded" | "health_unhealthy" | "shared_window_conflict" | "update_completed" | "rollback" | "recovery_failed" | "maintenance_over_budget";
export interface OperationEventInput {
  type: OperationEventType;
  severity: OperationSeverity;
  serverUuids: string[];
  modIds: number[];
  batchId: string | null;
  reasonCode: string;
  message: string;
  suggestedAction: string;
  requiresAttention: boolean;
}
export interface OperationEvent extends OperationEventInput {
  sequence: number;
  eventId: string;
  occurredAt: string;
  updatedAt: string;
  recoveredAt: string | null;
  acknowledgedAt: string | null;
  change: "occurred" | "changed" | "acknowledged" | "recovered" | "snapshot";
}
export interface OperationEventPage {
  items: OperationEvent[];
  nextCursor: number;
  earliestCursor: number;
  hasMore: boolean;
}
export interface NotificationSettings {
  enabled: boolean;
  host: string;
  port: number;
  tls: "starttls" | "tls" | "none";
  username: string;
  from: string;
  recipients: string[];
}
export interface NotificationSettingsData extends NotificationSettings {
  passwordConfigured: boolean;
  readTokenConfigured: boolean;
}
export interface EmailDelivery {
  id: string;
  eventId: string | null;
  sequence: number | null;
  kind: "attention" | "recovery" | "test" | "security";
  state: "pending" | "sent" | "failed";
  attempts: number;
  createdAt: string;
  nextAttemptAt: string | null;
  sentAt: string | null;
  lastError: string | null;
  from: string;
  recipients: string[];
  subject: string;
  text: string;
}

export type WebhookKind = "generic" | "discord" | "telegram" | "wecom";

/** 通道配置只含非秘密字段；URL / Bot Token 只通过服务端环境变量提供。 */
export interface WebhookChannel {
  name: string;
  kind: WebhookKind;
  /** 仅 telegram 使用。 */
  chatId: string;
}

export interface WebhookSettings {
  enabled: boolean;
  channels: WebhookChannel[];
}

export interface WebhookSettingsData extends WebhookSettings {
  /** 通道名 → 服务端是否已配置对应环境变量。 */
  secretConfigured: Record<string, boolean>;
  /** 通道名 → 需要设置的环境变量名。 */
  secretEnvNames: Record<string, string>;
}

export interface WebhookDelivery {
  id: string;
  channel: string;
  kind: WebhookKind;
  chatId: string;
  eventId: string | null;
  sequence: number | null;
  notificationKind: "attention" | "recovery" | "test" | "security";
  state: "pending" | "sent" | "failed";
  attempts: number;
  createdAt: string;
  nextAttemptAt: string | null;
  sentAt: string | null;
  lastError: string | null;
  subject: string;
  text: string;
}

export interface MaintenanceCheckpoint {
  id: string;
  state: string;
  createdAt: string;
  updatedAt: string;
  serverUuids: string[];
  modIds: number[];
  requiresAttention: boolean;
  result: string | null;
  /** 仅内部恢复使用；只读 API 必须排除。 */
  recovery: Record<string, unknown>;
}
