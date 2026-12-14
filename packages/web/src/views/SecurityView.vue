<script setup lang="ts">
import ConsolePageLayout from "@/components/ConsolePageLayout.vue";
import SettingsViewLayout from "@/components/console/SettingsViewLayout.vue";
import ArkTechPanel from "@/components/console/ArkTechPanel.vue";
import { useSettingsPage } from "@/composables/useSettingsPage";

const props = defineProps<{ connectionId: string; serverUuid: string }>();
const { cfg, loading, saving, save, resetAll } = useSettingsPage(
  () => props.serverUuid,
  "安全",
  () => ({ basic: b(), battleye: be() }),
  {
    basic: [
      "battlEye", "verifySignatures", "kickDuplicate", "allowedFilePatching",
      "filePatchingExceptions", "serverCommandPassword", "admins", "doubleIdDetected",
      "onUserConnected", "onUserDisconnected", "onUserKicked", "regularCheck",
      "onHackedData", "onDifferentData", "onUnsignedData", "allowedLoadFile",
      "allowedPreprocess", "allowedHtmlLoad", "allowedHtmlUri",
      "maxCreateVehicleCount", "maxCreateVehicleSeconds", "maxSetPosCount", "maxSetPosSeconds",
    ],
    battleye: ["beMaxPing", "rconPassword", "rconPort", "rconHost"],
  }
);
const b = () => (cfg.value.basic ?? {}) as Record<string, unknown>;
const be = () => (cfg.value.battleye ?? {}) as Record<string, unknown>;
</script>

<template>
  <ConsolePageLayout v-loading="loading" :padded="false">
    <SettingsViewLayout
      kicker="CONFIG / 05 · SEC"
      title="安全"
      :show-save="true"
      :allow-reset="true"
      @reset="resetAll"
      :saving="saving"
      @save="save"
    >
    <ArkTechPanel title="BattlEye" code="SEC-01">
      <div class="form-row">
          <el-checkbox v-model="b().battlEye" size="small">BattlEye 反作弊</el-checkbox>
          <ParamHint path="basic.battlEye" />
        </div>
      <div class="form-row"><label>签名验证</label><el-select v-model="b().verifySignatures" size="small"><el-option :value="0" label="关闭（不验证签名）"/><el-option :value="1" label="兼容旧版（v1/v2，已废弃）"/><el-option :value="2" label="严格验证 v2 签名（推荐）"/></el-select><ParamHint path="basic.verifySignatures" /></div>
      <div class="form-row">
          <el-checkbox v-model="b().kickDuplicate" size="small">踢出重复玩家 ID（kickDuplicate）</el-checkbox>
          <ParamHint path="basic.kickDuplicate" note="同一玩家 ID 重复连接时自动踢出。" />
        </div>
      <div class="form-row"><label>允许文件修补</label><el-select v-model="b().allowedFilePatching" size="small"><el-option :value="0" label="禁止所有人"/><el-option :value="1" label="仅允许无头客户端（HC）"/><el-option :value="2" label="允许所有人（玩家与 HC）"/></el-select><ParamHint path="basic.allowedFilePatching" /></div>
      <div class="form-row"><label>文件修补例外</label><el-input v-model="b().filePatchingExceptions" placeholder="逗号分隔的 Steam64 ID" size="small"/></div>
      <div class="form-row"><label>BE 最大延迟（ms）</label><el-input-number v-model="be().beMaxPing" :min="0" :max="500" size="small" controls-position="right"/><ParamHint path="battleye.beMaxPing" note="写入 BEServer.cfg 的 MaxPing；0 表示不限制，大于 0 时高延迟会被 BattlEye 踢出。" /></div>
    </ArkTechPanel>
    <ArkTechPanel title="密码 / 管理员" code="SEC-02">
      <div class="form-row"><label>脚本命令密码（serverCommandPassword）</label><el-input v-model="b().serverCommandPassword" type="password" show-password size="small"/></div>
      <div class="form-row"><label>管理员 Steam64 ID</label><el-input v-model="b().admins" type="textarea" :rows="2" placeholder="每行或逗号分隔的 Steam64 ID" size="small"/></div>
      <div class="form-row"><label>重复 ID 检测回调</label><el-input v-model="b().doubleIdDetected" placeholder="例如：kick (_this select 0)" size="small"/></div>
    </ArkTechPanel>
    <ArkTechPanel title="RCon">
      <div class="form-row"><label>RCon 密码</label><el-input v-model="be().rconPassword" type="password" show-password size="small"/></div>
      <div class="form-row"><label>RCon 端口</label><el-input-number v-model="be().rconPort" :min="1024" :max="65535" size="small" controls-position="right"/><span style="font-size:11px;color:var(--el-text-color-secondary);margin-left:6px">须避开游戏端口及 +1/+2/+4（如 2302 推荐 2305），冲突时写入会自动改用 +3</span></div>
      <div class="form-row"><label>RCon 连接地址</label><el-input v-model="be().rconHost" size="small"/><span style="font-size:11px;color:var(--el-text-color-secondary);margin-left:6px">本工具连接用（通常 127.0.0.1，不写入 BEServer.cfg）</span></div>
    </ArkTechPanel>
    <ArkTechPanel title="事件回调" code="SEC-03">
      <div class="form-row"><label>玩家进入</label><el-input v-model="b().onUserConnected" placeholder="留空不执行；示例：kick (_this select 0)" size="small"/></div>
      <div class="form-row"><label>玩家离开</label><el-input v-model="b().onUserDisconnected" placeholder="留空不执行；示例：kick (_this select 0)" size="small"/></div>
      <div class="form-row"><label>玩家被踢</label><el-input v-model="b().onUserKicked" placeholder="留空不执行；示例：kick (_this select 0)" size="small"/></div>
      <div class="form-row"><label>定时检查</label><el-input v-model="b().regularCheck" placeholder="留空按默认检查，或填 {}" size="small"/></div>
      <div class="form-row"><label>篡改数据</label><el-input v-model="b().onHackedData" placeholder="留空不执行；示例：kick (_this select 0)" size="small"/></div>
      <div class="form-row"><label>数据不一致</label><el-input v-model="b().onDifferentData" placeholder="留空不执行；示例：kick (_this select 0)" size="small"/></div>
      <div class="form-row"><label>未签名数据</label><el-input v-model="b().onUnsignedData" placeholder="留空不执行；示例：kick (_this select 0)" size="small"/></div>
    </ArkTechPanel>
    <ArkTechPanel title="文件安全">
      <div class="form-row"><label>允许加载文件</label><el-input v-model="b().allowedLoadFile" placeholder="逗号分隔扩展名，留空使用官方默认" size="small"/></div>
      <div class="form-row"><label>允许预处理</label><el-input v-model="b().allowedPreprocess" placeholder="逗号分隔扩展名，留空使用官方默认" size="small"/></div>
      <div class="form-row"><label>允许 HTML 加载</label><el-input v-model="b().allowedHtmlLoad" placeholder="逗号分隔扩展名，留空使用官方默认" size="small"/></div>
      <div class="form-row"><label>允许 HTML URI</label><el-input v-model="b().allowedHtmlUri" placeholder="逗号或换行分隔允许的 URL 前缀，留空不限制" size="small"/></div>
    </ArkTechPanel>
    <ArkTechPanel title="BattlEye 防刷限制（BEServer.cfg）" code="SEC-04">
      <p class="form-hint">数量与时间窗口均大于 0 时生效（0 表示不限制）。</p>
      <div class="form-row"><label>载具创建上限（次）</label><el-input-number v-model="b().maxCreateVehicleCount" :min="0" :max="1000" size="small" controls-position="right"/></div>
      <div class="form-row"><label>载具统计窗口（秒）</label><el-input-number v-model="b().maxCreateVehicleSeconds" :min="0" :max="999" size="small" controls-position="right"/></div>
      <div class="form-row"><label>位置传送上限（SetPos，次）</label><el-input-number v-model="b().maxSetPosCount" :min="0" :max="1000" size="small" controls-position="right"/></div>
      <div class="form-row"><label>SetPos 统计窗口（秒）</label><el-input-number v-model="b().maxSetPosSeconds" :min="0" :max="999" size="small" controls-position="right"/></div>
    </ArkTechPanel>
    </SettingsViewLayout>
  </ConsolePageLayout>
</template>

<style scoped>
.form-row label { width: 120px; }
</style>
