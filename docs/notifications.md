# 运维通知（Email 与 Webhook）

> 关联：[linux-server.md](linux-server.md) · [README.md](README.md)

运维事件（`/api/v1/ops/events`）中 **需人工介入** 与 **故障恢复** 两类会触发通知；普通更新成功只记事件，不通知。通知渠道在 Web 控制台「运维」页配置，保存立即生效，不修改任何实例的启动配置。

除运维事件外，Email / Webhook 还会发送**安全告警**（新来源 IP 首次认证、认证被限流、服务器可执行文件被修改），见 [security-hardening.md](security-hardening.md)。

所有渠道共享同一套可靠性规则：

- 事件与待发送记录在同一事务落盘，进程中断不会出现「有事件但丢通知」。
- 失败后按 1、5、15、60 分钟重试，耗尽后保留 `failed` 记录；关闭自动通知会暂停待发记录，显式「测试」仍可发送。
- 数据库只保存固定的失败原因码，不保存对端响应文本、URL 或凭据；通知正文会对已知秘密和 `password=`/`token=`/`Bearer` 等模式脱敏。
- Service 或主机整体离线时无法自行通知，请用外部 Agent 轮询只读接口（见运维页底部说明）。

## Email（SMTP）

| 项 | 说明 |
|---|---|
| 设置 | 运维页 → Email 通知：主机、端口、TLS 模式、用户名、发件人、收件人（最多 20 个） |
| 密码 | 仅通过环境变量 `A3ST_SMTP_PASSWORD` 提供，不进入数据库与浏览器 |
| TLS | `starttls`（默认，必须升级）、`tls`、`none`（明文，保存时需二次确认）；证书校验始终开启，最低 TLS 1.2 |

## Webhook

支持四种通道类型：

| 类型 | 环境变量内容 | 说明 |
|---|---|---|
| `generic` | Webhook URL（https） | 发送 JSON：`{ type: "a3st.notification", id, notificationKind, eventId, sequence, subject, text, createdAt }` |
| `discord` | Discord Webhook URL | 文本消息，截断到 2000 字符，禁用 `@everyone`/角色提及 |
| `telegram` | Bot Token（`123456:ABC…`） | 调用 `api.telegram.org/bot<token>/sendMessage`；通道上另需填写 `chatId`（数字 ID 或 `@频道名`） |
| `wecom` | 企业微信群机器人 Webhook URL | `text` 消息，按 UTF-8 字节截断；`errcode≠0` 视为失败 |

### 配置步骤

1. 在运维页「Webhook 通知」添加通道，填写**通道名**（小写字母/数字/`-`/`_`，最长 32 位）与类型，保存。
2. 设置页会显示该通道需要的**环境变量名**：`A3ST_WEBHOOK_<通道名大写，- 换成 _>`，例如通道 `ops-discord` → `A3ST_WEBHOOK_OPS_DISCORD`。
3. 在运行 Service 的环境里设置该变量（Linux 写入 `/etc/a3st/a3st.env`，参见 `pack-linux` 生成的示例；Windows 桌面端在启动 Service 的用户环境变量中设置），**重启 Service** 使其生效。
4. 点击「测试」，在发送记录里确认状态为「对端已接受」。

> URL 与 Bot Token 本身就是秘密：设置 API 拒绝任何 `url` / `token` 字段，`GET` 只返回「是否已配置」。通道名 `allow-http` 为保留名。

### 安全约束

- 默认只允许 `https`；URL 中不得内嵌用户名/密码。仅当接收端在受信任内网、且无法使用 https 时，才在服务端设置 `A3ST_WEBHOOK_ALLOW_HTTP=1`。
- **不跟随重定向**（3xx 视为失败），避免被跳转到内网地址；请求超时 10 秒。
- 管理员才能修改通道与触发测试；只读运维 Token 不能访问这些接口。

### API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/PUT | `/api/v1/ops/notifications/webhooks` | 读取 / 保存 `{ enabled, channels: [{ name, kind, chatId }] }` |
| POST | `/api/v1/ops/notifications/webhooks/test` | 入队测试消息，可选 `{ "channel": "name" }` |
| GET | `/api/v1/ops/notifications/webhooks/deliveries` | 最近 100 条发送记录 |

### 失败原因码

`WEBHOOK_SECRET_MISSING`（环境变量未配置）· `WEBHOOK_URL_INVALID`（非 https / 含凭据 / Token 格式错误）· `WEBHOOK_TLS` · `WEBHOOK_CONNECT` · `WEBHOOK_TIMEOUT` · `WEBHOOK_HTTP`（非 2xx，含 3xx）· `WEBHOOK_REJECTED`（HTTP 200 但应用层拒绝）· `WEBHOOK_SEND_FAILED`。
