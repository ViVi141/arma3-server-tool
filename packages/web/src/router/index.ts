import { createRouter, createWebHashHistory, type RouteRecordRaw } from "vue-router";
import { createClient } from "@a3st/api-client";
import ServerConsoleView from "../views/ServerConsoleView.vue";
import {
  SAME_ORIGIN_CONNECTION_ID,
  useConnectionsStore,
} from "../stores/connections";
import { isElectron } from "../utils/electron";

const isMobile = import.meta.env.VITE_APP_MODE === "mobile";

function isLoopbackHost(): boolean {
  if (typeof window === "undefined") {
    return true;
  }
  const host = window.location.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

const routes: RouteRecordRaw[] = [
  {
    path: "/",
    name: "root",
    redirect: "/connections",
  },
  {
    path: "/login",
    name: "login",
    component: () => import("../views/LoginView.vue"),
  },
  {
    path: "/connections",
    name: "connections",
    component: () => import("../views/ConnectionsView.vue"),
  },
  ...(isMobile
    ? []
    : [
        {
          path: "/settings/host",
          name: "host-settings",
          component: () => import("../views/HostSettingsView.vue"),
        },
      ]),
  {
    path: "/console/:connectionId",
    redirect: (to) => ({
      path: `/console/${String(to.params.connectionId)}/dashboard`,
    }),
  },
  {
    // 同步加载：避免 Electron/file 或静态托管下异步 chunk 失败后整页白屏。
    path: "/console/:connectionId/:tab",
    name: "console",
    component: ServerConsoleView,
  },
];

export const router = createRouter({
  history: createWebHashHistory(),
  routes,
});

let initialWebAutoRouteDone = false;
let initialDesktopAutoRouteDone = false;

async function isDesktopLocalHealthy(baseUrl: string, token?: string): Promise<boolean> {
  const client = createClient(baseUrl, token);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await client.health();
      if (res.success) {
        return true;
      }
    } catch {
      /* retry once on cold-start */
    }
    if (attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
  }
  return false;
}

router.beforeEach(async (to) => {
  if (isMobile) {
    return true;
  }

  const store = useConnectionsStore();

  if (isElectron()) {
    if (!initialDesktopAutoRouteDone && to.path === "/connections") {
      initialDesktopAutoRouteDone = true;
      await store.syncLocalFromElectronSettings();
      if (store.connections.length === 1 && store.connections[0].id === "local") {
        const local = store.connections[0];
        if (await isDesktopLocalHealthy(local.baseUrl, local.token)) {
          store.setActive(local.id);
          return { path: `/console/${local.id}/dashboard` };
        }
      }
    }
    return true;
  }

  // 进入同源控制台时，刷新一次 authStatus 以恢复内存中的 CSRF Token 并校验会话有效性。
  if (to.params.connectionId === SAME_ORIGIN_CONNECTION_ID) {
    const status = await store.detectSameOriginService();
    if (!status) {
      return { path: "/connections" };
    }
    if (status.authRequired && !status.authenticated) {
      return { path: "/login", query: { redirect: to.fullPath } };
    }
    store.setActive(SAME_ORIGIN_CONNECTION_ID);
    return true;
  }

  // 首次打开浏览器托管页面：若同源服务已开启认证（或处于远程域名/IP 访问），
  // 直接引导到现代登录页或自动进入控制台，免去手动配置主机与复制 URL。
  if (!initialWebAutoRouteDone && to.path === "/connections") {
    initialWebAutoRouteDone = true;
    const status = await store.detectSameOriginService();
    if (status) {
      if (status.authRequired && !status.authenticated) {
        return { path: "/login" };
      }
      if (status.authRequired || !isLoopbackHost()) {
        store.setActive(SAME_ORIGIN_CONNECTION_ID);
        return { path: `/console/${SAME_ORIGIN_CONNECTION_ID}/dashboard` };
      }
    }
  }

  return true;
});

router.onError((error) => {
  console.error("Vue Router error:", error);
  const root = document.getElementById("app");
  if (!root) {
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  const container = document.createElement("div");
  container.style.cssText =
    "padding:24px;font-family:Segoe UI,sans-serif;color:#1e1e1e;background:#fff;min-height:100vh";
  const heading = document.createElement("h2");
  heading.style.cssText = "margin:0 0 12px";
  heading.textContent = "页面加载失败";
  const desc = document.createElement("p");
  desc.style.cssText = "margin:0 0 8px";
  desc.textContent = "路由切换出错，请重启应用或返回主机连接页。";
  const pre = document.createElement("pre");
  pre.style.cssText = "white-space:pre-wrap;background:#f3f3f3;padding:12px;border-radius:4px";
  pre.textContent = message;
  const backP = document.createElement("p");
  const backLink = document.createElement("a");
  backLink.href = "#/connections";
  backLink.textContent = "返回主机连接";
  backP.appendChild(backLink);
  container.append(heading, desc, pre, backP);
  root.replaceChildren(container);
});
