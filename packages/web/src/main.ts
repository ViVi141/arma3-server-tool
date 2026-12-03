import { createApp } from "vue";
import { createPinia } from "pinia";
import ElementPlus from "element-plus";
import zhCn from "element-plus/es/locale/lang/zh-cn";
import "element-plus/dist/index.css";
import "@/styles/desktop-theme.css";
import "@/styles/shell-v2.css";
import "@/styles/m3-theme.css";
import App from "./App.vue";
import { router } from "./router";
import { initSystemTheme } from "@/utils/systemTheme";

initSystemTheme();

const appMode = import.meta.env.VITE_APP_MODE === "mobile" ? "mobile" : "web";
document.documentElement.dataset.appMode = appMode;
if (appMode === "mobile") {
  document.documentElement.classList.add("is-mobile-app");
}

const app = createApp(App);
app.config.errorHandler = (err, _instance, info) => {
  console.error("Vue error:", err, info);
  const root = document.getElementById("app");
  if (!root || root.querySelector("[data-vue-fatal]")) {
    return;
  }
  const message = err instanceof Error ? err.message : String(err);
  const banner = document.createElement("div");
  banner.dataset.vueFatal = "1";
  banner.style.cssText =
    "position:fixed;z-index:99999;left:0;right:0;top:0;padding:12px 16px;"
    + "padding-top:max(12px, env(safe-area-inset-top));"
    + "background:#c42b1c;color:#fff;font:13px/1.4 Segoe UI,sans-serif";
  const textNode = document.createElement("span");
  textNode.textContent = `界面异常：${message}`;
  const link = document.createElement("a");
  link.href = "#/connections";
  link.textContent = "返回主机连接";
  link.style.cssText = "color:#fff;text-decoration:underline;margin-left:8px";
  banner.append(textNode, " ", link);
  root.prepend(banner);
};
app.use(createPinia());
// 组件库自带文案（表格空态、分页、日期等）统一走中文，避免中英混杂
app.use(ElementPlus, { size: appMode === "mobile" ? "default" : "small", locale: zhCn });
app.use(router);
app.mount("#app");
