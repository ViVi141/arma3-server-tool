<script setup lang="ts">
import { computed } from "vue";
import ConsolePageLayout from "@/components/ConsolePageLayout.vue";
import SettingsViewLayout from "@/components/console/SettingsViewLayout.vue";
import ArkTechPanel from "@/components/console/ArkTechPanel.vue";
import { useSettingsPage } from "@/composables/useSettingsPage";

const props = defineProps<{ connectionId: string; serverUuid: string }>();
const { cfg, loading, saving, save, resetAll } = useSettingsPage(
  () => props.serverUuid,
  "难度",
  () => ({ basic: b() }),
  {
    basic: [
      "groupIndicators", "friendlyTags", "enemyTags", "detectedMines",
      "commands", "waypoints", "weaponInfo", "stanceIndicator", "tacticalPing",
      "thirdPerson", "staminaBar", "weaponCrosshair", "visionAid", "cameraShake",
      "scoreTable", "deathMessages", "vonId", "mapContent", "mapContentFriendly",
      "mapContentEnemy", "mapContentMines", "reducedDamage", "autoReport",
      "multipleSaves", "skillAi", "precisionAi",
    ],
  }
);
const b = () => (cfg.value.basic ?? {}) as Record<string, unknown>;
const tri0 = (a: string[]) => a.map((s, i) => ({ value: i + "", label: s }));

function normalizeThirdPerson(value: unknown): number {
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  const n = Number(value ?? 0);
  if (n === 1 || n === 2) {
    return n;
  }
  return 0;
}

const thirdPerson = computed({
  get: () => normalizeThirdPerson(b().thirdPerson),
  set: (value: number) => {
    b().thirdPerson = value;
  },
});

function normalizeTacticalPing(value: unknown): number {
  const n = Number(value ?? 0);
  if (n === 1 || n === 2 || n === 3) {
    return n;
  }
  return 0;
}

const tacticalPing = computed({
  get: () => normalizeTacticalPing(b().tacticalPing),
  set: (value: number) => {
    b().tacticalPing = value;
  },
});
</script>

<template>
  <ConsolePageLayout v-loading="loading" :padded="false">
    <SettingsViewLayout
      kicker="CONFIG / 05 · DIFF"
      title="难度"
      hint="写入 *.Arma3Profile 的 CustomDifficulty 选项；需在「地图任务」将任务难度或强制难度设为「自定义（Custom）」后生效。"
      :show-save="true"
      :allow-reset="true"
      @reset="resetAll"
      :saving="saving"
      @save="save"
    >
    <ArkTechPanel title="界面显示（从不 / 有限距离 / 始终）" code="DIFF-01">
      <div class="form-row"><label>小队指示器</label><el-select v-model="b().groupIndicators" size="small"><el-option v-for="o in tri0(['从不','有限距离','始终'])" :key="o.value" :value="o.value" :label="o.label"/></el-select><ParamHint path="basic.groupIndicators" /></div>
      <div class="form-row"><label>友军标签</label><el-select v-model="b().friendlyTags" size="small"><el-option v-for="o in tri0(['从不','有限距离','始终'])" :key="o.value" :value="o.value" :label="o.label"/></el-select><ParamHint path="basic.friendlyTags" /></div>
      <div class="form-row"><label>敌军标签</label><el-select v-model="b().enemyTags" size="small"><el-option v-for="o in tri0(['从不','有限距离','始终'])" :key="o.value" :value="o.value" :label="o.label"/></el-select><ParamHint path="basic.enemyTags" /></div>
      <div class="form-row"><label>已发现地雷</label><el-select v-model="b().detectedMines" size="small"><el-option v-for="o in tri0(['从不','有限距离','始终'])" :key="o.value" :value="o.value" :label="o.label"/></el-select><ParamHint path="basic.detectedMines" /></div>
    </ArkTechPanel>
    <ArkTechPanel title="界面显示（从不 / 渐隐 / 始终）" code="DIFF-02">
      <div class="form-row"><label>小队指令提示</label><el-select v-model="b().commands" size="small"><el-option v-for="o in tri0(['从不','渐隐','始终'])" :key="o.value" :value="o.value" :label="o.label"/></el-select><ParamHint path="basic.commands" note="控制小队长战术指令（移动/攻击目标等）的 HUD 显示方式。" /></div>
      <div class="form-row"><label>航点</label><el-select v-model="b().waypoints" size="small"><el-option v-for="o in tri0(['从不','渐隐','始终'])" :key="o.value" :value="o.value" :label="o.label"/></el-select><ParamHint path="basic.waypoints" /></div>
      <div class="form-row"><label>武器信息</label><el-select v-model="b().weaponInfo" size="small"><el-option v-for="o in tri0(['从不','渐隐','始终'])" :key="o.value" :value="o.value" :label="o.label"/></el-select><ParamHint path="basic.weaponInfo" /></div>
      <div class="form-row"><label>姿态指示器</label><el-select v-model="b().stanceIndicator" size="small"><el-option v-for="o in tri0(['从不','渐隐','始终'])" :key="o.value" :value="o.value" :label="o.label"/></el-select><ParamHint path="basic.stanceIndicator" /></div>
    </ArkTechPanel>
    <ArkTechPanel title="视角与开关">
      <div class="form-row">
        <label>第三人称视角</label>
        <el-select v-model="thirdPerson" size="small">
          <el-option :value="0" label="禁用（仅第一人称）" />
          <el-option :value="1" label="允许（步兵与载具）" />
          <el-option :value="2" label="仅载具" />
        </el-select>
        <ParamHint
          path="basic.thirdPerson"
          note="0 = 禁用（仅第一人称）；1 = 启用；2 = 仅载具内允许。"
        />
      </div>
      <div class="form-row">
        <label>战术标记</label>
        <el-select v-model="tacticalPing" size="small">
          <el-option :value="0" label="禁用" />
          <el-option :value="1" label="仅 3D 视野" />
          <el-option :value="2" label="仅地图" />
          <el-option :value="3" label="3D 与地图同时显示" />
        </el-select>
        <ParamHint
          path="basic.tacticalPing"
          note="0 = 禁用；1 = 仅 3D 视野；2 = 仅地图；3 = 3D 与地图同时显示。"
        />
      </div>
      <div class="form-row">
          <el-checkbox v-model="b().staminaBar" size="small">体力条</el-checkbox>
          <ParamHint path="basic.staminaBar" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="b().weaponCrosshair" size="small">准星</el-checkbox>
          <ParamHint path="basic.weaponCrosshair" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="b().visionAid" size="small">目标方向视觉辅助</el-checkbox>
          <ParamHint path="basic.visionAid" note="在屏幕边缘提示已发现目标的方向（visionAid）。" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="b().cameraShake" size="small">镜头震动</el-checkbox>
          <ParamHint path="basic.cameraShake" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="b().scoreTable" size="small">计分板（P 键）</el-checkbox>
          <ParamHint path="basic.scoreTable" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="b().deathMessages" size="small">击杀与阵亡播报</el-checkbox>
          <ParamHint path="basic.deathMessages" note="在聊天栏公屏显示玩家击杀与阵亡消息（deathMessages）。" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="b().vonId" size="small">显示语音发言者名称</el-checkbox>
          <ParamHint path="basic.vonId" note="玩家使用游戏内语音发言时在屏幕显示其昵称（vonID）。" />
        </div>
    </ArkTechPanel>
    <ArkTechPanel title="地图内容" code="DIFF-03">
      <div class="form-row">
          <el-checkbox v-model="b().mapContent" size="small">扩展地图信息（旧版兼容）</el-checkbox>
          <ParamHint path="basic.mapContent" note="旧版综合地图标记开关；新版 Arma 3 主要由下方三项分别控制。" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="b().mapContentFriendly" size="small">地图显示友军</el-checkbox>
          <ParamHint path="basic.mapContentFriendly" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="b().mapContentEnemy" size="small">地图显示已发现敌军</el-checkbox>
          <ParamHint path="basic.mapContentEnemy" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="b().mapContentMines" size="small">地图显示已发现地雷</el-checkbox>
          <ParamHint path="basic.mapContentMines" />
        </div>
    </ArkTechPanel>
    <ArkTechPanel title="AI / 其他">
      <div class="form-row">
          <el-checkbox v-model="b().reducedDamage" size="small">降低玩家所受伤害</el-checkbox>
          <ParamHint path="basic.reducedDamage" note="开启后玩家承受的伤害降低（reducedDamage）。" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="b().autoReport" size="small">发现敌人自动报点</el-checkbox>
          <ParamHint path="basic.autoReport" note="看到敌军时角色自动向小队无线电报点（autoReport）。" />
        </div>
      <div class="form-row">
          <el-checkbox v-model="b().multipleSaves" size="small">允许无限次存档</el-checkbox>
          <ParamHint path="basic.multipleSaves" note="关闭时仅保留单个存档位并覆盖旧档（multipleSaves）。" />
        </div>
      <div class="form-row"><label>AI 技能</label><el-input-number v-model="b().skillAi" :min="0" :max="1" :step="0.1" size="small" controls-position="right"/><ParamHint path="basic.skillAi" note="0~1，影响 AI 战术意识与协同能力。" /></div>
      <div class="form-row"><label>AI 精度</label><el-input-number v-model="b().precisionAi" :min="0" :max="1" :step="0.1" size="small" controls-position="right"/><ParamHint path="basic.precisionAi" note="0~1，影响 AI 瞄准精度与命中率。" /></div>
    </ArkTechPanel>
    </SettingsViewLayout>
  </ConsolePageLayout>
</template>

<style scoped>
.form-row label { width: 110px; }
</style>
