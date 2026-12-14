import { DEFAULTS } from "@/utils/defaults";

/**
 * 参数默认值来源说明。
 * - "basic.cfg"：Arma 3 官方 basic.cfg 参数表里的 Default 列（已核对）
 * - "server.cfg"：Arma 3 官方 server.cfg 文档（已核对）
 * - "project"：项目内置默认值，尚未逐条与官方文档核对
 */
export type DefaultSource = "basic.cfg" | "server.cfg" | "server.cfg-example" | "project";

const SOURCES: Record<string, DefaultSource> = {
  "basic.groupIndicators": "server.cfg-example",
  "basic.friendlyTags": "server.cfg-example",
  "basic.enemyTags": "server.cfg-example",
  "basic.detectedMines": "server.cfg-example",
  "basic.commands": "server.cfg-example",
  "basic.waypoints": "server.cfg-example",
  "basic.tacticalPing": "server.cfg-example",
  "basic.weaponInfo": "server.cfg-example",
  "basic.stanceIndicator": "server.cfg-example",
  "basic.staminaBar": "server.cfg-example",
  "basic.weaponCrosshair": "server.cfg-example",
  "basic.visionAid": "server.cfg-example",
  "basic.thirdPerson": "server.cfg-example",
  "basic.cameraShake": "server.cfg-example",
  "basic.scoreTable": "server.cfg-example",
  "basic.deathMessages": "server.cfg-example",
  "basic.vonId": "server.cfg-example",
  "basic.mapContent": "server.cfg-example",
  "basic.mapContentFriendly": "server.cfg-example",
  "basic.mapContentEnemy": "server.cfg-example",
  "basic.mapContentMines": "server.cfg-example",
  "basic.reducedDamage": "server.cfg-example",
  "basic.autoReport": "server.cfg-example",
  "basic.multipleSaves": "server.cfg-example",
  "basic.skillAi": "server.cfg-example",
  "basic.precisionAi": "server.cfg-example",
  "basic.maxPlayers": "server.cfg",
  "basic.motd": "server.cfg",
  "basic.motdInterval": "server.cfg",
  "basic.voteThreshold": "server.cfg",
  "basic.voteMissionPlayers": "server.cfg",
  "basic.kickDuplicate": "server.cfg",
  "basic.loopback": "server.cfg",
  "basic.upnp": "server.cfg",
  "basic.allowedFilePatching": "server.cfg",
  "basic.maxPing": "server.cfg",
  "basic.maxPacketLoss": "server.cfg",
  "basic.maxDesync": "server.cfg",
  "basic.disconnectTimeout": "server.cfg",
  "basic.callExtReportLimit": "server.cfg",
  "basic.votingTimeout": "server.cfg",
  "basic.roleTimeout": "server.cfg",
  "basic.briefingTimeout": "server.cfg",
  "basic.debriefingTimeout": "server.cfg",
  "basic.lobbyIdleTimeout": "server.cfg",
  "basic.verifySignatures": "server.cfg",
  "basic.drawingInMap": "server.cfg",
  "basic.disableVoN": "server.cfg",
  "basic.vonCodecQuality": "server.cfg",
  "basic.vonCodec": "server.cfg",
  "basic.skipLobby": "server.cfg",
  "basic.logFile": "server.cfg",
  "basic.battlEye": "server.cfg",
  "basic.timeStampFormat": "server.cfg",
  "basic.forceRotorLibSimulation": "server.cfg",
  "basic.persistent": "server.cfg",
  "basic.statisticsEnabled": "server.cfg",
  "startup.logObjectNotFound": "server.cfg",
  "startup.skipDescriptionParsing": "server.cfg",
  "startup.ignoreMissionLoadErrors": "server.cfg",
  "startup.queueSizeLogG": "server.cfg",
  "basic.maxMsgSend": "basic.cfg",
  "basic.maxSizeGuaranteed": "basic.cfg",
  "basic.maxSizeNonguaranteed": "basic.cfg",
  "basic.minBandwidth": "basic.cfg",
  "basic.maxPacketSize": "basic.cfg",
  "basic.minErrorToSend": "basic.cfg",
  "basic.minErrorToSendNear": "basic.cfg",
};

export function defaultSourceOf(path: string): DefaultSource {
  return SOURCES[path] ?? "project";
}

export function sourceLabelOf(path: string): string {
  const source = defaultSourceOf(path);
  if (source === "server.cfg-example") {
    return "Arma 3 官方自定义难度（CustomDifficulty / *.Arma3Profile）文档示例值";
  }
  if (source === "basic.cfg") {
    return "Arma 3 官方 basic.cfg 参数表";
  }
  if (source === "server.cfg") {
    return "Arma 3 官方 server.cfg 文档";
  }
  return "本工具推荐默认值";
}

/** 配置里用 0/1 表示、界面上却是开关的字段：标注要按“开/关”显示，别暴露成裸数字 */
const BOOLEAN_AS_NUMBER = new Set<string>(["basic.statisticsEnabled"]);

export function isBooleanLike(path: string): boolean {
  return BOOLEAN_AS_NUMBER.has(path);
}

export function defaultValueOf(path: string): unknown {
  const [section, key] = path.split(".");
  if (!section || !key) {
    return undefined;
  }
  return DEFAULTS[section]?.[key];
}

/** 把默认值渲染成给人看的短标签 */
export function formatDefaultValue(value: unknown): string {
  if (typeof value === "boolean") {
    return value ? "开" : "关";
  }
  if (value === null || value === undefined) {
    return "空";
  }
  if (typeof value === "number") {
    return String(value);
  }
  if (typeof value === "string") {
    return value === "" ? "空" : value;
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? "空" : `${value.length} 项`;
  }
  return "—";
}

const DISPLAY_DEFAULT_LABELS: Record<string, string> = {
  "basic.groupIndicators": "从不",
  "basic.friendlyTags": "从不",
  "basic.enemyTags": "从不",
  "basic.detectedMines": "从不",
  "basic.commands": "渐隐",
  "basic.waypoints": "渐隐",
  "basic.weaponInfo": "始终",
  "basic.stanceIndicator": "始终",
  "basic.tacticalPing": "禁用",
  "basic.thirdPerson": "禁用（仅第一人称）",
  "basic.forceRotorLibSimulation": "不强制：由玩家自选",
  "basic.vonCodec": "OPUS（新编码，1）",
  "basic.voteThreshold": "50%（0.5）",
  "basic.verifySignatures": "严格验证 v2 签名（推荐）",
  "basic.allowedFilePatching": "禁止所有人",
  "basic.timeStampFormat": "简短",
};

export function defaultLabelOf(path: string): string {
  const mapped = DISPLAY_DEFAULT_LABELS[path];
  if (mapped !== undefined) {
    return mapped;
  }
  const value = defaultValueOf(path);
  if (isBooleanLike(path) && typeof value === "number") {
    return value !== 0 ? "开" : "关";
  }
  return formatDefaultValue(value);
}

/** 深拷贝默认值，避免把 DEFAULTS 里的数组/对象引用写进配置 */
export function cloneDefaultValue(path: string): unknown {
  const value = defaultValueOf(path);
  if (Array.isArray(value)) {
    return [...value];
  }
  if (value && typeof value === "object") {
    return JSON.parse(JSON.stringify(value));
  }
  return value;
}
