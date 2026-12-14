<script setup lang="ts">
import ConsolePageLayout from "@/components/ConsolePageLayout.vue";
import { ref, onMounted, computed } from "vue";
import { ElMessage } from "element-plus";
import { isElectron as inDesktopShell, isElectronShellWithoutBridge } from "@/utils/electron";
import { useConnectionsStore } from "@/stores/connections";

const isElectron = inDesktopShell();
const bridgeBroken = isElectronShellWithoutBridge();
const connections = useConnectionsStore();

const modeAlertTitle = computed(() => {
  if (bridgeBroken) {
    return "桌面桥接未就绪";
  }
  return "当前为 Web 模式";
});

const modeAlertDescription = computed(() => {
  if (bridgeBroken) {
    return "检测到 Electron 外壳，但 preload 未注入，服务设置不可用。请安装最新版 Setup（v2.0.0-beta+），不要用浏览器打开 :19580。";
  }
  return "服务设置需通过 Electron 桌面版打开；纯浏览器无法改本机 Token/端口。";
});

const localPort = ref("19580");
const localToken = ref("");
const remoteEnabled = ref(false);
const serviceStatus = ref("未知");
const saving = ref(false);

async function loadSettings() {
  if (!window.electronAPI) {
    serviceStatus.value = "浏览器模式（服务设置需 Electron 桌面版）";
    return;
  }

  try {
    const settings = await window.electronAPI.getServiceSettings();
    localPort.value = String(settings.port ?? 19580);
    localToken.value = settings.apiToken ?? "";
    remoteEnabled.value = !!settings.remoteAccessEnabled;

    const status = await window.electronAPI.getServiceStatus();
    if (status.running) {
      serviceStatus.value = `运行中 · PID ${status.pid ?? "-"}`;
    } else {
      serviceStatus.value = "未运行";
    }
  } catch (e) {
    serviceStatus.value = e instanceof Error ? e.message : "读取失败";
  }
}

async function saveSettings() {
  if (!window.electronAPI) {
    ElMessage.warning("服务设置仅在 Electron 桌面版可用");
    return;
  }

  const port = parseInt(localPort.value, 10);
  if (Number.isNaN(port) || port < 1024 || port > 65535) {
    ElMessage.error("端口无效（1024–65535）");
    return;
  }

  saving.value = true;
  try {
    await window.electronAPI.saveServiceSettings({
      port,
      host: "127.0.0.1",
      apiToken: localToken.value.trim(),
      remoteAccessEnabled: remoteEnabled.value,
    });
    // 留空时主进程会生成新 Token，回读以便界面与实际一致。
    localToken.value = (await window.electronAPI.getServiceSettings()).apiToken ?? "";
    await connections.syncLocalFromElectronSettings();
    const status = await window.electronAPI.restartService();
    if (status.running) {
      serviceStatus.value = `运行中 · PID ${status.pid ?? "-"}`;
      ElMessage.success("设置已保存，本机服务已重启");
    } else {
      serviceStatus.value = "服务启动失败，请检查日志或重新安装应用";
      ElMessage.warning("设置已保存，但本机服务重启失败");
    }
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  } finally {
    saving.value = false;
  }
}

onMounted(loadSettings);
</script>

<template>
  <ConsolePageLayout :padded="false">
    <div class="host-settings-inner">
      <div class="host-settings-header">
        <span>本机服务</span>
        <router-link to="/connections" class="host-settings-back" data-testid="nav-back-connections">
          ← 返回主机连接
        </router-link>
      </div>
      <p class="hint">
      配置本机 Node.js 服务（@a3st/service）的 HTTP 监听参数。修改后会自动重启 Service。
    </p>

    <el-alert
      v-if="!isElectron"
      :type="bridgeBroken ? 'warning' : 'info'"
      show-icon
      :closable="false"
      :title="modeAlertTitle"
      :description="modeAlertDescription"
      style="margin-bottom: 12px;"
    />

    <el-card>
      <el-form label-width="120px">
        <el-form-item label="Service 状态">
          <span>{{ serviceStatus }}</span>
        </el-form-item>

        <el-form-item label="HTTP 端口">
          <el-input v-model="localPort" style="width: 160px;" />
          <span class="field-hint">默认 19580</span>
        </el-form-item>

        <el-form-item label="API Token">
          <el-input v-model="localToken" type="password" show-password style="width: 320px;" />
          <span class="field-hint">首次启动自动生成；留空保存将重新生成随机 Token</span>
        </el-form-item>

        <el-form-item label="允许远程控制">
          <el-checkbox v-model="remoteEnabled" />
          <span class="field-hint">开启后监听 0.0.0.0，外部可连接</span>
        </el-form-item>

        <el-form-item>
          <el-button type="primary" :loading="saving" @click="saveSettings">保存并重启 Service</el-button>
        </el-form-item>
      </el-form>
    </el-card>
    </div>
  </ConsolePageLayout>
</template>

<style scoped>
.host-settings-inner {
  padding: 10px 12px;
  max-width: 560px;
}

.host-settings-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--a3st-text-muted);
  margin-bottom: 8px;
}

.host-settings-back {
  font-size: 12px;
  font-weight: 500;
  text-transform: none;
  letter-spacing: normal;
  color: var(--a3st-accent, var(--el-color-primary));
  text-decoration: none;
}

.host-settings-back:hover {
  text-decoration: underline;
}

.hint {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin: 8px 0 16px;
}

.field-hint {
  margin-left: 8px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
</style>
