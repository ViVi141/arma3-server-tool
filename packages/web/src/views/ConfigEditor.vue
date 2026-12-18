<script setup lang="ts">
import ConsolePageLayout from "@/components/ConsolePageLayout.vue";
import SettingsViewLayout from "@/components/console/SettingsViewLayout.vue";
import ArkTechPanel from "@/components/console/ArkTechPanel.vue";
import PathInput from "@/components/PathInput.vue";
import { ref, onMounted, computed, watch, provide } from "vue";
import { ElMessage } from "element-plus";
import { useConnectionsStore } from "@/stores/connections";
import { asConfigString } from "@/utils/configStringField";
import { useConfigEditorRegistration } from "@/composables/configEditor";
import { SETTINGS_DEFAULTS_KEY } from "@/composables/useSettingsPage";
import { cloneDefaultValue, defaultLabelOf, defaultValueOf } from "@/config/server-defaults";

const props = defineProps<{ connectionId: string; serverUuid: string }>();
const store = useConnectionsStore();

const rawConfig = ref<Record<string, unknown>>({});
const loading = ref(false);
const saving = ref(false);

const sections = computed(() => ({
  server: (rawConfig.value.server ?? {}) as Record<string, unknown>,
  startup: (rawConfig.value.startup ?? {}) as Record<string, unknown>,
  basic: (rawConfig.value.basic ?? {}) as Record<string, unknown>,
  battleye: (rawConfig.value.battleye ?? {}) as Record<string, unknown>,
  mods: (rawConfig.value.mods ?? {}) as Record<string, unknown>,
  scheduler: (rawConfig.value.scheduler ?? {}) as Record<string, unknown>,
}));

function resetField(path: string): void {
  const [section, key] = path.split(".");
  if (!section || !key || defaultValueOf(path) === undefined) {
    return;
  }
  const current = rawConfig.value[section];
  if (!current || typeof current !== "object" || Array.isArray(current)) {
    rawConfig.value[section] = {};
  }
  (rawConfig.value[section] as Record<string, unknown>)[key] = cloneDefaultValue(path);
}

provide(SETTINGS_DEFAULTS_KEY, {
  defaultLabel: defaultLabelOf,
  resetField,
});

function formatIdList(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((v) => String(v)).join(", ");
  }
  return typeof value === "string" ? value : "";
}

function parseIdList(text: string): number[] {
  return text
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number(s))
    .filter((n) => Number.isFinite(n) && n > 0);
}

function ensureModsSection(): Record<string, unknown> {
  const current = rawConfig.value.mods;
  if (!current || typeof current !== "object" || Array.isArray(current)) {
    rawConfig.value.mods = {};
  }
  return rawConfig.value.mods as Record<string, unknown>;
}

const enabledIdsText = computed({
  get: () => formatIdList(sections.value.mods.enabledIds),
  set: (value: string) => {
    ensureModsSection().enabledIds = parseIdList(value);
  },
});

const serverModIdsText = computed({
  get: () => formatIdList(sections.value.mods.serverModIds),
  set: (value: string) => {
    ensureModsSection().serverModIds = parseIdList(value);
  },
});

// 原始 JSON 视图的编辑都是"点保存才生效"，接入未保存变更拦截
let applyingConfig = false;

const { markDirty, markClean } = useConfigEditorRegistration(() => props.serverUuid, {
  label: "配置包",
  save: saveAllSections,
  reload: loadConfig,
});

watch(
  rawConfig,
  () => {
    if (!applyingConfig) {
      markDirty();
    }
  },
  { deep: true, flush: "sync" }
);

onMounted(loadConfig);

async function loadConfig() {
  loading.value = true;
  try {
    const client = store.getClient();
    if (!client) {
      return;
    }
    const res = await client.getConfig(props.serverUuid);
    if (res.success) {
      applyingConfig = true;
      const loaded = (res.data ?? {}) as Record<string, unknown>;
      for (const sec of ["server", "startup", "basic", "battleye", "mods", "scheduler"]) {
        if (!loaded[sec] || typeof loaded[sec] !== "object" || Array.isArray(loaded[sec])) {
          loaded[sec] = {};
        }
      }
      rawConfig.value = loaded;
      applyingConfig = false;
      markClean();
    }
  } finally {
    loading.value = false;
  }
}

const CONFIG_SECTIONS = ["server", "startup", "basic", "battleye", "mods", "scheduler"] as const;

async function saveAllSections(): Promise<void> {
  const client = store.getClient();
  if (!client) {
    throw new Error("未连接");
  }
  const patch: Record<string, unknown> = {};
  for (const key of CONFIG_SECTIONS) {
    patch[key] = sections.value[key];
  }
  const res = await client.patchConfig(props.serverUuid, patch as never);
  if (!res.success) {
    throw new Error(res.error ?? "保存失败");
  }
  ElMessage.success("配置包已保存");
  await loadConfig();
}

async function saveSection(section: string) {
  saving.value = true;
  try {
    const client = store.getClient();
    if (!client) {
      return;
    }
    const patch: Record<string, unknown> = {};
    patch[section] = sections.value[section as keyof typeof sections.value];
    const res = await client.patchConfig(props.serverUuid, patch as never);
    if (!res.success) {
      throw new Error(res.error ?? "保存失败");
    }
    ElMessage.success("已保存");
    await loadConfig();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ConsolePageLayout v-loading="loading" :padded="false">
    <template #toolbar>
      <el-button size="small" @click="loadConfig">刷新</el-button>
    </template>
    <SettingsViewLayout kicker="CONFIG / RAW" title="高级编辑">
    <ArkTechPanel title="基本" code="RAW-01">
      <div class="form-row"><label>配置名称</label><el-input v-model="sections.server.configName" size="small" /></div>
      <div class="form-row"><label>服务器目录</label><PathInput :model-value="asConfigString(sections.server.serverDir)" mode="directory" @update:model-value="(v) => { sections.server.serverDir = v }" /></div>
      <div class="form-row"><label>可执行文件</label><PathInput :model-value="asConfigString(sections.server.executable)" mode="file" :file-filters="[{ name: '可执行文件', extensions: ['exe'] }]" @update:model-value="(v) => { sections.server.executable = v }" /></div>
      <el-button size="small" @click="saveSection('server')">保存实例设置</el-button>
    </ArkTechPanel>

    <ArkTechPanel title="启动参数" code="RAW-02">
      <div class="form-row"><label>参数</label><el-input v-model="sections.startup.parameters" type="textarea" :rows="2" size="small" /></div>
      <div class="form-row"><label>CPU 核心</label><el-input-number v-model="sections.startup.cpuCount" :min="0" size="small" controls-position="right" /></div>
      <div class="form-row"><label>最大内存(MB)</label><el-input-number v-model="sections.startup.maxMem" :min="0" :step="512" size="small" controls-position="right" /></div>
      <div class="form-row"><label>帧率上限</label><el-input-number v-model="sections.startup.limitFps" :min="1" :max="1000" size="small" controls-position="right" /></div>
      <div class="form-row"><label>视距</label><el-input-number v-model="sections.startup.viewDistance" :min="200" :step="100" size="small" controls-position="right" /></div>
      <div class="form-row"><label>端口</label><el-input-number v-model="sections.startup.port" :min="1024" :max="65535" size="small" controls-position="right" /></div>
      <div class="form-row">
          <el-checkbox v-model="sections.startup.restartOnCrash" size="small">崩溃重启</el-checkbox>
          <ParamHint path="startup.restartOnCrash" />
        </div>
      <el-button size="small" @click="saveSection('startup')">保存启动参数</el-button>
    </ArkTechPanel>

    <ArkTechPanel title="服务器设置">
      <div class="form-row"><label>服务器名</label><el-input v-model="sections.basic.hostname" size="small" /></div>
      <div class="form-row"><label>最大玩家</label><el-input-number v-model="sections.basic.maxPlayers" :min="1" :max="200" size="small" controls-position="right" /></div>
      <div class="form-row"><label>密码</label><el-input v-model="sections.basic.password" type="password" show-password size="small" /></div>
      <div class="form-row"><label>管理员密码</label><el-input v-model="sections.basic.passwordAdmin" type="password" show-password size="small" /></div>
      <el-button size="small" @click="saveSection('basic')">保存服务器设置</el-button>
    </ArkTechPanel>

    <ArkTechPanel title="BattlEye / RCon" code="RAW-03">
      <div class="form-row"><label>RCon 端口</label><el-input-number v-model="sections.battleye.rconPort" :min="1024" :max="65535" size="small" controls-position="right" /><span style="font-size:11px;color:var(--el-text-color-secondary);margin-left:6px">须避开游戏端口及 +1/+2/+4（如 2302 推荐 2305）</span></div>
      <div class="form-row"><label>RCon 密码</label><el-input v-model="sections.battleye.rconPassword" type="password" show-password size="small" /></div>
      <div class="form-row"><label>RCon 地址</label><el-input v-model="sections.battleye.rconHost" size="small" /></div>
      <el-button size="small" @click="saveSection('battleye')">保存 BE 设置</el-button>
    </ArkTechPanel>

    <ArkTechPanel title="模组配置">
      <div class="form-row"><label>已启用模组 ID（逗号分隔）</label><el-input v-model="enabledIdsText" size="small" /></div>
      <div class="form-row"><label>服务端模组 ID（逗号分隔）</label><el-input v-model="serverModIdsText" size="small" /></div>
      <el-button size="small" @click="saveSection('mods')">保存模组设置</el-button>
    </ArkTechPanel>

    <ArkTechPanel title="定时任务" code="RAW-04">
      <div class="form-row"><label>重启 cron</label><el-input v-model="sections.scheduler.restartCron" size="small" placeholder="0 4 * * *" /></div>
      <el-button size="small" @click="saveSection('scheduler')">保存</el-button>
    </ArkTechPanel>

    <ArkTechPanel title="原始 JSON">
      <pre class="config-raw">{{ JSON.stringify(rawConfig, null, 2) }}</pre>
    </ArkTechPanel>
    </SettingsViewLayout>
  </ConsolePageLayout>
</template>

<style scoped>
.form-row label { width: 100px; }
.form-row .el-input,
.form-row .path-input { flex: 1; min-width: 0; }
.config-raw {
  font-size: 11px;
  white-space: pre-wrap;
  background: var(--el-fill-color-light);
  padding: 8px;
  border-radius: 2px;
  margin: 0;
}
</style>
