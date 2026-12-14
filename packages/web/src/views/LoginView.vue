<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import M3Icon from "@/components/M3Icon.vue";
import {
  SAME_ORIGIN_CONNECTION_ID,
  useConnectionsStore,
} from "@/stores/connections";

const store = useConnectionsStore();
const router = useRouter();
const route = useRoute();

const secret = ref("");
const remember = ref(true);
const submitting = ref(false);
const checking = ref(true);
const errorText = ref("");

const currentOrigin = computed(() =>
  typeof window !== "undefined" ? window.location.origin : ""
);

const isHttps = computed(() =>
  typeof window !== "undefined" && window.location.protocol === "https:"
);

const isLoopback = computed(() => {
  if (typeof window === "undefined") return true;
  const h = window.location.hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
});

const authConfigured = computed(() => store.sameOriginStatus?.authConfigured ?? true);

function resolveRedirectTarget(): string {
  const raw = typeof route.query.redirect === "string" ? route.query.redirect : "";
  // 仅允许站内控制台路径，防止开放重定向
  if (raw.startsWith("/console/")) {
    return raw;
  }
  return `/console/${SAME_ORIGIN_CONNECTION_ID}/dashboard`;
}

async function checkInitialStatus(): Promise<void> {
  checking.value = true;
  try {
    const status = await store.detectSameOriginService();
    if (!status) {
      await router.replace("/connections");
      return;
    }
    if (status.authenticated) {
      store.setActive(SAME_ORIGIN_CONNECTION_ID);
      await router.replace(resolveRedirectTarget());
    }
  } finally {
    checking.value = false;
  }
}

async function handleLogin(): Promise<void> {
  if (submitting.value) return;
  const value = secret.value.trim();
  if (!value) {
    errorText.value = "请输入控制台访问密钥（API_TOKEN，非游戏内管理员密码）";
    return;
  }
  errorText.value = "";
  submitting.value = true;
  try {
    const result = await store.loginSameOrigin(value, remember.value);
    if (!result.success) {
      errorText.value = result.retryAfterSeconds
        ? `${result.message}（约 ${result.retryAfterSeconds} 秒后可重试）`
        : result.message;
      return;
    }
    secret.value = "";
    ElMessage.success("登录成功");
    await router.replace(resolveRedirectTarget());
  } finally {
    submitting.value = false;
  }
}

onMounted(() => {
  void checkInitialStatus();
});
</script>

<template>
  <div class="login-page" data-testid="login-page">
    <div v-loading="checking" class="login-card">
      <div class="login-card__brand">
        <span class="login-card__icon" aria-hidden="true">
          <M3Icon name="shield" :size="22" />
        </span>
        <div>
          <p class="login-card__kicker">ARMA3 SERVER TOOLS · WEB CONSOLE</p>
          <h1 class="login-card__title">登录主机控制台</h1>
        </div>
      </div>

      <p class="login-card__origin">
        当前主机服务：<code>{{ currentOrigin }}</code>
      </p>

      <el-alert
        v-if="!isHttps && !isLoopback"
        class="login-alert"
        type="warning"
        show-icon
        :closable="false"
        title="当前通过明文 HTTP 访问"
        description="局域网内可使用；若在公网部署，建议通过 Caddy/Nginx 配置 HTTPS 反代，以自动启用 Secure Cookie 并保护传输安全。"
      />

      <el-alert
        v-if="!checking && !authConfigured"
        class="login-alert"
        type="error"
        show-icon
        :closable="false"
        title="服务端尚未配置访问密钥"
        description="远程监听模式必须先在开服机配置 API_TOKEN（如 a3st.env）并重启服务后才能登录。"
      />

      <el-alert
        v-if="errorText"
        class="login-alert"
        type="error"
        show-icon
        :closable="false"
        :title="errorText"
      />

      <el-form
        class="login-form"
        label-position="top"
        @submit.prevent="handleLogin"
      >
        <el-form-item label="控制台访问密钥（API_TOKEN，非游戏内管理员密码）">
          <el-input
            v-model="secret"
            data-testid="login-secret-input"
            type="password"
            show-password
            size="large"
            autocomplete="current-password"
            placeholder="输入开服机配置的 API_TOKEN"
            :disabled="submitting || !authConfigured"
            @keyup.enter="handleLogin"
          />
        </el-form-item>

        <div class="login-options">
          <el-checkbox v-model="remember" data-testid="login-remember">
            在此设备保持登录（7 天，使用 HttpOnly 安全会话）
          </el-checkbox>
        </div>

        <el-button
          class="login-submit"
          type="primary"
          size="large"
          :loading="submitting"
          :disabled="!authConfigured"
          data-testid="login-submit-btn"
          @click="handleLogin"
        >
          进入控制台
        </el-button>
      </el-form>

      <div class="login-card__security">
        <M3Icon name="lock" :size="14" />
        <span>凭证通过 HttpOnly + SameSite=Strict 安全会话管理，密钥不会存入浏览器本地存储。</span>
      </div>

      <div class="login-card__footer">
        <router-link to="/connections" class="login-link" data-testid="login-to-connections">
          管理多台远程主机 →
        </router-link>
      </div>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  background: var(--a3st-bg);
}

.login-card {
  width: 100%;
  max-width: 440px;
  padding: 28px 28px 22px;
  border-radius: 14px;
  background: var(--a3st-surface, var(--el-bg-color));
  border: 1px solid var(--a3st-border-subtle, var(--el-border-color-lighter));
  box-shadow: 0 10px 32px rgba(0, 0, 0, 0.08);
}

.login-card__brand {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}

.login-card__icon {
  width: 42px;
  height: 42px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  flex-shrink: 0;
}

.login-card__kicker {
  margin: 0;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--a3st-text-dim, var(--el-text-color-secondary));
}

.login-card__title {
  margin: 2px 0 0;
  font-size: 20px;
  font-weight: 600;
  color: var(--a3st-text, var(--el-text-color-primary));
}

.login-card__origin {
  margin: 0 0 14px;
  font-size: 12px;
  color: var(--a3st-text-muted, var(--el-text-color-secondary));
  word-break: break-all;
}

.login-card__origin code {
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
  font-family: var(--a3st-font-mono, monospace);
}

.login-alert {
  margin-bottom: 14px;
}

.login-form {
  margin-top: 4px;
}

.login-options {
  margin: -4px 0 16px;
}

.login-submit {
  width: 100%;
}

.login-card__security {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 16px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--a3st-text-dim, var(--el-text-color-secondary));
}

.login-card__footer {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--a3st-border-subtle, var(--el-border-color-lighter));
  display: flex;
  justify-content: flex-end;
}

.login-link {
  font-size: 12px;
  color: var(--el-color-primary);
  text-decoration: none;
}

.login-link:hover {
  text-decoration: underline;
}
</style>
