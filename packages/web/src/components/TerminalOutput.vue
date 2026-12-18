<script setup lang="ts">
import { ref, onMounted, onUnmounted, nextTick } from "vue";
import { createClient } from "@a3st/api-client";

const props = defineProps<{ url: string; baseUrl?: string; token?: string }>();
const lines = ref<{ time: string; text: string }[]>([]);
const connected = ref(false);
const container = ref<HTMLDivElement | null>(null);
let eventSource: EventSource | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let disposed = false;

function pushLine(entry: { time: string; text: string }) {
  lines.value.push(entry);
  if (lines.value.length > 500) {
    lines.value.splice(0, lines.value.length - 500);
  }
}

async function resolveStreamUrl(): Promise<{ fullUrl: string; withCredentials: boolean }> {
  const base = (props.baseUrl ?? "").trim().replace(/\/+$/, "");
  const fullUrl = `${base}${props.url}`;
  if (!props.token) {
    // 同源/可信会话走 HttpOnly Cookie，URL 中不附带任何密钥。
    return { fullUrl, withCredentials: true };
  }
  // Bearer 客户端优先换取 30 秒单次有效 SSE 票据，避免长期 API_TOKEN 出现在 URL 中。
  try {
    const client = createClient(base, props.token);
    const ticketRes = await client.createSseTicket();
    if (ticketRes.success && ticketRes.data?.ticket) {
      const sep = fullUrl.includes("?") ? "&" : "?";
      return {
        fullUrl: `${fullUrl}${sep}ticket=${encodeURIComponent(ticketRes.data.ticket)}`,
        withCredentials: false,
      };
    }
  } catch {
    // 换票失败时不再把长期 Token 放进 URL（服务端默认已拒绝 ?token=），连接会失败并提示断开。
  }
  return { fullUrl, withCredentials: false };
}

async function openStream(): Promise<void> {
  const { fullUrl, withCredentials } = await resolveStreamUrl();
  if (disposed) {
    return;
  }
  eventSource?.close();
  eventSource = new EventSource(fullUrl, { withCredentials });

  eventSource.onopen = () => {
    connected.value = true;
  };

  eventSource.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.type === "connected") {
        pushLine({ time: "", text: `--- ${data.message} ---` });
      } else if (data.type === "output") {
        pushLine({ time: data.time?.slice(11, 19) ?? "", text: data.text });
      }
      scrollBottom();
    } catch {
      pushLine({ time: "", text: event.data });
      scrollBottom();
    }
  };

  eventSource.onerror = () => {
    connected.value = false;
    eventSource?.close();
    eventSource = null;
    pushLine({ time: "", text: "[连接断开，请检查 Service 是否运行]" });
    scrollBottom();
    if (!disposed && reconnectTimer === null) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!disposed) {
          void openStream();
        }
      }, 3000);
    }
  };
}

onMounted(() => {
  void openStream();
});

onUnmounted(() => {
  disposed = true;
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  eventSource?.close();
  eventSource = null;
});

function scrollBottom() {
  nextTick(() => {
    if (container.value) {
      container.value.scrollTop = container.value.scrollHeight;
    }
  });
}

function clearLog() {
  lines.value = [];
}
</script>

<template>
  <div class="terminal-wrapper">
    <div class="terminal-bar">
      <span :class="connected ? 'dot-green' : 'dot-red'" class="dot" />
      <span class="status-text">{{ connected ? '已连接 SSE' : '未连接' }}</span>
      <el-button size="small" @click="clearLog" style="margin-left: auto;">清空</el-button>
    </div>
    <div ref="container" class="terminal-output">
      <div v-if="lines.length === 0" class="terminal-empty">等待 SteamCMD 输出...</div>
      <div v-for="(line, i) in lines" :key="i" class="terminal-line">
        <span v-if="line.time" class="time">{{ line.time }}</span>
        <span class="text">{{ line.text }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.terminal-wrapper {
  border: 1px solid var(--el-border-color);
  border-radius: 4px;
  overflow: hidden;
}
.terminal-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px;
  background: var(--el-fill-color-light);
  border-bottom: 1px solid var(--el-border-color);
  font-size: 12px;
}
.dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.dot-green { background: #67c23a; }
.dot-red { background: #f56c6c; }
.status-text { color: var(--el-text-color-secondary); }
.terminal-output {
  height: 300px;
  overflow-y: auto;
  background: var(--a3st-terminal-bg);
  color: var(--a3st-terminal-text);
  font-family: var(--a3st-font-mono);
  font-size: 12px;
  line-height: 1.5;
  padding: 8px;
}
.terminal-empty {
  color: var(--a3st-text-dim);
  text-align: center;
  padding: 40px 0;
}
.terminal-line {
  white-space: pre-wrap;
  word-break: break-all;
}
.time {
  color: var(--a3st-text-dim);
  margin-right: 8px;
  user-select: none;
}
.text { color: var(--a3st-terminal-text); }
</style>
