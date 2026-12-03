import { defineStore } from "pinia";
import { ref, computed } from "vue";
import {
  createClient,
  setSessionCsrfToken,
  type A3stClient,
  type AuthStatusData,
} from "@a3st/api-client";
import { isElectron } from "@/utils/electron";

export interface SavedConnection {
  id: string;
  name: string;
  baseUrl: string;
  token?: string;
  authMode?: "cookie" | "token";
  isLocal?: boolean;
  isSameOrigin?: boolean;
}

export const SAME_ORIGIN_CONNECTION_ID = "same-origin";

function defaultLocalPort(): string {
  return "19580";
}

function isLoopbackLocation(): boolean {
  if (typeof window === "undefined") {
    return true;
  }
  const host = window.location.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function isBrowserHttpOrigin(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  return window.location.protocol === "http:" || window.location.protocol === "https:";
}

export const useConnectionsStore = defineStore("connections", () => {
  const connections = ref<SavedConnection[]>(loadConnections());
  const activeId = ref<string | null>(null);
  const sameOriginStatus = ref<AuthStatusData | null>(null);
  const sameOriginDetected = ref(false);

  const active = computed(() => connections.value.find((c) => c.id === activeId.value) ?? null);

  function loadConnections(): SavedConnection[] {
    try {
      const raw = localStorage.getItem("a3st-connections");
      if (raw) {
        const parsed = JSON.parse(raw) as SavedConnection[];
        if (Array.isArray(parsed)) {
          return parsed;
        }
      }
    } catch {
      /* ignore */
    }
    // 手机端没有本机 Service，不预置 127.0.0.1。
    if (import.meta.env.VITE_APP_MODE === "mobile") {
      return [];
    }
    const defaultConn: SavedConnection = {
      id: "local",
      name: "本机",
      baseUrl: `http://127.0.0.1:${defaultLocalPort()}`,
      isLocal: true,
    };
    return [defaultConn];
  }

  function persist() {
    // 同源 Cookie 会话连接不包含 token，只持久化普通保存的主机列表。
    const toSave = connections.value.filter((c) => !c.isSameOrigin);
    localStorage.setItem("a3st-connections", JSON.stringify(toSave));
  }

  function ensureSameOriginConnection(): SavedConnection {
    const origin = window.location.origin;
    const hostLabel = window.location.host || "当前服务器";
    const existing = connections.value.find((c) => c.id === SAME_ORIGIN_CONNECTION_ID);
    if (existing) {
      existing.baseUrl = origin;
      existing.authMode = "cookie";
      existing.token = undefined;
      existing.isSameOrigin = true;
      return existing;
    }
    const entry: SavedConnection = {
      id: SAME_ORIGIN_CONNECTION_ID,
      name: isLoopbackLocation() ? "当前本机服务" : `当前服务 (${hostLabel})`,
      baseUrl: origin,
      authMode: "cookie",
      isSameOrigin: true,
    };
    connections.value.unshift(entry);
    return entry;
  }

  /**
   * 探测当前网页是否直接由 @a3st/service 托管（同源模式）。
   * 同源模式下浏览器使用 HttpOnly Cookie 会话，Token 永不写入 localStorage。
   */
  async function detectSameOriginService(): Promise<AuthStatusData | null> {
    if (isElectron() || import.meta.env.VITE_APP_MODE === "mobile" || !isBrowserHttpOrigin()) {
      sameOriginStatus.value = null;
      sameOriginDetected.value = false;
      return null;
    }
    try {
      const client = createClient(window.location.origin);
      const res = await client.authStatus();
      if (res && res.success && res.data && typeof res.data.authRequired === "boolean") {
        sameOriginStatus.value = res.data;
        sameOriginDetected.value = true;
        // 仅在需要鉴权或远程访问时才把同源服务插入主机列表，避免本机无鉴权场景下
        // 挤占「本机」连接的位置（与路由自动进入控制台的条件保持一致）。
        if (res.data.authRequired || !isLoopbackLocation()) {
          ensureSameOriginConnection();
        }
        return res.data;
      }
    } catch {
      // 例如独立 Vite dev server 且无同源代理时忽略
    }
    sameOriginStatus.value = null;
    sameOriginDetected.value = false;
    return null;
  }

  async function loginSameOrigin(
    secret: string,
    remember = true
  ): Promise<{ success: boolean; message: string; retryAfterSeconds?: number }> {
    const origin = window.location.origin;
    const client = createClient(origin);
    try {
      const res = await client.login(secret, remember);
      if (res.success && res.data?.authenticated) {
        ensureSameOriginConnection();
        sameOriginDetected.value = true;
        await detectSameOriginService();
        setActive(SAME_ORIGIN_CONNECTION_ID);
        return { success: true, message: "登录成功" };
      }
      return {
        success: false,
        message: res.data?.message || res.error || "登录失败，请检查访问密钥",
        retryAfterSeconds: res.data?.retryAfterSeconds,
      };
    } catch (e) {
      return {
        success: false,
        message: e instanceof Error ? e.message : "无法连接到当前服务器",
      };
    }
  }

  async function logoutSameOrigin(): Promise<void> {
    if (!isBrowserHttpOrigin()) {
      return;
    }
    const origin = window.location.origin;
    try {
      await createClient(origin).logout();
    } catch {
      /* best effort */
    }
    setSessionCsrfToken(origin, null);
    if (sameOriginStatus.value) {
      sameOriginStatus.value = {
        ...sameOriginStatus.value,
        authenticated: !sameOriginStatus.value.authRequired,
        authMethod: sameOriginStatus.value.authRequired ? "none" : "open",
        csrfToken: null,
      };
    }
  }

  function add(conn: Omit<SavedConnection, "id">) {
    const id = crypto.randomUUID();
    connections.value.push({ id, ...conn, baseUrl: conn.baseUrl.trim() });
    persist();
    return id;
  }

  function remove(id: string) {
    connections.value = connections.value.filter((c) => c.id !== id);
    if (activeId.value === id) activeId.value = null;
    persist();
  }

  function setActive(id: string) {
    activeId.value = id;
  }

  function updateConnection(id: string, patch: Partial<Omit<SavedConnection, "id">>): void {
    const idx = connections.value.findIndex((c) => c.id === id);
    if (idx < 0) {
      return;
    }
    const current = connections.value[idx];
    connections.value[idx] = {
      ...current,
      ...patch,
      id: current.id,
    };
    if (patch.baseUrl !== undefined) {
      connections.value[idx].baseUrl = patch.baseUrl.trim();
    }
    persist();
  }

  /** Electron 被控 Token/端口变更后，同步到「本机」连接，避免 UI 能开但 API 全 401。 */
  async function syncLocalFromElectronSettings(): Promise<void> {
    if (!window.electronAPI?.getServiceSettings) {
      return;
    }
    try {
      const settings = await window.electronAPI.getServiceSettings();
      const port = settings.port && settings.port > 0 ? settings.port : 19580;
      const baseUrl = `http://127.0.0.1:${port}`;
      let token: string | undefined;
      if (settings.apiToken && settings.apiToken.trim()) {
        token = settings.apiToken.trim();
      } else {
        token = undefined;
      }

      const local = connections.value.find((c) => c.id === "local" || c.isLocal);
      if (local) {
        updateConnection(local.id, { baseUrl, token, isLocal: true });
        return;
      }
      connections.value.unshift({
        id: "local",
        name: "本机",
        baseUrl,
        token,
        isLocal: true,
      });
      persist();
    } catch {
      /* ignore */
    }
  }

  function getClient(): A3stClient | null {
    const conn = active.value;
    if (!conn) return null;
    return createClient(conn.baseUrl.trim(), conn.token);
  }

  return {
    connections,
    activeId,
    active,
    sameOriginStatus,
    sameOriginDetected,
    ensureSameOriginConnection,
    detectSameOriginService,
    loginSameOrigin,
    logoutSameOrigin,
    add,
    remove,
    setActive,
    updateConnection,
    syncLocalFromElectronSettings,
    getClient,
    persist,
  };
});
