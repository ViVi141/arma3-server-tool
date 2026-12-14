<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import { createClient } from "@a3st/api-client";
import { UI_COPY } from "@/constants/uiCopy";
import {
  SAME_ORIGIN_CONNECTION_ID,
  useConnectionsStore,
  type SavedConnection,
} from "@/stores/connections";

const store = useConnectionsStore();
const router = useRouter();
const isMobile = import.meta.env.VITE_APP_MODE === "mobile";
let addDialogWidth = "400px";
let addFormLabelPosition: "left" | "top" = "left";
let addFormLabelWidth: string | undefined = "72px";
let addUrlPlaceholder = "http://127.0.0.1:19580";
if (isMobile) {
  addDialogWidth = "92vw";
  addFormLabelPosition = "top";
  addFormLabelWidth = undefined;
  addUrlPlaceholder = "http://192.168.x.x:19580";
}

const showAdd = ref(false);
const editingId = ref<string | null>(null);
const connectingId = ref<string | null>(null);
const selectedId = ref<string | null>(null);
const addForm = ref({
  name: "",
  baseUrl: "",
  token: "",
});

const sameOriginStatus = computed(() => store.sameOriginStatus);

onMounted(() => {
  void store.syncLocalFromElectronSettings();
  void store.detectSameOriginService();
});

function connectionTag(conn: SavedConnection): string {
  if (conn.isSameOrigin || conn.id === SAME_ORIGIN_CONNECTION_ID) {
    return conn.authMode === "cookie" ? "SESSION" : "CURRENT";
  }
  if (conn.id === "local") {
    return "LOCAL";
  }
  if (/192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\./.test(conn.baseUrl)) {
    return "LAN";
  }
  return "NODE";
}

async function testConnection(
  baseUrl: string,
  token?: string
): Promise<{ ok: boolean; needsAuth?: boolean }> {
  const client = createClient(baseUrl.trim().replace(/\/+$/, ""), token);
  try {
    const res = await client.health();
    if (!res.success) {
      ElMessage.error("连接失败：服务返回异常");
      return { ok: false };
    }
    const authConfigured = Boolean((res as unknown as { authConfigured?: boolean }).authConfigured);
    const remoteEnabled = Boolean((res as unknown as { remoteAccessEnabled?: boolean }).remoteAccessEnabled);
    if (authConfigured || remoteEnabled) {
      try {
        const statusRes = await client.authStatus();
        if (statusRes.success && statusRes.data && statusRes.data.authRequired && !statusRes.data.authenticated) {
          ElMessage.error(
            statusRes.data.authConfigured
              ? "鉴权失败：请填写正确的 API Token，或使用当前页面安全会话登录"
              : "远程服务尚未配置 API_TOKEN，无法管理"
          );
          return { ok: false, needsAuth: true };
        }
      } catch {
        // 旧版服务端无 /auth/status 时回退检查
      }
    }
    return { ok: true };
  } catch (e) {
    let message = "无法连接到服务";
    if (e instanceof Error && e.message) {
      if (e.message === "Failed to fetch") {
        if (isMobile) {
          message =
            "无法连接服务。请确认已填写局域网地址（如 http://192.168.x.x:19580）与 API Token，且手机与开服机同一 Wi‑Fi（关闭访客隔离）。";
        } else {
          const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(baseUrl);
          message = isLoopback
            ? "无法连接本机服务（默认 http://127.0.0.1:19580）。请等窗口完全启动后再点连接；若仍失败，用浏览器打开该地址的 /api/v1/health。"
            : `无法连接到 ${baseUrl}。请确认目标主机服务已启动、地址端口正确且防火墙已放行。`;
        }
      } else {
        message = e.message;
      }
    }
    ElMessage.error(message);
    return { ok: false };
  }
}

async function connect(conn: SavedConnection) {
  connectingId.value = conn.id;
  selectedId.value = conn.id;
  try {
    if (conn.isSameOrigin) {
      const status = await store.detectSameOriginService();
      if (status && status.authRequired && !status.authenticated) {
        await router.push("/login");
        return;
      }
    }
    const check = await testConnection(conn.baseUrl, conn.token);
    if (!check.ok) {
      if (check.needsAuth && conn.isSameOrigin) {
        await router.push("/login");
      }
      return;
    }
    store.setActive(conn.id);
    await router.push(`/console/${conn.id}/dashboard`);
  } finally {
    connectingId.value = null;
  }
}

function onRowClick(conn: SavedConnection) {
  if (isMobile) {
    void connect(conn);
    return;
  }
  selectedId.value = conn.id;
}

function onRowDblClick(conn: SavedConnection) {
  if (isMobile) {
    return;
  }
  void connect(conn);
}

function openAddDialog() {
  editingId.value = null;
  addForm.value = { name: "", baseUrl: "", token: "" };
  showAdd.value = true;
}

function openEditDialog(conn: SavedConnection) {
  editingId.value = conn.id;
  addForm.value = {
    name: conn.name,
    baseUrl: conn.baseUrl,
    token: conn.token ?? "",
  };
  showAdd.value = true;
}

async function doAdd() {
  if (!addForm.value.name || !addForm.value.baseUrl) {
    return;
  }

  const baseUrl = addForm.value.baseUrl.trim().replace(/\/+$/, "");
  const token = addForm.value.token.trim() || undefined;
  const check = await testConnection(baseUrl, token);
  if (!check.ok) {
    return;
  }

  if (editingId.value) {
    const id = editingId.value;
    store.updateConnection(id, {
      name: addForm.value.name.trim(),
      baseUrl,
      token,
    });
    editingId.value = null;
    addForm.value = { name: "", baseUrl: "", token: "" };
    showAdd.value = false;
    store.setActive(id);
    await router.push(`/console/${id}/dashboard`);
    return;
  }

  const id = store.add({
    name: addForm.value.name.trim(),
    baseUrl,
    token,
  });
  addForm.value = { name: "", baseUrl: "", token: "" };
  showAdd.value = false;
  store.setActive(id);
  await router.push(`/console/${id}/dashboard`);
}

async function doRemove(id: string) {
  try {
    await ElMessageBox.confirm("确定从连接列表移除此主机？仅移除本地保存的连接记录，不会影响远端主机或运行中的服务器。", "移除主机", {
      type: "warning",
      confirmButtonText: "移除",
      cancelButtonText: "取消",
    });
  } catch {
    return;
  }
  store.remove(id);
  if (selectedId.value === id) {
    selectedId.value = null;
  }
}

async function enterCurrentWebSession() {
  const status = await store.detectSameOriginService();
  if (!status) {
    return;
  }
  if (status.authRequired && !status.authenticated) {
    await router.push("/login");
    return;
  }
  store.setActive(SAME_ORIGIN_CONNECTION_ID);
  await router.push(`/console/${SAME_ORIGIN_CONNECTION_ID}/dashboard`);
}
</script>

<template>
  <div class="conn-page connections-shell" data-testid="connections-page">
    <header class="conn-page__hero">
      <p class="conn-page__kicker">HOSTS / 主机连接</p>
      <h1 class="conn-page__title">主机连接</h1>
      <p class="conn-page__sub">
        选择本机或远程主机进入控制台。支持浏览器安全会话登录与 API Token 远程管理。
      </p>
    </header>

    <div class="connections-toolbar">
      <el-button
        v-if="sameOriginStatus && sameOriginStatus.authRequired"
        size="small"
        type="success"
        plain
        data-testid="btn-same-origin-login"
        @click="enterCurrentWebSession"
      >
        {{ sameOriginStatus.authenticated ? "进入当前安全会话" : "登录当前网页服务" }}
      </el-button>
      <el-button size="small" type="primary" data-testid="btn-add-host" @click="openAddDialog">
        {{ UI_COPY.addHost }}
      </el-button>
    </div>

    <div class="connections-body">
      <p
        class="conn-page__hint"
        data-testid="remote-connection-hint"
      >
        <template v-if="isMobile">
          手机主控：点选主机即可连接。地址示例 http://192.168.31.176:19580，并填入 API Token。需与开服机同一局域网或经 Tailscale 可达。
        </template>
        <template v-else>
          网页端直接访问开服机地址即可使用安全会话登录（密钥不落 localStorage）；此处还可集中管理多台远程开服机。
        </template>
      </p>

      <div v-if="!store.connections.length" class="connections-empty">
        <p>{{ UI_COPY.connectionEmpty }}</p>
        <p class="connections-empty-hint">{{ UI_COPY.connectionEmptyHint }}</p>
        <el-button size="small" type="primary" data-testid="btn-add-host-empty" @click="openAddDialog">
          添加主机
        </el-button>
      </div>

      <el-scrollbar v-else class="connections-scroll">
        <ul class="conn-archive">
          <li
            v-for="conn in store.connections"
            :key="conn.id"
            class="conn-archive__row"
            :class="{ 'is-selected': selectedId === conn.id, 'is-connecting': connectingId === conn.id }"
            :data-testid="'connection-row-' + conn.id"
            @click="onRowClick(conn)"
            @dblclick="onRowDblClick(conn)"
          >
            <span class="conn-archive__tag">{{ connectionTag(conn) }}</span>
            <div class="conn-archive__body">
              <div class="conn-archive__name">{{ conn.name }}</div>
              <div class="conn-archive__url">{{ conn.baseUrl }}</div>
            </div>
            <div class="conn-archive__actions">
              <el-button
                size="small"
                type="primary"
                data-testid="btn-connect"
                :loading="connectingId === conn.id"
                @click.stop="connect(conn)"
              >
                连接
              </el-button>
              <el-button
                v-if="!conn.isSameOrigin"
                size="small"
                @click.stop="openEditDialog(conn)"
              >
                编辑
              </el-button>
              <el-button
                v-if="!conn.isSameOrigin"
                size="small"
                @click.stop="doRemove(conn.id)"
              >
                移除
              </el-button>
            </div>
          </li>
        </ul>
      </el-scrollbar>
    </div>

    <el-dialog
      v-model="showAdd"
      :title="editingId ? '编辑主机' : UI_COPY.addHostDialog"
      :width="addDialogWidth"
    >
      <el-form :label-position="addFormLabelPosition" :label-width="addFormLabelWidth">
        <el-form-item label="名称">
          <el-input v-model="addForm.name" data-testid="input-host-name" placeholder="例如：客厅开服机" />
        </el-form-item>
        <el-form-item label="地址">
          <el-input
            v-model="addForm.baseUrl"
            data-testid="input-host-url"
            :placeholder="addUrlPlaceholder"
          />
        </el-form-item>
        <el-form-item label="Token">
          <el-input
            v-model="addForm.token"
            data-testid="input-host-token"
            type="password"
            show-password
            placeholder="开服机配置的 API_TOKEN（仅跨站远程连接需要）"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showAdd = false">取消</el-button>
        <el-button type="primary" data-testid="btn-add-host-confirm" @click="doAdd">
          {{ editingId ? "保存并连接" : "添加并连接" }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.conn-page {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--a3st-bg);
}

.connections-toolbar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 6px 10px;
  background: var(--a3st-toolbar);
  border-bottom: 1px solid var(--a3st-border-subtle);
  flex-shrink: 0;
  gap: 12px;
}

.connections-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.connections-scroll {
  flex: 1;
  min-height: 0;
}

.connections-empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--a3st-text-muted);
  font-size: 12px;
}

.connections-empty-hint {
  color: var(--a3st-text-dim);
  font-size: 11px;
  margin-bottom: 4px;
}

.conn-archive__row.is-connecting {
  opacity: 0.85;
}
</style>
