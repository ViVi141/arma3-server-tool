<script setup lang="ts">
import { computed } from "vue";
import ConsolePageLayout from "@/components/ConsolePageLayout.vue";
import SettingsViewLayout from "@/components/console/SettingsViewLayout.vue";
import ArkTechPanel from "@/components/console/ArkTechPanel.vue";
import { useSettingsPage } from "@/composables/useSettingsPage";

const props = defineProps<{ connectionId: string; serverUuid: string }>();
const { cfg, loading, saving, save, resetAll } = useSettingsPage(
  () => props.serverUuid,
  "性能",
  () => ({ startup: s() }),
  {
    startup: [
      "cpuCount", "exThreads", "maxMem", "limitFps", "viewDistance", "terrainGrid",
      "enableHT", "hugepages", "loadMissionToMemory", "disableServerThread",
      "logObjectNotFound", "skipDescriptionParsing", "ignoreMissionLoadErrors", "queueSizeLogG",
    ],
  }
);
const s = () => (cfg.value.startup ?? {}) as Record<string, unknown>;

function normalizeExThreads(value: unknown): number {
  const n = Number(value ?? 0);
  if (n === 1 || n === 3 || n === 5 || n === 7) {
    return n;
  }
  return 0;
}

const exThreads = computed({
  get: () => normalizeExThreads(s().exThreads),
  set: (value: number) => {
    s().exThreads = value;
  },
});
</script>

<template>
  <ConsolePageLayout v-loading="loading" :padded="false">
    <SettingsViewLayout
      kicker="CONFIG / 05 · PERF"
      title="性能"
      :show-save="true"
      :allow-reset="true"
      @reset="resetAll"
      :saving="saving"
      @save="save"
    >
    <ArkTechPanel title="CPU / 内存" code="PERF-01">
      <div class="form-row"><label>CPU 核心数</label><el-input-number v-model="s().cpuCount" :min="0" :max="128" size="small" controls-position="right"/><p class="form-hint">0 = 自动检测（不传 -cpuCount）。</p></div>
      <div class="form-row"><label>额外线程掩码（-exThreads）</label><el-select v-model="exThreads" size="small"><el-option :value="0" label="自动（不传参）"/><el-option :value="1" label="1（文件操作）"/><el-option :value="3" label="3（文件 + 贴图）"/><el-option :value="5" label="5（文件 + 几何）"/><el-option :value="7" label="7（全部：文件 + 贴图 + 几何）"/></el-select><p class="form-hint">0 = 自动；为位掩码而非数量，仅支持 1/3/5/7（1=文件、2=贴图、4=几何，7=全部）。</p></div>
      <div class="form-row"><label>最大内存（MB）</label><el-input-number v-model="s().maxMem" :min="0" :max="65536" size="small" controls-position="right"/><p class="form-hint">0 = 不限制（64 位服务端建议保持 0）。</p></div>
      <div class="form-row"><label>服务端帧率上限（FPS）</label><el-input-number v-model="s().limitFps" :min="1" :max="1000" size="small" controls-position="right"/></div>
    </ArkTechPanel>
    <ArkTechPanel title="视距与地形（Profile）" code="PERF-02">
      <div class="form-row"><label>视距（米）</label><el-input-number v-model="s().viewDistance" :min="200" :max="10000" :step="100" size="small" controls-position="right"/></div>
      <div class="form-row"><label>地形网格精度（TerrainGrid）</label><el-input-number v-model="s().terrainGrid" :min="1" :max="50" size="small" controls-position="right"/><p class="form-hint">数值越大精度越低、性能越好：50=无草，25=低（默认），12.5=中，6.25=高，3.125=极高。</p></div>
    </ArkTechPanel>
    <ArkTechPanel title="高级">
      <div class="form-row">
          <el-checkbox v-model="s().enableHT" size="small">超线程（-enableHT）</el-checkbox>
          <ParamHint path="startup.enableHT" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="s().hugepages" size="small">大页内存（-hugepages）</el-checkbox>
          <ParamHint path="startup.hugepages" note="需系统授予「锁定内存页」权限。" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="s().loadMissionToMemory" size="small">地图任务预加载</el-checkbox>
          <ParamHint path="startup.loadMissionToMemory" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="s().disableServerThread" size="small">禁用服务端线程</el-checkbox>
          <ParamHint path="startup.disableServerThread" note="仅排障用；关闭独立服务端消息线程通常会导致性能下降。" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="s().logObjectNotFound" size="small">记录缺失对象日志（LogObjectNotFound）</el-checkbox>
          <ParamHint path="startup.logObjectNotFound" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="s().skipDescriptionParsing" size="small">跳过 description.ext 解析</el-checkbox>
          <ParamHint path="startup.skipDescriptionParsing" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="s().ignoreMissionLoadErrors" size="small">忽略地图任务加载错误</el-checkbox>
          <ParamHint path="startup.ignoreMissionLoadErrors" />
        </div>
      <div class="form-row"><label>消息队列阈值（字节）</label><el-input-number v-model="s().queueSizeLogG" :min="0" :max="99999999" size="small" controls-position="right"/></div>
    </ArkTechPanel>
    </SettingsViewLayout>
  </ConsolePageLayout>
</template>

<style scoped>
.form-row label { width: 180px; }
</style>
