# 公网部署与安全加固

> 关联：[linux-server.md](linux-server.md) · [notifications.md](notifications.md) · [README.md](README.md)

## 先认清风险

管理凭据（`API_TOKEN` / 管理员密码）等同于**主机上的任意程序执行权限**：实例配置里的 `server.executable` 会被 Service 直接启动，再加上文件上传、SteamCMD、启动参数等入口。所以防护的重点只有一个——**别让别人拿到管理凭据，并在被拿到时尽快发现**。

## 推荐部署（按优先级）

1. **不要把管理面板暴露到公网。** 用 WireGuard / Tailscale，只让自己的设备访问。
2. 必须公网访问时：
   - Service 只监听 `127.0.0.1`，前面放 Caddy / nginx 提供 HTTPS；
   - 在反代层限制来源 IP，或加 Cloudflare Access / mTLS；
   - 设置 `A3ST_TRUST_PROXY=1`（或代理的具体 IP），否则限流与审计只能看到 `127.0.0.1`；
   - 在反代上拒绝带 `?token=` 的请求并对 `token=` 脱敏。
3. `API_TOKEN` 用 32 字节以上随机值，定期更换，不写进脚本或聊天记录。
4. 用**独立的低权限系统账户**运行 Service，不要用管理员 / root。
5. 防火墙只开放游戏 UDP 端口；RCon 端口限制来源 IP（BattlEye RCon 为明文协议）。
6. 备份放在 Service 所在主机之外。

## 内置的防护与告警

### 安全自检（`GET /api/v1/security/posture`）

Service 启动时会把自检结论写进日志（`[security:CODE]`），运维页「安全自检与审计日志」也会显示。只读取配置，不探测网络，不包含秘密。

| 代码 | 级别 | 含义 |
|---|---|---|
| `AUTH_MISSING_PUBLIC` | 严重 | 监听非回环地址却没有任何凭据（此时所有 API 请求都会被拒绝） |
| `TOKEN_WEAK` | 公网严重 / 本机警告 | Token 少于 24 位或字符种类少于 8 种 |
| `PLAIN_HTTP_PUBLIC` | 警告 | 监听非回环地址且未声明反代：凭据以明文 HTTP 传输 |
| `TRUST_PROXY_ALL` | 警告 | 监听非回环地址且 `A3ST_TRUST_PROXY=true`：端口若能被直连，`X-Forwarded-For` 可伪造 |
| `QUERY_TOKEN_ENABLED` | 警告 | 开启了 `A3ST_ALLOW_QUERY_TOKEN` |
| `CUSTOM_EXECUTABLE_ALLOWED` | 警告 | 开启了 `A3ST_ALLOW_CUSTOM_EXECUTABLE`，可执行文件不再受限 |
| `AUTH_NONE_LOCAL` | 提示 | 本机无鉴权模式 |

### URL 中的 `?token=` 默认禁用

URL 里的 Token 会进入反代日志、浏览器历史和 Referer，因此默认拒绝：即使 Token 正确，也返回 `401 QUERY_TOKEN_DISABLED`。请改用 `Authorization: Bearer`；浏览器的 SSE 使用一次性票据，不受影响。仅为兼容旧脚本，才设置 `A3ST_ALLOW_QUERY_TOKEN=1`（自检会持续告警）。

### 服务器可执行文件策略

`server.executable` 决定 Service 以什么程序启动游戏服，是拿到管理凭据后最直接的"远程代码执行"入口。因此默认强制：

- 最终路径（解析符号链接 / 目录联接后）必须位于该实例的 `serverDir` 之内；
- 文件名必须匹配 `arma3server*`（仅字母、数字、`_`、`-`），扩展名只能是 `.exe` 或无扩展名——`cmd.exe`、`powershell.exe`、`.bat`、`.ps1`、`.sh` 等一律拒绝。

策略在三处生效：保存配置（`PUT/PATCH` 返回 `400 INVALID_EXECUTABLE`，仅当 `executable` 值发生变化时检查，避免旧配置被无关编辑锁死）、启动前预检与启动流程（含无头客户端、维护启动）、进程管理器的 `spawn` 前最后一道闸。留空或使用 `arma3server_x64.exe` 等默认名不受影响。确需自定义程序时，在服务端设置 `A3ST_ALLOW_CUSTOM_EXECUTABLE=1` 整体关闭该策略（自检会以 `CUSTOM_EXECUTABLE_ALLOWED` 持续告警）。

### 管理审计（`GET /api/v1/audit?limit=100`）

- 位置：`<数据目录>/audit/audit.jsonl`（JSON Lines，5 MB 滚动，保留 4 份历史）。
- 记录：所有写请求（含失败）、认证失败 / 被限流（同一 IP 同一状态码 10 秒内只记一条）、新来源 IP 首次认证。
- 只记录**路由模板**（如 `PUT /api/v1/servers/:uuid/config`）、来源 IP、认证方式、状态码、User-Agent，**不记录请求体、查询串、实例 UUID 或任何凭据**。
- 只读运维 Token 不能访问审计与自检接口。

### 安全告警（Email / Webhook）

复用[通知渠道](notifications.md)，只要 Email 或 Webhook 任一启用就会收到；两者都关闭则忽略。与运维事件不同，安全告警不是可恢复事件，不写入事件流，也没有“恢复”通知。

| 触发 | 冷却 |
|---|---|
| 非本机 IP **首次**成功认证（含登录、Bearer 调用；重启后仍记得已知 IP） | 每个 IP 只发一次 |
| 认证失败过多、来源被限流（429） | 每个 IP 每小时一次 |
| `server.executable` 被修改（PUT / PATCH 配置） | 每个实例 60 秒 |

注意：
- 反代后若未设置 `A3ST_TRUST_PROXY`，所有请求来源都是 `127.0.0.1`，“新来源 IP”与限流都无法区分真实用户。
- 升级后的第一次，每个已在使用的远程 IP 都会触发一次“新来源”告警，属正常现象。
- 本机（回环）访问不会触发新来源告警。
