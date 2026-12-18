import { ensureDefaultWorkshopScanPath } from "../../mods/paths.js";
import { applySteamCmdSettings } from "../../settings/apply-steamcmd-settings.js";
import {
  normalizeHostOverrides,
  normalizeProxyUrl,
  toSteamCmdSettingsView,
} from "../../settings/steamcmd-settings.js";
import { optimizeSteamHosts } from "../../steamcmd/network-optimizer.js";
import { fetchWorkshopModDetails } from "../../steamcmd/workshop-api.js";
import { resolveConfiguredPath } from "../../util/user-path.js";
import type { FastifyInstance } from "fastify";
import { envelope, parsePositiveInt } from "./shared.js";

export function registerSteamCmdRoutes(app: FastifyInstance): void {
  // ===================== SteamCMD =====================
  app.get("/settings/steamcmd", async () => {
    const settings = app.steamCmdSettingsStore.load();
    const view = toSteamCmdSettingsView(settings, app.steamCmd.steamCmdDir);
    return envelope(true, view, null, "");
  });

  app.post("/workshop/mod-details", async (req, reply) => {
    const body = req.body as { modIds?: number[]; localMods?: { modId: number; path?: string; updatedAt?: string }[] } | null;
    const modIds = Array.isArray(body?.modIds) ? body.modIds : [];
    if (!modIds.length) {
      reply.status(400);
      return envelope(false, null, "INVALID_BODY", "");
    }
    const mods = await fetchWorkshopModDetails(modIds, body?.localMods ?? []);
    return envelope(true, { mods }, null, "");
  });

  app.put("/settings/steamcmd", async (req, reply) => {
    const body = req.body as {
      username?: string;
      password?: string;
      loginMode?: string;
      workshopRoot?: string;
      serverInstallPath?: string;
      proxyUrl?: string;
      hostOverrides?: Record<string, string>;
    } | null;
    if (!body) {
      reply.status(400);
      return envelope(false, null, "INVALID_BODY", "");
    }
    if (app.steamCmd.isBusy) {
      reply.status(409);
      return envelope(false, { message: "SteamCMD 队列尚未结束，不能更改目录或登录设置" }, "STEAMCMD_BUSY", "");
    }
    let normalizedProxyUrl: string | undefined;
    let normalizedHostOverrides: Record<string, string> | undefined;
    try {
      if (body.proxyUrl !== undefined) {
        normalizedProxyUrl = normalizeProxyUrl(body.proxyUrl);
      }
      if (body.hostOverrides !== undefined) {
        normalizedHostOverrides = normalizeHostOverrides(body.hostOverrides);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "网络配置无效";
      reply.status(400);
      return envelope(false, { message: msg }, "INVALID_NETWORK_CONFIG", msg);
    }
    const merged = app.steamCmdSettingsStore.merge({
      username: body.username,
      password: body.password,
      loginMode: body.loginMode as "cached" | "password" | undefined,
      workshopRoot: body.workshopRoot !== undefined
        ? (body.workshopRoot.trim() ? resolveConfiguredPath(body.workshopRoot) : "")
        : undefined,
      serverInstallPath: body.serverInstallPath !== undefined
        ? (body.serverInstallPath.trim() ? resolveConfiguredPath(body.serverInstallPath) : "")
        : undefined,
      proxyUrl: normalizedProxyUrl,
      hostOverrides: normalizedHostOverrides,
    });
    applySteamCmdSettings(
      app.steamCmd,
      merged,
      app.modScanPathStore.list().map((entry) => entry.modulePath),
    );
    if (merged.workshopRoot.trim()) {
      ensureDefaultWorkshopScanPath(app.modScanPathStore, merged.workshopRoot);
    }
    const view = toSteamCmdSettingsView(merged, app.steamCmd.steamCmdDir);
    return envelope(true, { message: "SteamCMD 设置已保存", ...view }, null, "");
  });

  app.get("/steamcmd/status", async () => {
    return envelope(true, {
      isRunning: app.steamCmd.isRunning,
      isBusy: app.steamCmd.isBusy,
      pendingCount: app.steamCmd.pendingCount,
      isInstalled: app.steamCmd.isInstalled,
      isAborted: app.steamCmd.isAborted,
      loginMode: app.steamCmd.loginMode,
      authState: app.steamCmd.authState,
      hasCredentials: app.steamCmd.hasCredentials,
    }, null, "");
  });

  app.put("/steamcmd/credentials", async (req, reply) => {
    const body = req.body as {
      username?: string;
      password?: string;
      loginMode?: string;
    } | null;
    if (!body?.username) {
      reply.status(400);
      return envelope(false, null, "INVALID_CREDENTIALS", "");
    }
    const loginMode = body.loginMode === "cached" ? "cached" : "password";
    if (loginMode === "password" && !body.password) {
      reply.status(400);
      return envelope(false, null, "INVALID_CREDENTIALS", "");
    }
    if (app.steamCmd.isBusy) {
      reply.status(409);
      return envelope(false, { message: "SteamCMD 队列尚未结束，不能更改登录设置" }, "STEAMCMD_BUSY", "");
    }
    app.steamCmd.setLoginMode(loginMode);
    app.steamCmd.setCredentials(body.username, body.password ?? "");
    const merged = app.steamCmdSettingsStore.merge({
      username: body.username,
      password: body.password,
      loginMode,
    });
    applySteamCmdSettings(
      app.steamCmd,
      merged,
      app.modScanPathStore.list().map((entry) => entry.modulePath),
    );
    return envelope(true, {
      message: loginMode === "cached" ? "凭据已设置（缓存登录模式）" : "凭据已设置",
      loginMode,
    }, null, "");
  });

  app.get("/steamcmd/log", async (req) => {
    const query = req.query as { tail?: string };
    const maxLines = parsePositiveInt(query.tail, 300, 10_000);
    const text = await app.steamCmd.getLatestLog(maxLines);
    return envelope(true, { text, source: "aggregated" }, null, "");
  });

  app.post("/steamcmd/login-with-code", async (req, reply) => {
    const body = req.body as {
      username?: string;
      password?: string;
      guardCode?: string;
      switchToCached?: boolean;
    } | null;
    const stored = app.steamCmdSettingsStore.load();
    const guardCode = body?.guardCode?.replace(/\s+/g, "").trim() ?? "";
    if (!guardCode) {
      reply.status(400);
      return envelope(
        false,
        { message: "请输入 Steam Guard 令牌验证码" },
        "INVALID_GUARD_CODE",
        "请输入 Steam Guard 令牌验证码",
      );
    }
    const username = body?.username?.trim() || stored.username.trim();
    if (!username) {
      reply.status(400);
      return envelope(
        false,
        { message: "请填写 Steam 用户名" },
        "INVALID_CREDENTIALS",
        "请填写 Steam 用户名",
      );
    }
    const password = body?.password || stored.password;
    if (!password) {
      reply.status(400);
      return envelope(
        false,
        { message: "令牌登录需要提供 Steam 密码（或先保存密码）" },
        "INVALID_CREDENTIALS",
        "令牌登录需要提供 Steam 密码（或先保存密码）",
      );
    }
    if (app.steamCmd.isBusy) {
      reply.status(409);
      return envelope(
        false,
        { message: "SteamCMD 队列尚未结束，请稍后再进行令牌验证" },
        "STEAMCMD_BUSY",
        "SteamCMD 队列尚未结束，请稍后再进行令牌验证",
      );
    }

    try {
      await app.steamCmd.loginWithGuardCode({ username, password, guardCode });
      const switchToCached = body?.switchToCached !== false;
      const merged = app.steamCmdSettingsStore.merge({
        username,
        ...(body?.password ? { password: body.password } : {}),
        ...(switchToCached ? { loginMode: "cached" as const } : {}),
      });
      applySteamCmdSettings(
        app.steamCmd,
        merged,
        app.modScanPathStore.list().map((entry) => entry.modulePath),
      );
      return envelope(
        true,
        {
          message: switchToCached
            ? "令牌验证成功，已写入登录缓存并切换为「优先缓存」模式"
            : "令牌验证成功，已写入登录缓存",
          loginMode: merged.loginMode,
          authState: app.steamCmd.authState,
        },
        null,
        "",
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Steam Guard 令牌登录失败";
      reply.status(400);
      return envelope(
        false,
        { message: msg, authState: app.steamCmd.authState },
        "STEAMCMD_GUARD_LOGIN_FAILED",
        msg,
      );
    }
  });

  app.post("/steamcmd/network/optimize", async (req) => {
    const body = req.body as { apply?: boolean } | null;
    const result = await optimizeSteamHosts();
    if (body?.apply === true) {
      if (app.steamCmd.isBusy) {
        return envelope(
          true,
          {
            ...result,
            applied: false,
            message: "SteamCMD 正在运行，测速已完成但暂未写入设置",
          },
          null,
          "",
        );
      }
      const merged = app.steamCmdSettingsStore.merge({
        hostOverrides: result.recommendedOverrides,
      });
      applySteamCmdSettings(
        app.steamCmd,
        merged,
        app.modScanPathStore.list().map((entry) => entry.modulePath),
      );
      const hitCount = Object.keys(result.recommendedOverrides).length;
      return envelope(
        true,
        {
          ...result,
          applied: true,
          message: hitCount > 0
            ? `已优选 ${hitCount}/${result.domains.length} 个 Steam 节点并应用`
            : "未能探测到可用直连节点，请检查网络或配置代理",
        },
        null,
        "",
      );
    }
    return envelope(true, { ...result, applied: false }, null, "");
  });

  app.post("/steamcmd/stop", async () => {
    app.steamCmd.requestAbort();
    const cancelledTaskIds = app.asyncTaskManager.cancelSteamCmdRelatedRunning();
    return envelope(
      true,
      {
        message: "已取消 SteamCMD 操作，将不再重试",
        cancelledTaskIds,
      },
      null,
      ""
    );
  });
}
