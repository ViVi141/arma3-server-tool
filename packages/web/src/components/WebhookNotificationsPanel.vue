<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  createClient,
  type WebhookChannel,
  type WebhookDelivery,
  type WebhookKind,
  type WebhookSettings,
} from "@a3st/api-client";
import { useConnectionsStore } from "@/stores/connections";

const props = defineProps<{ connectionId: string }>();

const KIND_LABELS: Record<WebhookKind, string> = {
  generic: "通用 JSON",
  discord: "Discord",
  telegram: "Telegram",
  wecom: "企业微信群机器人",
};
const SECRET_HINTS: Record<WebhookKind, string> = {
  generic: "Webhook URL（https）",
  discord: "Discord Webhook URL",
  telegram: "Bot Token（形如 123456:ABC...）",
  wecom: "群机器人 Webhook URL",
};

const connections = useConnectionsStore();
const connection = computed(() =>
  connections.connections.find((item) => item.id === props.connectionId)
);
const context = computed(() =>
  JSON.stringify([props.connectionId, connection.value?.baseUrl, connection.value?.token])
);
const client = () =>
  connection.value ? createClient(connection.value.baseUrl, connection.value.token) : null;

const enabled = ref(false);
const channels = ref<WebhookChannel[]>([]);
const secretConfigured = ref<Record<string, boolean>>({});
const secretEnvNames = ref<Record<string, string>>({});
const deliveries = ref<WebhookDelivery[]>([]);
const baseline = ref("");
const ready = ref(false);
const busy = ref(false);
const settingsError = ref("");
const deliveryError = ref("");
let generation = 0;
let disposed = false;
let poll: ReturnType<typeof setInterval> | undefined;

const current = (id: number) => !disposed && id === generation;
const form = (): WebhookSettings => ({
  enabled: enabled.value,
  channels: channels.value.map((channel) => ({
    name: channel.name.trim(),
    kind: channel.kind,
    chatId: channel.kind === "telegram" ? channel.chatId.trim() : "",
  })),
});
const dirty = computed(() => ready.value && JSON.stringify(form()) !== baseline.value);
const date = (value: string | null) => (value ? new Date(value).toLocaleString() : "—");
const errorText = (response: { error: string | null; data: unknown }) => {
  const data = response.data as { message?: string } | null;
  return data?.message || response.error || "请求失败";
};
const stateText = (row: WebhookDelivery) => {
  if (row.state === "sent") {
    return "对端已接受";
  }
  if (row.state === "failed") {
    return "重试耗尽";
  }
  return enabled.value || row.notificationKind === "test" ? "等待发送 / 重试" : "已暂停";
};

function applySettings(data: WebhookSettings & {
  secretConfigured: Record<string, boolean>;
  secretEnvNames: Record<string, string>;
}) {
  enabled.value = data.enabled;
  channels.value = data.channels.map((channel) => ({ ...channel }));
  secretConfigured.value = data.secretConfigured;
  secretEnvNames.value = data.secretEnvNames;
  baseline.value = JSON.stringify(form());
  ready.value = true;
}

async function loadSettings() {
  const api = client();
  if (!api) {
    return;
  }
  const id = generation;
  try {
    const result = await api.getWebhookSettings();
    if (!current(id)) {
      return;
    }
    if (!result.success) {
      throw new Error(errorText(result));
    }
    applySettings(result.data);
    settingsError.value = "";
  } catch {
    if (current(id)) {
      settingsError.value = "Webhook 设置读取失败，需要管理 Token";
    }
  }
}

async function refreshDeliveries() {
  const api = client();
  if (!api) {
    return;
  }
  const id = generation;
  try {
    const result = await api.webhookDeliveries();
    if (!current(id)) {
      return;
    }
    if (!result.success) {
      throw new Error(errorText(result));
    }
    deliveries.value = result.data;
    deliveryError.value = "";
  } catch {
    if (current(id)) {
      deliveryError.value = "发送记录查询失败（需要管理 Token），不能据此判断发送成功";
    }
  }
}

function addChannel() {
  channels.value.push({ name: "", kind: "generic", chatId: "" });
}

function removeChannel(index: number) {
  channels.value.splice(index, 1);
}

async function save() {
  const api = client();
  if (!api || busy.value) {
    return;
  }
  const id = generation;
  busy.value = true;
  try {
    const submitted = form();
    const result = await api.saveWebhookSettings(submitted);
    if (!current(id)) {
      return;
    }
    if (!result.success) {
      throw new Error(errorText(result));
    }
    applySettings(result.data);
    settingsError.value = "";
    ElMessage.success("Webhook 设置已保存，仅影响当前主机，不会重启服务器");
  } catch (error) {
    if (current(id)) {
      settingsError.value = error instanceof Error ? error.message : "保存失败";
    }
  } finally {
    if (current(id)) {
      busy.value = false;
    }
  }
}

async function test(channel?: string) {
  const api = client();
  if (!api || busy.value || dirty.value) {
    return;
  }
  const id = generation;
  busy.value = true;
  try {
    await ElMessageBox.confirm(
      channel ? `将向通道 ${channel} 发送测试消息，确认？` : "将向所有已保存的通道发送测试消息，确认？",
      "发送测试消息",
      { confirmButtonText: "发送", cancelButtonText: "取消" }
    );
    if (!current(id)) {
      return;
    }
    const result = await api.testWebhook(channel);
    if (!current(id)) {
      return;
    }
    if (!result.success) {
      throw new Error(errorText(result));
    }
    ElMessage.success("测试消息已加入队列，请在发送记录中确认结果");
    await refreshDeliveries();
  } catch (error) {
    if (current(id) && error !== "cancel" && error !== "close") {
      settingsError.value = error instanceof Error ? error.message : "测试请求失败";
    }
  } finally {
    if (current(id)) {
      busy.value = false;
    }
  }
}

watch(
  context,
  () => {
    generation++;
    ready.value = false;
    busy.value = false;
    settingsError.value = "";
    deliveryError.value = "";
    deliveries.value = [];
    void loadSettings();
    void refreshDeliveries();
  },
  { immediate: true }
);
onMounted(() => {
  poll = setInterval(() => {
    void refreshDeliveries();
  }, 30000);
});
onUnmounted(() => {
  disposed = true;
  generation++;
  clearInterval(poll);
});
</script>

<template>
  <el-card shadow="never" data-testid="webhook-panel">
    <template #header><h2>Webhook 通知 · 主机级设置</h2></template>
    <p>
      与 Email 并行，同样只发送“需人工介入”和“故障恢复”。支持通用 JSON、Discord、Telegram、企业微信群机器人。
      Webhook URL / Bot Token 本身是秘密，只通过服务端环境变量提供，不保存到数据库，也不会发送到浏览器。
    </p>
    <el-alert v-if="settingsError" :title="settingsError" type="error" :closable="false" />
    <el-form v-if="ready" label-position="top" :disabled="busy" @submit.prevent="save">
      <el-checkbox v-model="enabled">启用自动 Webhook 通知</el-checkbox>
      <div v-for="(channel, index) in channels" :key="index" class="channel-row">
        <el-form-item label="通道名">
          <el-input v-model="channel.name" aria-label="通道名" placeholder="如 ops-discord" />
        </el-form-item>
        <el-form-item label="类型">
          <el-select v-model="channel.kind" aria-label="通道类型">
            <el-option v-for="(label, kind) in KIND_LABELS" :key="kind" :value="kind" :label="label" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="channel.kind === 'telegram'" label="Chat ID">
          <el-input v-model="channel.chatId" aria-label="Telegram Chat ID" placeholder="-100123456789 或 @频道名" />
        </el-form-item>
        <div class="channel-actions">
          <el-button size="small" :disabled="dirty || busy || !channel.name" @click="test(channel.name)">测试</el-button>
          <el-button size="small" type="danger" plain @click="removeChannel(index)">删除</el-button>
        </div>
        <p class="channel-secret">
          <template v-if="secretEnvNames[channel.name.trim()]">
            服务端环境变量 <code>{{ secretEnvNames[channel.name.trim()] }}</code>（{{ SECRET_HINTS[channel.kind] }}）：
            {{ secretConfigured[channel.name.trim()] ? "已配置" : "未配置" }}
          </template>
          <template v-else>保存后将显示需要配置的环境变量名（{{ SECRET_HINTS[channel.kind] }}）。</template>
        </p>
      </div>
      <div class="toolbar">
        <el-button @click="addChannel">添加通道</el-button>
        <el-button type="primary" :loading="busy" @click="save">保存 Webhook 设置</el-button>
        <el-button :disabled="dirty || busy || channels.length === 0" @click="test()">测试所有通道</el-button>
        <span v-if="dirty">有未保存更改，请先保存再测试</span>
      </div>
    </el-form>
    <p>
      失败在 1、5、15、60 分钟后重试，耗尽后保留失败记录。默认要求 https；仅在受信任内网接收端可在服务端设置
      <code>A3ST_WEBHOOK_ALLOW_HTTP=1</code> 允许 http。不会跟随重定向。
    </p>
    <div class="heading">
      <h3>最近 100 条发送记录</h3>
      <el-button @click="refreshDeliveries">刷新</el-button>
    </div>
    <el-alert v-if="deliveryError" :title="deliveryError" type="warning" :closable="false" />
    <el-table :data="deliveries" empty-text="暂无发送记录">
      <el-table-column label="通道" min-width="160">
        <template #default="{ row }">
          {{ row.channel }}（{{ KIND_LABELS[row.kind as WebhookKind] }}）
          <small class="block">{{ row.subject }}</small>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="130">
        <template #default="{ row }">
          {{ stateText(row) }}
          <div>尝试 {{ row.attempts }} 次</div>
        </template>
      </el-table-column>
      <el-table-column label="下次重试 / 失败原因" min-width="200">
        <template #default="{ row }">
          {{ date(row.nextAttemptAt) }}
          <div>{{ row.lastError || "—" }}</div>
        </template>
      </el-table-column>
    </el-table>
  </el-card>
</template>

<style scoped>
h2, h3 { font-size: 16px; margin: 0; }
p { margin: 10px 0; line-height: 1.6; overflow-wrap: anywhere; }
.heading, .toolbar { display: flex; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
.toolbar { justify-content: flex-start; margin: 12px 0; }
.channel-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); gap: 4px 16px; align-items: end; margin-top: 16px; padding: 12px; border: 1px solid var(--el-border-color-light); border-radius: 6px; }
.channel-actions { display: flex; gap: 8px; margin-bottom: 18px; }
.channel-secret { grid-column: 1 / -1; margin: 0; }
.block { display: block; }
code, small { overflow-wrap: anywhere; }
.el-table { margin: 12px 0; }
</style>
