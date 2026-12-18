/**
 * 配置包写入前的结构校验。
 *
 * 目标是在 PUT/PATCH 入口拦截「会在启动时才暴露」的脏数据（越界端口、对象冒充字符串、
 * 超长字段、含 NUL 的路径等），而不是约束所有字段：
 * - 只校验已知且有明确取值范围的字段，未知字段原样放行（配置包向前兼容）；
 * - `undefined` / `null` 视为「未设置」；
 * - 数值字段兼容数字字符串（旧版前端与导入配置会把端口存成字符串）。
 */

export interface ConfigIssue {
  /** 点分路径，如 `startup.port`、`mods.enabledIds[3]`。 */
  path: string;
  message: string;
}

type Bounds = { min: number; max: number };

const MAX_ID_LIST = 10_000;
const MAX_PATH_LIST = 256;
const MAX_MISSIONS = 1_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isUnset(value: unknown): boolean {
  return value === undefined || value === null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(value)) {
    return Number(value);
  }
  return null;
}

class Collector {
  readonly issues: ConfigIssue[] = [];

  add(path: string, message: string): void {
    this.issues.push({ path, message });
  }

  section(parent: Record<string, unknown>, key: string): Record<string, unknown> | null {
    const value = parent[key];
    if (isUnset(value)) {
      return null;
    }
    if (!isRecord(value)) {
      this.add(key, "必须是对象");
      return null;
    }
    return value;
  }

  string(
    obj: Record<string, unknown>,
    prefix: string,
    key: string,
    maxLength: number,
    options: { noNul?: boolean } = {}
  ): void {
    const value = obj[key];
    if (isUnset(value)) {
      return;
    }
    const path = `${prefix}.${key}`;
    if (typeof value !== "string") {
      this.add(path, "必须是字符串");
      return;
    }
    if (value.length > maxLength) {
      this.add(path, `长度不能超过 ${maxLength}`);
    }
    if (options.noNul && value.includes("\0")) {
      this.add(path, "不能包含空字符");
    }
  }

  integer(obj: Record<string, unknown>, prefix: string, key: string, bounds: Bounds): void {
    const value = obj[key];
    if (isUnset(value)) {
      return;
    }
    const path = `${prefix}.${key}`;
    const n = toNumber(value);
    if (n === null || !Number.isInteger(n)) {
      this.add(path, "必须是整数");
      return;
    }
    if (n < bounds.min || n > bounds.max) {
      this.add(path, `必须在 ${bounds.min}–${bounds.max} 之间`);
    }
  }

  boolean(obj: Record<string, unknown>, prefix: string, key: string): void {
    const value = obj[key];
    if (isUnset(value)) {
      return;
    }
    if (typeof value !== "boolean" && value !== 0 && value !== 1) {
      this.add(`${prefix}.${key}`, "必须是布尔值");
    }
  }

  stringList(
    obj: Record<string, unknown>,
    prefix: string,
    key: string,
    maxItems: number,
    maxLength: number
  ): void {
    const value = obj[key];
    if (isUnset(value)) {
      return;
    }
    const path = `${prefix}.${key}`;
    if (!Array.isArray(value)) {
      this.add(path, "必须是数组");
      return;
    }
    if (value.length > maxItems) {
      this.add(path, `最多 ${maxItems} 项`);
      return;
    }
    value.forEach((item, index) => {
      if (typeof item !== "string" || item.length > maxLength || item.includes("\0")) {
        this.add(`${path}[${index}]`, `必须是不超过 ${maxLength} 字符的字符串`);
      }
    });
  }

  idList(obj: Record<string, unknown>, prefix: string, key: string): void {
    const value = obj[key];
    if (isUnset(value)) {
      return;
    }
    const path = `${prefix}.${key}`;
    if (!Array.isArray(value)) {
      this.add(path, "必须是数组");
      return;
    }
    if (value.length > MAX_ID_LIST) {
      this.add(path, `最多 ${MAX_ID_LIST} 项`);
      return;
    }
    value.forEach((item, index) => {
      // 兼容旧配置里存成数字字符串的 ID。
      const n = toNumber(item);
      if (n === null || !Number.isSafeInteger(n) || n <= 0) {
        this.add(`${path}[${index}]`, "必须是正整数 ID");
      }
    });
  }
}

const PORT: Bounds = { min: 0, max: 65535 };

/**
 * 校验（部分）配置包，返回全部问题；空数组表示通过。
 * PUT 传入完整配置，PATCH 传入补丁（字段同构，缺失即跳过）。
 */
export function validateConfigPackage(input: unknown): ConfigIssue[] {
  const c = new Collector();
  if (!isRecord(input)) {
    c.add("", "配置必须是 JSON 对象");
    return c.issues;
  }

  if (!isUnset(input.formatVersion) && toNumber(input.formatVersion) === null) {
    c.add("formatVersion", "必须是数字");
  }

  const server = c.section(input, "server");
  if (server) {
    c.string(server, "server", "configName", 256);
    c.string(server, "server", "serverDir", 1024, { noNul: true });
    c.string(server, "server", "executable", 260, { noNul: true });
    c.boolean(server, "server", "x64");
    c.stringList(server, "server", "modPaths", MAX_PATH_LIST, 1024);
  }

  const startup = c.section(input, "startup");
  if (startup) {
    c.integer(startup, "startup", "port", PORT);
    c.integer(startup, "startup", "restartDelay", { min: 0, max: 86_400 });
    c.integer(startup, "startup", "cpuCount", { min: 0, max: 1024 });
    c.integer(startup, "startup", "exThreads", { min: 0, max: 1024 });
    c.integer(startup, "startup", "maxMem", { min: 0, max: 1_048_576 });
    c.integer(startup, "startup", "limitFps", { min: 0, max: 1000 });
    c.integer(startup, "startup", "viewDistance", { min: 0, max: 100_000 });
    c.integer(startup, "startup", "terrainGrid", { min: 0, max: 100 });
    c.integer(startup, "startup", "queueSizeLogG", { min: 0, max: 1_000_000 });
    c.string(startup, "startup", "parameters", 8192);
    c.string(startup, "startup", "startArgs", 8192);
    // startConfigArgs 为 Base64 的多行参数，允许更大。
    c.string(startup, "startup", "startConfigArgs", 65_536);
    for (const key of [
      "restartOnCrash",
      "autoInit",
      "enableHT",
      "hugepages",
      "loadMissionToMemory",
      "disableServerThread",
      "logObjectNotFound",
      "skipDescriptionParsing",
      "ignoreMissionLoadErrors",
      "showServerWindow",
    ]) {
      c.boolean(startup, "startup", key);
    }
  }

  const mods = c.section(input, "mods");
  if (mods) {
    for (const key of ["enabledIds", "serverModIds", "clientModIds", "hcModIds"]) {
      c.idList(mods, "mods", key);
    }
    c.stringList(mods, "mods", "modPaths", MAX_PATH_LIST, 1024);
    c.stringList(mods, "mods", "enabledLocalPaths", MAX_PATH_LIST, 1024);
    c.boolean(mods, "mods", "autoCopyBikey");
  }

  const basic = c.section(input, "basic");
  if (basic) {
    c.string(basic, "basic", "hostname", 512);
    c.string(basic, "basic", "password", 256);
    c.string(basic, "basic", "passwordAdmin", 256);
    c.string(basic, "basic", "serverCommandPassword", 256);
    c.integer(basic, "basic", "maxPlayers", { min: 0, max: 1000 });
    c.integer(basic, "basic", "port", PORT);
  }

  const battleye = c.section(input, "battleye");
  if (battleye) {
    c.string(battleye, "battleye", "rconHost", 255);
    c.string(battleye, "battleye", "rconPassword", 256);
    c.integer(battleye, "battleye", "rconPort", PORT);
  }

  const tasks = c.section(input, "tasks");
  if (tasks) {
    const missions = tasks.missions;
    if (!isUnset(missions)) {
      if (!Array.isArray(missions)) {
        c.add("tasks.missions", "必须是数组");
      } else if (missions.length > MAX_MISSIONS) {
        c.add("tasks.missions", `最多 ${MAX_MISSIONS} 项`);
      } else {
        missions.forEach((mission, index) => {
          const path = `tasks.missions[${index}]`;
          if (!isRecord(mission)) {
            c.add(path, "必须是对象");
            return;
          }
          if (typeof mission.template !== "string" || !mission.template.trim()) {
            c.add(`${path}.template`, "必须是非空字符串");
          } else if (mission.template.length > 256) {
            c.add(`${path}.template`, "长度不能超过 256");
          }
          c.integer(mission, path, "difficulty", { min: 0, max: 4 });
        });
      }
    }
  }

  const scheduler = c.section(input, "scheduler");
  if (scheduler) {
    c.string(scheduler, "scheduler", "restartCron", 128);
    c.string(scheduler, "scheduler", "monitoringCron", 128);
  }

  return c.issues;
}

/** 把校验问题压成给人看的一行摘要（最多列出前 5 项）。 */
export function summarizeConfigIssues(issues: ConfigIssue[]): string {
  const head = issues
    .slice(0, 5)
    .map((issue) => (issue.path ? `${issue.path}: ${issue.message}` : issue.message))
    .join("；");
  return issues.length > 5 ? `${head}；另有 ${issues.length - 5} 项` : head;
}
