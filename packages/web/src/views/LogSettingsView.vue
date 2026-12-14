<script setup lang="ts">
import ConsolePageLayout from "@/components/ConsolePageLayout.vue";
import SettingsViewLayout from "@/components/console/SettingsViewLayout.vue";
import ArkTechPanel from "@/components/console/ArkTechPanel.vue";
import { useSettingsPage } from "@/composables/useSettingsPage";

const props = defineProps<{ connectionId: string; serverUuid: string }>();
const { cfg, loading, saving, save, resetAll } = useSettingsPage(
  () => props.serverUuid,
  "日志",
  () => ({ basic: b() }),
  {
    basic: ["noLogs", "netLog", "logFile", "timeStampFormat", "callExtReportLimit"],
  }
);
const b = () => (cfg.value.basic ?? {}) as Record<string, unknown>;
</script>

<template>
  <ConsolePageLayout v-loading="loading" :padded="false">
    <SettingsViewLayout
      kicker="CONFIG / 05 · LOG"
      title="日志选项"
      :show-save="true"
      :allow-reset="true"
      @reset="resetAll"
      :saving="saving"
      @save="save"
    >
    <ArkTechPanel title="日志选项" code="LOG-01">
      <div class="form-row">
          <el-checkbox v-model="b().noLogs" size="small">禁用 RPT 日志（-noLogs）</el-checkbox>
          <ParamHint path="basic.noLogs" note="勾选后不再生成 .rpt 文件；注意：开启后将无法查看 RPT 且独立健康心跳会失效。" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="b().netLog" size="small">网络调试日志（-netlog）</el-checkbox>
          <ParamHint path="basic.netLog" note="仅排查网络问题时开启，会产生较大日志。" />
        </div>
      <div class="form-row"><label>控制台日志文件（logFile）</label><el-input v-model="b().logFile" placeholder="server_console.log" size="small"/><ParamHint path="basic.logFile" note="记录控制台与聊天输出（非 RPT）；留空默认 server_console.log。" /></div>
      <div class="form-row"><label>时间戳格式</label><el-select v-model="b().timeStampFormat" size="small"><el-option :value="0" label="无"/><el-option :value="1" label="简短"/><el-option :value="2" label="完整"/></el-select><ParamHint path="basic.timeStampFormat" note="控制 RPT 行首时间格式：无 / 简短（时:分:秒）/ 完整（日期+时间）。" /></div>
      <div class="form-row"><label>扩展耗时告警阈值（ms）</label><el-input-number v-model="b().callExtReportLimit" :min="1" :max="60000" size="small" controls-position="right"/><ParamHint path="basic.callExtReportLimit" note="单次 callExtension 执行超过该毫秒数时在 RPT 记录警告，不会拦截调用。" /></div>
    </ArkTechPanel>
    </SettingsViewLayout>
  </ConsolePageLayout>
</template>

<style scoped>
.form-row label { width: 120px; }
</style>
