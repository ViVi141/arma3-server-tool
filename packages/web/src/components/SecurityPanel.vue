<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { createClient, type AuditEntry, type PostureFinding, type PostureLevel } from "@a3st/api-client";
import { useConnectionsStore } from "@/stores/connections";

const props = defineProps<{ connectionId: string }>();

const LEVEL_TYPE: Record<PostureLevel, "success" | "info" | "warning" | "danger"> = {
  ok: "success",
  info: "info",
  warn: "warning",
  critical: "danger",
};
const LEVEL_LABEL: Record<PostureLevel, string> = {
  ok: "正常",
  info: "提示",
  warn: "警告",
  critical: "严重",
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

const findings = ref<PostureFinding[]>([]);
const entries = ref<AuditEntry[]>([]);
const postureError = ref("");
const auditError = ref("");
const loading = ref(false);
let generation = 0;
let disposed = false;
let poll: ReturnType<typeof setInterval> | undefined;

const current = (id: number) => !disposed && id === generation;
const date = (value: string) => new Date(value).toLocaleString();

async function refresh() {
  const api = client();
  if (!api || loading.value) {
    return;
  }
  const id = generation;
  loading.value = true;
  try {
    const [posture, audit] = await Promise.all([api.securityPosture(), api.auditLog(100)]);
    if (!current(id)) {
      return;
    }
    if (posture.success) {
      findings.value = posture.data.findings;
      postureError.value = "";
    } else {
      postureError.value = "安全自检读取失败，需要管理 Token";
    }
    if (audit.success) {
      entries.value = audit.data.items;
      auditError.value = "";
    } else {
      auditError.value = "审计日志读取失败，需要管理 Token";
    }
  } catch {
    if (current(id)) {
      postureError.value = "安全自检读取失败，需要管理 Token";
      auditError.value = "审计日志读取失败，需要管理 Token";
    }
  } finally {
    if (current(id)) {
      loading.value = false;
    }
  }
}

watch(
  context,
  () => {
    generation++;
    loading.value = false;
    findings.value = [];
    entries.value = [];
    void refresh();
  },
  { immediate: true }
);
onMounted(() => {
  poll = setInterval(() => {
    void refresh();
  }, 60000);
});
onUnmounted(() => {
  disposed = true;
  generation++;
  clearInterval(poll);
});
</script>

<template>
  <el-card shadow="never" data-testid="security-panel">
    <template #header>
      <div class="heading">
        <h2>安全自检与审计日志</h2>
        <el-button :loading="loading" @click="refresh">刷新</el-button>
      </div>
    </template>
    <p>
      自检只读取当前部署配置，不探测网络。开放到公网前请先处理“警告”和“严重”项。
      管理凭据等同于主机上的任意程序执行权限，请优先使用 VPN 或带 HTTPS 的反向代理。
    </p>
    <el-alert v-if="postureError" :title="postureError" type="error" :closable="false" />
    <ul class="findings">
      <li v-for="item in findings" :key="item.code">
        <el-tag :type="LEVEL_TYPE[item.level]">{{ LEVEL_LABEL[item.level] }}</el-tag>
        <span>{{ item.message }}</span>
      </li>
    </ul>

    <h3>最近 100 条管理审计</h3>
    <p>
      记录所有写操作、认证失败与新来源 IP；不记录请求体和凭据。新来源 IP 首次认证、认证被限流、
      服务器可执行文件被修改时，会通过已启用的 Email / Webhook 渠道告警。
    </p>
    <el-alert v-if="auditError" :title="auditError" type="warning" :closable="false" />
    <el-table :data="entries" empty-text="暂无审计记录">
      <el-table-column label="时间" width="170">
        <template #default="{ row }">{{ date(row.time) }}</template>
      </el-table-column>
      <el-table-column label="来源" min-width="140">
        <template #default="{ row }">
          {{ row.ip }}
          <small class="block">{{ row.auth }}</small>
        </template>
      </el-table-column>
      <el-table-column label="操作" min-width="260">
        <template #default="{ row }">
          <strong>{{ row.action }}</strong>
          <small v-if="row.detail" class="block">{{ row.detail }}</small>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="80" prop="status" />
    </el-table>
  </el-card>
</template>

<style scoped>
h2, h3 { font-size: 16px; margin: 0; }
h3 { margin-top: 16px; }
p { margin: 10px 0; line-height: 1.6; overflow-wrap: anywhere; }
.heading { display: flex; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
.findings { list-style: none; margin: 12px 0; padding: 0; display: grid; gap: 8px; }
.findings li { display: flex; gap: 10px; align-items: flex-start; line-height: 1.6; overflow-wrap: anywhere; }
.block { display: block; }
small { overflow-wrap: anywhere; }
.el-table { margin: 12px 0; }
</style>
