# Linux 开服指南（v2）

> Service 与 SteamCMD 已支持 **Linux**；Release 提供内置 Web UI 的便携包；Electron 安装包仍为 Windows。  
> 关联：[v2-quickstart.md](v2-quickstart.md) · [first-server-guide.md](first-server-guide.md)

## 环境

- **发行版**：常见 x64 Linux（Ubuntu 22.04+、Debian 12+ 等）
- **Node.js** ≥ 22.12（仅开发/源码运行 Service 时需要；Electron 用户不需要）
- **依赖**：`tar`（解压 SteamCMD）、`ss`（UDP 端口检测，通常随 iproute2 安装）
- **路径**：服务器目录与 Workshop 路径建议英文/ASCII（与 Windows 相同约束）

## 快速开始（Release 便携包，推荐）

从 GitHub Releases 下载 `Arma3ServerTools-linux-<version>.tar.gz`。包内已含 Service、生产依赖与 Web 控制台，由 Service 直接托管前端，无需另行部署 Nginx 静态文件或 `dev:web`：

```bash
tar -xzf Arma3ServerTools-linux-*.tar.gz
cd Arma3ServerTools-linux-*
cp a3st.env.example a3st.env
vi a3st.env            # 至少填写 API_TOKEN；VPS 直接访问时改 HOST=0.0.0.0
bash start.sh
```

浏览器打开 `http://<服务器IP>:19580/` 即可操作（使用 `API_TOKEN` 登录，脚本用 `Authorization: Bearer`）。脚本默认 `HOST=127.0.0.1`；非 loopback 且未设置 `API_TOKEN` 时会拒绝启动。包内另附 `a3st.service` systemd 单元模板与部署 README。

维护者打包（产物同时由 release workflow 在 tag 时上传）：

```bash
npm run pack:linux
# → artifacts/linux/Arma3ServerTools-linux-<version>.tar.gz(.sha256)
```

## 快速开始（源码）

```bash
git clone https://github.com/ViVi141/arma3-server-tool.git
cd arma3-server-tool
npm ci
npm run build:service
npm run build:web:service   # base=/，由 Service 在根路径托管，深链刷新可用

export DATA_DIR="$HOME/.a3st-data"
export PORT=19580
node packages/service/dist/index.js
```

另开终端（或反向代理静态文件）：

```bash
npm run dev:web
# 浏览器打开 http://localhost:5173 ，API 代理到 19580
```

`GET /api/v1/health` 会返回：

- `platform`: `linux`
- `defaultServerExecutable`: `arma3server`
- `steamCmdBinary`: `steamcmd.sh`

## SteamCMD 与专用服务器

1. 控制面板 → **SteamCMD** → 填写 Steam 账号 → **下载 SteamCMD**（自动拉取 `steamcmd_linux.tar.gz`）
2. **安装/更新专用服务器** 到例如 `/opt/arma3server`
3. 确认目录内存在可执行文件 **`arma3server`**（Steam app **233780** Linux depot）
4. **首服向导** 或 **基本** 页将「可执行文件」设为 `arma3server`（或留空使用 Service 默认）

Linux 下 `app_update` 使用 `validate` 分支（无 Windows 的 `creatordlc` beta 参数）。

## 与 Windows 的差异

| 项 | Linux | Windows |
|----|-------|---------|
| 专用服二进制 | `arma3server` | `arma3server_x64.exe` |
| SteamCMD | `steamcmd.sh` | `steamcmd.exe` |
| 安装包 | 便携包 tar.gz（内置 Web UI）/ 源码 + systemd | Electron + NSIS |
| 进程启停 | `SIGTERM` / argv 解析 | `taskkill` / verbatim 命令行 |

## systemd 示例（可选）

便携包内已附带 `a3st.service` 模板（预设 `WEB_ROOT`/`DATA_DIR`，安装步骤见包内 README）；源码部署可参考以下示例：

```ini
[Unit]
Description=Arma3 Server Tools Service
After=network.target

[Service]
Type=simple
User=arma3
WorkingDirectory=/opt/arma3-server-tool
Environment=DATA_DIR=/var/lib/a3st
Environment=PORT=19580
Environment=HOST=0.0.0.0
ExecStart=/usr/bin/node /opt/arma3-server-tool/packages/service/dist/index.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

远程访问时务必设置 `API_TOKEN` 并配置防火墙。`HOST=0.0.0.0`（或其它非 loopback）且未配置 `API_TOKEN` 时，Service **拒绝**除 `/api/v1/health`、`/api/v1/actions` 外的管理 API。

`GET /api/v1/health` 会如实返回：

- `remoteAccessEnabled`：是否绑定非本机地址
- `authConfigured`：是否已设置 `API_TOKEN`
- `bindHost` / `bindPort`：实际监听配置

## 反向代理与 HTTPS（推荐）

公网不要直接暴露 `:19580`。在网关终止 TLS，并把管理流量转到本机 Service；网关可用后再用防火墙限制后端仅本机可达。

### Caddy 示例

```caddyfile
a3st.example.com {
  encode gzip
  reverse_proxy 127.0.0.1:19580 {
    # SSE / 长连接（SteamCMD 进度流）
    flush_interval -1
  }
}
```

### Nginx 示例要点

- `proxy_http_version 1.1` + `Connection ""`（或按 SSE 需求调整）
- 对 `/api/v1/steamcmd/stream` 等 SSE：关闭或拉长缓冲（`proxy_buffering off`）
- 上传限制：`client_max_body_size 100m`（与 Service PBO 上限一致）
- 鉴权：优先让浏览器/客户端使用 `Authorization: Bearer <API_TOKEN>`；URL 中的 `?token=` **默认已禁用**（会泄露到反代日志、浏览器历史和 Referer），请求会收到 `401 QUERY_TOKEN_DISABLED`；浏览器的 SSE 走一次性票据，不需要它。仅为兼容旧脚本时才设置 `A3ST_ALLOW_QUERY_TOKEN=1`，并在反代上脱敏 `token=`
- 同源：若 UI 与 API 同域反代，可减少 CORS 问题；跨域时需保留 CORS 与凭据策略
- 转发头：反代需传 `X-Forwarded-For` / `X-Forwarded-Proto`，并在 Service 设置 `A3ST_TRUST_PROXY`（见下）

### 信任反向代理（`A3ST_TRUST_PROXY`）

默认 **不信任** 任何转发头。此时 Service 看到的客户端 IP 是反代的 IP：

- 鉴权失败限流（20 次/分钟）会变成「所有用户共享一个额度」，一人连续输错即可让他人暂时无法登录；
- 登录 Cookie 不会带 `Secure` 标志（`X-Forwarded-Proto` 不被采信，以免被客户端伪造）。

经反代访问时请设置：

| 取值 | 含义 |
|------|------|
| `1`（正整数 N） | 信任最近 N 跳代理（单层 Caddy/Nginx 用 `1`） |
| `true` | 信任所有来源的转发头（仅当 Service 只能经反代访问时使用） |
| `127.0.0.1,10.0.0.0/8` | 仅信任列出的代理 IP / CIDR |
| 未设置 / `false` | 不信任（默认） |

### 无 Token 的本机模式

未配置 `API_TOKEN` / 管理员密码、且仅绑定回环地址时，Service 对 `/api/*` 额外要求：

- 拒绝 `Origin: null`（沙箱 iframe、`data:` 页面），也不返回对应 CORS 头；
- `Host` 必须是 `localhost` / `127.0.0.1` / `[::1]`，否则返回 `403 HOST_NOT_ALLOWED`（防 DNS 重绑定）。需要自定义主机名时用 `A3ST_ALLOWED_HOSTS=name1,name2` 放行。

一旦配置了 `API_TOKEN`，以上限制放宽（凭据本身即防线），Electron `file://` 界面与 Capacitor 可正常使用。**推荐始终配置 `API_TOKEN`**；Windows 桌面版首次启动会自动生成随机 Token。

Service 侧环境变量建议：

```bash
export HOST=127.0.0.1   # 仅本机，由反向代理对外
export PORT=19580
export A3ST_TRUST_PROXY=1   # 经单层反代访问时
export API_TOKEN='long-random-secret'
export WEB_ROOT=/opt/arma3-server-tool/packages/web/dist
```

## 限制

- **Electron 桌面壳** 未提供 Linux 安装包；请使用 Release 便携包（Service 自带 Web UI）或源码 + systemd。
- **监控 RVExtension**（`DestinyServerMonitoring`）若为 Windows DLL，Linux 上需单独编译或禁用监控模组。
- **BattlEye / RCon** 行为与 Windows 一致，但请在生产环境实测防火墙与端口。

