<script setup lang="ts">
import { computed } from "vue";
import { ElMessageBox } from "element-plus";
import type { MaintenancePolicy } from "@a3st/api-client";
import ArkTechPanel from "./ArkTechPanel.vue";

const policy = defineModel<MaintenancePolicy>({ required: true });
const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const groups = [
  { key: "windows" as const, label: "维护窗口", desc: "允许自动停服更新的时段（仅限制开始时刻）" },
  { key: "protectedWindows" as const, label: "活动保护时段", desc: "禁止任何自动维护的时段（如常规活动/团战时间）" },
];
const localTimeZone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
  } catch {
    return "Asia/Shanghai";
  }
})();
const tzPresets = computed(() => {
  const list = [
    { label: `本机 (${localTimeZone})`, value: localTimeZone },
    { label: "Asia/Shanghai", value: "Asia/Shanghai" },
    { label: "UTC", value: "UTC" },
  ];
  const seen = new Set<string>();
  return list.filter((item) => {
    if (seen.has(item.value)) return false;
    seen.add(item.value);
    return true;
  });
});

// 旧版本升级后的配置可能不是数组；模板一律经此访问，避免渲染期抛错。
function list(key: "windows" | "protectedWindows") {
  return Array.isArray(policy.value[key]) ? policy.value[key] : [];
}
/** 不可勾选时必须说明差哪一项，否则用户只看到一个灰掉的开关。 */
const occupiedReason = computed(() => {
  if (policy.value.template !== "idle_first") return "仅在「常驻服：空闲优先」模板下可用";
  if (!list("windows").length) return "先添加至少一个维护窗口";
  if (!policy.value.windowConfirmed) return "先勾选「已核对星期、实际时区及窗口」";
  return "";
});
const needsWindowConfirm = computed(
  () => policy.value.enabled && policy.value.template !== "check_only" && !policy.value.windowConfirmed
);

function changedWindow() {
  policy.value.windowConfirmed = false;
  policy.value.allowOccupied = false;
  policy.value.occupiedConfirmed = false;
}
function changedTemplate() {
  if (policy.value.template !== "idle_first") {
    policy.value.allowOccupied = false;
    policy.value.occupiedConfirmed = false;
  }
}
function setTimeZone(tz: string) {
  if (policy.value.timeZone === tz) return;
  policy.value.timeZone = tz;
  changedWindow();
}
function setWindowDays(windowItem: MaintenancePolicy["windows"][number], days: number[]) {
  windowItem.days = [...days];
  changedWindow();
}
async function changeOccupied(enabled: string | number | boolean) {
  const current = policy.value;
  current.occupiedConfirmed = false;
  if (!enabled) { current.allowOccupied = false; return; }
  current.allowOccupied = false;
  try {
    await ElMessageBox.confirm("此选项允许更新等待超过 24 小时后，在授权维护窗口内断开在线玩家。维护前必须完成 10／5／1 分钟广播；广播失败、在线未知或进入保护时段会取消本次维护。确认授权吗？", "确认有人维护风险", { type: "warning", confirmButtonText: "确认允许断开玩家", cancelButtonText: "保持关闭" });
    if (policy.value !== current) return;
    current.allowOccupied = true; current.occupiedConfirmed = true;
  } catch { /* 保持关闭。 */ }
}
</script>

<template>
  <ArkTechPanel title="逐服维护策略" code="OPS-POLICY">
    <p class="section-intro">
      用于自动检查并安全更新本服的 Workshop 模组（支持无人检测与维护窗口，避免直接踢掉在线玩家）。不需要自动更新模组时保持关闭即可。
    </p>
    <div class="enable-row">
      <el-checkbox v-model="policy.enabled">启用本服维护策略（默认关闭）</el-checkbox>
      <span v-if="!policy.enabled" class="status-muted">当前未启用，模组需在「工坊 → 模组」页手动更新</span>
    </div>

    <div v-if="policy.enabled" class="policy-body">
      <div class="form-row">
        <label>策略模板</label>
        <el-select v-model="policy.template" @change="changedTemplate">
          <el-option value="check_only" label="仅检查：不停止、不下载" />
          <el-option value="maintenance_window" label="固定维护窗口：连续无人 10 分钟" />
          <el-option value="idle_first" label="常驻服：空闲优先，超过 24 小时等授权窗口" />
        </el-select>
      </div>

      <div class="form-row">
        <label>明确时区</label>
        <div class="field-stack">
          <el-input v-model="policy.timeZone" placeholder="Asia/Shanghai 或 UTC" @input="changedWindow" />
          <div class="preset-chips">
            <el-button
              v-for="preset in tzPresets"
              :key="preset.value"
              size="small"
              text
              bg
              :type="policy.timeZone === preset.value ? 'primary' : 'default'"
              @click="setTimeZone(preset.value)"
            >
              {{ preset.label }}
            </el-button>
          </div>
        </div>
      </div>

      <section v-for="group in groups" :key="group.key" class="window-group">
        <div class="group-heading">
          <div class="group-title">
            <span class="group-label">{{ group.label }}</span>
            <span class="group-desc">{{ group.desc }}</span>
          </div>
          <el-button
            size="small"
            :disabled="list(group.key).length >= 32"
            @click="list(group.key).push({ days: [0,1,2,3,4,5,6], start: '04:00', end: '05:00' }); changedWindow()"
          >
            添加时段
          </el-button>
        </div>
        <div v-for="(windowItem, index) in list(group.key)" :key="index" class="window-row">
          <div class="days-row">
            <el-checkbox-group v-model="windowItem.days" @change="changedWindow">
              <el-checkbox v-for="(day, value) in weekdays" :key="value" :value="value">{{ day }}</el-checkbox>
            </el-checkbox-group>
            <div class="day-shortcuts">
              <el-button size="small" link @click="setWindowDays(windowItem, [0,1,2,3,4,5,6])">每天</el-button>
              <el-button size="small" link @click="setWindowDays(windowItem, [1,2,3,4,5])">工作日</el-button>
              <el-button size="small" link @click="setWindowDays(windowItem, [0,6])">周末</el-button>
            </div>
          </div>
          <div class="times">
            <el-input v-model="windowItem.start" type="time" :aria-label="`${group.label}开始`" @input="changedWindow" />
            <span>至</span>
            <el-input v-model="windowItem.end" type="time" :aria-label="`${group.label}结束`" @input="changedWindow" />
            <el-button size="small" @click="list(group.key).splice(index, 1); changedWindow()">删除时段</el-button>
          </div>
        </div>
        <p v-if="!list(group.key).length" class="hint">未设置{{ group.label }}</p>
      </section>

      <div class="confirm-box" :class="{ 'confirm-box--pending': needsWindowConfirm }">
        <el-checkbox v-model="policy.windowConfirmed">已核对星期、实际时区及窗口；04:00—05:00 仅为建议，不是默认授权</el-checkbox>
      </div>

      <div class="occupied-row">
        <el-tooltip :content="occupiedReason" :disabled="!occupiedReason || policy.allowOccupied" placement="top">
          <span class="tooltip-anchor">
            <el-checkbox :model-value="policy.allowOccupied" :disabled="Boolean(occupiedReason)" @change="changeOccupied">单独允许：超过 24 小时后，窗口内有人维护（会断开玩家）</el-checkbox>
          </span>
        </el-tooltip>
      </div>

      <div class="form-row">
        <label>预计停服预算（分钟）</label>
        <el-input-number v-model="policy.expectedDurationMinutes" :min="1" :max="1440" />
      </div>

      <p class="hint">修改保存后生效，不会立即重启实例；自动维护仅在「维护窗口内」且「不在活动保护时段内」时才会执行。</p>
      <el-collapse class="rules">
        <el-collapse-item title="完整规则说明" name="rules">
          <p class="hint">时段按开始日计算，支持跨午夜；所有模板均受活动保护时段约束。共享物理目录必须同时满足所有关联实例的策略。窗口仅限定开始时刻，下载耗时计入停服，超预算告警不会打断恢复。</p>
          <p class="hint">原本关闭的实例不会在维护结束后被顺便启动。</p>
        </el-collapse-item>
      </el-collapse>
    </div>
  </ArkTechPanel>
</template>

<style scoped>
.section-intro { font-size: 12px; color: var(--el-text-color-secondary); margin: 0 0 10px; line-height: 1.6; }
.enable-row { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
.status-muted { font-size: 12px; color: var(--el-text-color-secondary); }
.policy-body { margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--el-border-color-lighter); }
.form-row { display: flex; align-items: flex-start; gap: 12px; margin: 12px 0; }
.form-row label { width: 145px; flex-shrink: 0; font-size: 12px; line-height: 32px; }
.form-row .el-select, .form-row .el-input { max-width: 560px; }
.field-stack { flex: 1; max-width: 560px; display: flex; flex-direction: column; gap: 6px; }
.preset-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.window-group { margin: 12px 0; border: 1px solid var(--el-border-color); padding: 10px 12px; border-radius: 4px; }
.group-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.group-title { display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px; }
.group-label { font-size: 13px; font-weight: 600; }
.group-desc { font-size: 11px; color: var(--el-text-color-secondary); }
.window-row { padding-top: 10px; margin-top: 8px; border-top: 1px dashed var(--el-border-color-lighter); }
.days-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-bottom: 6px; }
.day-shortcuts { display: flex; gap: 4px; }
.times { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.times .el-input { width: 140px; }
.confirm-box { margin: 10px 0 6px; padding: 6px 10px; border-radius: 4px; transition: background-color 0.2s; }
.confirm-box--pending { background: var(--el-color-warning-light-9); border: 1px solid var(--el-color-warning-light-5); }
.occupied-row { margin: 6px 0; padding: 0 10px; }
.hint { font-size: 12px; color: var(--el-text-color-secondary); line-height: 1.7; margin: 4px 0; }
.tooltip-anchor { display: inline-flex; }
.rules { margin-top: 6px; border: none; }
.rules :deep(.el-collapse-item__header), .rules :deep(.el-collapse-item__wrap) { background: transparent; }
</style>
