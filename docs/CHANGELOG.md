# 变更日志

格式基于各版本发布清单整理；详细条目见 [archive/releases/](archive/releases/)。

## [Unreleased]

## [2.0.0-beta.5] - 2026-12-18

- SteamCMD 令牌登录：修复 `SteamCmdManager.loginWithGuardCode` 重复获取互斥锁导致使用 Steam Guard 验证码登录卡死的问题，并补充回归测试。
- Steam 网络优化与代理：新增应用内 DoH 解析 + TLS 握手测速节点优选（`POST /api/v1/steamcmd/network/optimize`），无需管理员权限即可为模组信息获取与 SteamCMD 下载自动选择最优节点；支持在 SteamCMD 页配置 HTTP/HTTPS 代理（同时作用于 Web API 请求与 `steamcmd` 子进程）并支持一键复制 hosts 规则。
- 全项目稳定性与缺陷修复：修复定时重启 `resolveCronAction` 将 `restart`/`重新启动` 误判为 `start`、Linux 日志双流管道无 `{ end: false }` / `error` 监听导致崩溃、自动维护 `waiting_policy` 代次未递增卡死、健康检查会话竞态误回滚、监控库损坏恢复失效、`disable_mods` 传具体 `modIds` 误清空全部模组、模组扫描缓存脏读与嵌套路径折叠、日志尾读 UTF-8 截断乱码、RCon 串行队列与 CRC 校验、前端 `taskSucceeded(null)` 误报成功、`ConfigEditor` 游离对象编辑丢失、`SteamCmdView` 凭据保存与路径竞态、`TerminalOutput` 一次性 SSE 票据断连死循环、以及桌面端 `service:restart` 状态覆盖等问题。

## [2.0.0-beta.4] - 2026-12-14

- 难度设置：补齐第三人称视角三态选项（禁用 / 允许 / 仅载具），`tacticalPing` 改为 Arma 3 官方四态（禁用 / 仅 3D 视野 / 仅地图 / 3D 与地图同时显示）；命令面板新增第三人称直达条目。
- SteamCMD：新增一次性 Steam Guard 令牌验证登录并自动写入登录缓存（`POST /api/v1/steamcmd/login-with-code`），令牌仅内存使用不落盘、命令行与实时控制台输出双向脱敏，支持验证后自动切换「优先缓存」模式。
- 文案与配置语义修复：修正 `verifySignatures`、`allowedFilePatching`、`callExtReportLimit`、维护策略活动保护时段、向导 RCon 端口等语义错误或矛盾；默认值提示改为中文可读标签；`resetAll` 改为仅重置当前设置页管辖字段。
- 配置写入与页面修复：`motd` 改为按行拆分保留空格；接通 `beMaxPing` 与 4 项文件安全扩展/URI 数组；修复关闭 `logObjectNotFound` 漏写 `class AdvancedOptions`、`-enableHT` 重复输出、`exThreads` 改为位掩码下拉、`MaxCustomFileSize` 上限提升至 1 MiB、`ConfigEditor` 补齐保存/恢复默认/数组绑定、`UploadView` 失败进度条与 `ServerConsoleView` 同步横幅冲突。
- 首服引导优化：统一开服检查与启动拦截提示指向顶栏「应用更改」；`first_server_setup` 先写入初始游戏配置再安装服务端；`DashboardDeployTrack` 补齐「写入游戏配置」步骤与快捷按钮；首服向导支持中文路径行内提示、选填一次性 Steam 令牌与完成后自动跳转 SteamCMD 页；桌面端单机自动进入控制台。

## [2.0.0-beta.3] - 2026-12-04

- 安全：服务器可执行文件策略（`config/executable-policy.ts`）。`server.executable` 最终路径必须在 `serverDir` 内且文件名为 `arma3server*(.exe)`；保存配置返回 `400 INVALID_EXECUTABLE`，预检 / 启动 / 无头客户端 / `spawn` 前均拦截。`A3ST_ALLOW_CUSTOM_EXECUTABLE=1` 可关闭（安全自检新增 `CUSTOM_EXECUTABLE_ALLOWED` 告警）。

- 安全：无鉴权的本机模式拒绝 `Origin: null`（沙箱 iframe / `data:` 页面）并不再返回对应 CORS 放行头；回环绑定时校验 `Host` 为回环主机名，阻断 DNS 重绑定（`403 HOST_NOT_ALLOWED`，可用 `A3ST_ALLOWED_HOSTS` 放行）。配置了 Token 后保持 Electron `file://` / Capacitor 兼容。
- 安全：新增 `A3ST_TRUST_PROXY`（默认关闭）。默认按真实对端 IP 限流、不再采信客户端伪造的 `X-Forwarded-Proto`（登录 Cookie 的 `Secure` 仅依据真实协议或可信代理）；经反代部署时按文档开启，避免一人输错密码锁死所有用户。
- 安全：Windows 桌面端首次启动自动生成随机 API Token（旧版无 Token 的 Service 会随之重启对齐，游戏服进程不受影响）；设置页留空保存不再把本机 Service 置为无鉴权。
- 测试：新增 `app.origin-hardening.test.ts`、`trust-proxy.test.ts`，扩充 `origin.test.ts`。
- 配置校验：`PUT/PATCH /servers/:uuid/config` 在写 cfg 与落库前做结构校验（`config/validate.ts`）。越界端口、对象冒充字符串、超长字段、含 NUL 的路径、非法模组 ID/任务等返回 `400 INVALID_CONFIG`（`data.issues` 给出字段路径，`data.message` 为摘要），请求体不是对象时不再 500。仅校验已知字段，未知字段放行；数值字段兼容旧配置里的数字字符串。
- 工程：引入 ESLint 9（`eslint.config.mjs`，typescript-eslint + vue essential），CI 与 `ci-local.ps1` 增加 `npm run lint`；清理 15 处未使用的导入/变量。规则聚焦缺陷与 Google 风格关键项（`eqeqeq`、`no-var`、`prefer-const`、控制语句花括号），不做全仓库格式化；受保护维护目录暂时豁免 `curly`（历史单行嵌套写法）。
- 工程：覆盖率改为「棘轮」门槛（语句 76 / 分支 68 / 函数 83 / 行 77，原 90/80 门槛久未达标也未执行）并接入 CI（`npm run test:coverage`）；`session-store`、`origin`、`upload-safety` 单独要求 ≥90%，为 `session-store` 补 18 个用例（覆盖率 78% → 99%）。新增 `task-commands`（命令分发、维护命令拒绝路径、写配置/重启后续动作）、设置路由、`sync-state` 用例，`settings.ts`、`sync-state.ts` 加入单文件门槛。
- 文档：v1 遗留文档 `architecture.md`、`vue-electron-client-plan.md` 归档至 `docs/archive/`；重写 `THIRD-PARTY-NOTICES.txt`（v2 依赖清单）；`monitoring-cpp-dll-build.md` 改为 v2 现状，并注明 DLL 仍向 v1 `MonitoringHost` 窗口发 `WM_COPYDATA`、v2 Service 无接收方（遗留可选组件）；新增 `DestinyServerMonitoring/README.md`。
- 通知：新增 Webhook 通知通道（通用 JSON / Discord / Telegram / 企业微信群机器人），与 Email 共用「事件与队列同事务落盘、1/5/15/60 分钟重试、只存原因码」的可靠性模型。URL / Bot Token 只通过 `A3ST_WEBHOOK_<通道名>` 环境变量提供，API 拒绝带秘密的字段；默认仅 https、不跟随重定向、10 秒超时；Discord 禁用提及。新增 `GET/PUT /ops/notifications/webhooks`、`POST .../webhooks/test`、`GET .../webhooks/deliveries`，运维页新增 Webhook 面板，详见 [notifications.md](notifications.md)。
- 安全：URL 中的 `?token=` 默认禁用（`401 QUERY_TOKEN_DISABLED`，`A3ST_ALLOW_QUERY_TOKEN=1` 可临时兼容）；Web SSE 不再回退到把长期 Token 放进 URL，`a3st-invoke.ps1` 不再附带 `?token=`。
- 安全：新增部署安全自检（`GET /security/posture`，启动日志与运维页展示：公网无鉴权、弱 Token、明文 HTTP、`A3ST_TRUST_PROXY=true` 公网直连、`?token=` 兼容开启）。
- 安全：新增管理审计日志（`<数据目录>/audit/audit.jsonl`，`GET /audit`）：记录写请求、认证失败、新来源 IP，只存路由模板与元数据，不存请求体/凭据；新来源 IP 首次认证、认证被限流、`server.executable` 被修改时通过 Email / Webhook 发送安全告警。详见 [security-hardening.md](security-hardening.md)。

## [2.0.0-beta.2]

- 定时任务页修复打开卡顿：`MaintenancePlanner.list` 无发现记录时零磁盘扫描，有记录时仅扫描当前实例且跳过 Bikey 读取（`skipBikey`）；组件卸载时清理维护批次轮询定时器。
- 定时任务与维护页交互简化：置顶常用「内置计划 / 自定义 Cron 任务」并提供快捷预设，未启用维护策略时折叠进阶表单，补充时区/星期快捷选项与三步维护指引。
- 工坊模组下载后自动复制 Bikey：`download_mods`、`import_mods_html` 及定时模组更新在下载完成后自动失效缓存并将适用模组的 `.bikey` 部署到服务器 `Keys` 目录（遵循 `autoCopyBikey` 配置）。
- Service 517 用例（1 跳过）；本地 CI 通过。

## [2.0.0-beta.1]

- **进入 Beta**：按阶段 2 出口（换图、模组、远程主控）对外标记 `v2.0.0-beta`。
- 关于页 / 连接页 / README（中英文）更新为 Beta 口径与能力说明。
- 文档索引、`known-issues`、`v2-quickstart` 版本线改为 beta。
- 继承 alpha.29：模组浅扫 + 摘要合并 + 短缓存。
- Service 513 用例（1 跳过）；本地 CI 通过。

## [2.0.0-alpha.29]

- 模组扫描加速：列表改为浅扫（仅 `addons`/`keys`），`GET /mods` 附带 `bikeySummary`，打开页不再二次全量扫描。
- 进程内短缓存（约 45s，按路径与 Keys 指纹失效）；「扫描刷新」走 full 并清缓存。
- Service 513 用例（1 跳过）；本地 CI 通过。

## [2.0.0-alpha.28]

- 模组页：打开即自动扫描并显示列表（`GET /mods` 与「扫描刷新」一致使用 `skipSize`），避免 Windows 上因体积递归导致空白、只能手动刷新。
- 模组页：加载态覆盖列表区域；未配置扫描路径时提示前往设置。
- Service 507 用例（1 跳过）；本地 CI 通过。

## [2.0.0-alpha.27]

- 安全：配置/Steam/BattlEye/游戏 cfg 写盘 `0o600`；`install-linux-systemd.sh` 强制 `a3st.env` 600。
- 安全：API 鉴权失败按 IP 限流（20 次/分钟 → 429）；RCon 会话 key 改为密码摘要；Steam 短密码也脱敏。
- 资源：RCon 握手中途 `disconnect` 立即清定时器并拒绝挂起 Promise；删除服务器时 `dropRconSession`。
- Service 507 用例（1 跳过）；本地 CI 通过。

## [2.0.0-alpha.26]

- Linux RCon：写入大小写 `beserver*.cfg`、复制 `.so`、启动前清理 `_active_`；默认/冲突端口改为避开 game/Steam/BE（优先 game+3）；首条命令序列号从 0 起，修复 Linux BattlEye 登录后无响应。
- SteamCMD：Guard 批准后完整成功日志不再误判为 `waiting_guard`（`update_server` 假失败）。
- Linux 部署：新增 `scripts/install-linux-systemd.sh`（便携包 `install-systemd.sh`），支持用户级 systemd（无需 root）与 `--system`。
- Service 500 用例（1 跳过）；本地 CI typecheck / test / build:service / build:web 通过。

## [2.0.0-alpha.25]

- 工程：`npm run clean` 改为跨平台 `scripts/clean.mjs`，去掉 Windows 下不可用的 `rm -rf`。
- CI：根 `typecheck` 覆盖 web 与 desktop；本地 `ci-local.ps1` 将 `TEMP/TMP` 固定到 `.tmpbuild/esbuild-temp`，避免 Windows esbuild 清理临时目录 Access denied。
- 仓库卫生：从索引移除 `DestinyServerMonitoring/.vs/.../.suo`。
- 文档：`architecture-v2.md` 对齐当前 Material Design 3 主题（删除已下线的 ark/demo 描述）；`known-issues.md` ISSUE-06 更新为 electron-builder 26 + `after-pack.cjs`。
- Service 496 用例（1 跳过）；typecheck（api-client/service/web/desktop）与 build:service / build:web 通过。

## [2.0.0-alpha.24]

- 定时任务页交互对齐用户心智：迁移弹窗改为任务表格 + 人话策略摘要（不再展示 JSON）；保存即同步调度器，顶栏「保存」与页内按钮等效，成功只提示一次，同步失败明确“已保存、未同步”。
- 旧配置被默认值补全时明确提示补全项，不再静默降级；任务 ID 改名行内提示“保存后按新任务创建”；删除任务需确认并说明未保存可恢复。
- Cron 即时校验：与后端同一 croner 库，中文错误 + 下次运行预览，保存前拦截非法表达式，避免“保存成功但任务被同步器跳过”。
- 迁移前置条件缺项时提示并定位策略面板；确认后显示“已标记待停用”；不可勾选项 hover 说明差额；规则说明折叠；错误统一内联呈现，“门禁”改为“可执行”。
- Service 写盘健壮性：配置、运维库、监控库与健康模组统一走 `replaceFile`，Windows 上目标文件瞬时被占用（EPERM/EBUSY）时删除后重试，不再把一次偶发占用变成 500 或事务失败。
- Service 496 用例（1 跳过）、Playwright 194 用例全绿。

## [2.0.0-alpha.23]

- 修复从旧版本升级后定时任务页无法加载：旧配置存在但结构残缺（如维护策略只有 `enabled`）时逐字段校验并按默认值回退，编辑器不再因非数组的时段字段崩溃。
- 旧任务动作归一化与后端调度器同规则（数字 1/2/3、中文启动/停止/检测/更新模组/检查模组）：旧更新 Cron 正确显示、迁移提示可触发，保存不再静默改写任务语义。
- 任务缺 `taskId` 时回退对象 key，跳过无效条目；新增升级兼容 E2E 回归。
- Service 493 用例（1 跳过）、Playwright 193 用例全绿。

## [2.0.0-alpha.22]

- 修复启用 BattlEye 后多个 RCon 实例反复登入：新增按实例复用的 RCon 会话池（单飞登录、串行命令、失败冷却、空闲断开），仪表盘/监控/远程控制共享同一次登录；监控采集合并为单次往返，dashboard 增加 20 秒缓存节流。
- 修复软件内「连接远程控制」无效：启动参数补充 `-bepath` 指向实例 BattlEye 目录并复制运行时文件，`BEServer*.cfg` 真正生效；启动前自动刷新 BattlEye 配置。
- RCon 端口与游戏端口相同时自动偏移（BattlEye 要求独立端口），配置写入端与客户端共用同一推导；前端默认 `rconPort=2303`、首服向导取游戏端口±1，RCon 页显示实际端点与失败原因。
- `RconClient` 并发 `connect()` 共享一次握手，`disconnect()` 立即结算挂起命令，避免假死与 `Not connected`。
- Service 493 用例（1 跳过）、Playwright 192 用例全绿。

## [2.0.0-alpha.21]

- 签名工作台：逐 PBO 签名覆盖与公钥内容比对、七类明确状态、AND/OR 组合筛选、本服已启用待处理视图、复制/CSV 导出、显式批量公钥部署并复扫。
- 无人运行与独立健康：无人组合预览与缺失任务阻断；独立 `@a3st_health` 未压缩 PBO 心跳；RPT 增量/轮转/多实例读取；在线与 FPS 未知不写 0。
- 受保护维护：逐服策略模板、时区窗口与跨午夜、活动保护、10/5/1 分钟广播；共享物理目录与同 ID 独立副本；全局 SteamCMD 队列与维护锁；六步有备份原位更新与回滚，故障后需人工显式释放。
- 运维闭环：备份仅保留最近一批成功批次、预算超限每批次一次告警、检查点重启恢复；旧更新 Cron 需预览确认后停用并同步调度器，非更新任务不变。
- 事件与 Agent 接口：独立 `a3st_operations.db`、游标事件与 30 天保留、只读 Token（仅 3 个 GET）、SMTP 设置与测试邮件、失败按 1/5/15/60 分钟重试。
- 新增维护、健康、事件、签名工作台的 Playwright 用例与 UI 异常载荷防御；Service 479 用例（2 跳过）、Playwright 192 用例全绿。

## [2.0.0-alpha.20]

- 新增 Linux 便携包（Release 资产 `Arma3ServerTools-linux-<version>.tar.gz`）：内置 Service 与 Web 控制台，解压后 `bash start.sh` 即可在 VPS/小主机上用浏览器操作；附带 `a3st.env.example`、systemd 单元模板与部署 README。
- 新增 `build:web:service`（`--base /`）：修复 Service 根路径托管时多级路由（如 `/console/:id/:tab`）刷新后静态资源 404 的问题；打包脚本会校验 base，防止误用相对路径产物。
- Release 流水线新增 Linux 构建 job（构建并上传 tar.gz + sha256）；CI 增加打包脚本回归。

## [2.0.0-alpha.19]

- 修复已同步模组仍显示「有更新」：比对时优先读 Steam `appworkshop_107410.acf` 的 `timeupdated`，下载成功后再写入 `.a3st-synced` 并刷新目录时间，避免作者包内旧 mtime 误报。

## [2.0.0-alpha.18]

- 安全依赖：`electron-builder` 升至 26.18（`afterPack` 恢复 service `node_modules`），并用 overrides 钉住 `tar` / `builder-util-runtime` / `minimatch` / `glob`；`npm audit` 归零。

## [2.0.0-alpha.17]

- SteamCMD 支持「优先缓存登录」（只传用户名，省略密码）；Guard 等待时不再自动重试。
- 定时任务新增「检查/更新模组」：禁更窗外发现启用模组有更新时，先停全部服务器再下载并重启先前在跑的服。
- 模组 HTML 导入 `mode` 真正生效（仅下载 / 合并启用 / 替换启用）；PBO 上传加固文件名与大小限制。
- 非 loopback 绑定且未配置 `API_TOKEN` 时拒绝管理 API；健康检查如实反映绑定与鉴权；补充反向代理说明。

## [2.0.0-alpha.16]

- 修复安装包启动报 `Cannot find package 'fastify'`：electron-builder 退回 25（v26 会剥离 extraResources 里的 service `node_modules`）。

## [2.0.0-alpha.15]

- 修复桌面端点「启动」后 ArmA3 服务器控制台窗口不显示：Service 无控制台，子进程需 `detached:true` 才能新建窗口（等效 `.bat` 的 `start`）。

## [2.0.0-alpha.14]

- CI runner 固定为 ubuntu-24.04，修复 Playwright 1.60 不支持 ubuntu26.04 导致的 E2E 安装失败。
- 依赖安全升级：Electron 33→45、electron-builder 25→26、vitest 4.1.8→4.1.12，`npm audit` 归零（含 tar critical 等 172 条 Dependabot 告警）。

## [2.0.0-alpha.13]

- 复用已有本机 Service 时记录监听 PID；退出与「保存并重启」会释放端口，避免撞端口或孤儿残留。
- 监控库初始化失败时读写改为安全跳过，不再拖垮查询路径。

## [2.0.0-alpha.12]

- Windows 重启后若服务没有托管控制台页面，桌面壳不再把 HTTP 404 当成界面；端口占用会重试，并回退到本地页面。
- 切换服务器实例时重载任务与设置页，避免把上一套任务配置写进当前配置。
- 去掉已弃用的 `tsconfig` `baseUrl`，并显式设置 `rootDir`。

## [2.0.0-alpha.11]

- 修复 Windows CI：SteamCMD 孤儿进程清理改用 `-EncodedCommand` + `Get-Process`，避免 PowerShell stdin 挂死导致测试超时。

## [2.0.0-alpha.10]

- 移动端 Capacitor：LAN cleartext / CapacitorHttp；壳层底栏与动作条折叠；连接单击即连；日志/工坊手机布局；E2E 改用 data-testid。
- Linux 被控部署与静态 UI `WEB_ROOT` 解析增强；Console 日志与 SteamCMD 取消/锁修复（随主线累积）。

## [2.0.0-alpha.9]

- 配置了 API Token 时仍允许加载静态 UI（`/`、`/assets/*`）；Electron「本机」连接自动同步被控 Token，避免打开就 `Unauthorized`。

## [2.0.0-alpha.8]

- Electron 安装包优先从 `http://127.0.0.1:<port>/` 加载 UI；控制台路由同步打包；隐藏默认 File/Edit 菜单；连接主机后白屏修复。
## [2.0.0-alpha.7]

- SteamCMD「取消当前操作（不再重试）」：杀进程后禁止内部/solo 重试，并取消相关异步任务；工坊页按钮同步强化。
- 模组页新增「更新/下载选中」与「仅更新有更新的模组」入口（按勾选 / outdated 子集下载，非整库）。
- Electron：web `base` 固定相对路径；界面 `did-fail-load` 时回退到本机 Service 静态页，缓解关进程后再开空白窗。

## [2.0.0-alpha.6]

- `PUT/PATCH ?writeCfg=true` 真正调用 `writeAll` 落盘 server.cfg（修复 #9）。
- `write_cfg` 的 `class Missions` 只写 `missions[0]`，备选列表留在工具配置（修复 #13 / #11 任务不一致）。
- clone/整包导入清零或校验 `processById`；进程身份校验匹配 `-name=<uuid>` / `-port`（修复 #10）。
- 保存配置时保留 manifest `configName`；`GET /servers` 优先返回 `server.configName`（修复 #11）。
- 补全 `GET /actions` 的 taskActions / restEndpoints；新增 `DELETE /tasks/:taskId` 与 SteamCMD abort，可真正中止 `download_mods`（修复 #11 / #12）。

## [2.0.0-alpha.5]

- 去掉 `asarUnpack` 通配（Release 在 monorepo 下会因 `packages/api-client` 路径校验失败）；preload 仍用 asar 内 CJS。
- 修复 `switch_mission`：将目标任务置顶为 `Mission1`，并写入游戏 cfg（此前仅 append、不改顺序）。

## [2.0.0-alpha.4]

- Electron preload 改为 CJS，修复「被控设置仍显示 Web 模式」`electronAPI` 未注入。
- 被控设置可返回「主机连接」；控制台右上角改为「登出」。
- 配置类页面与任务页补页内「保存」；工坊模式顶栏也可保存。

## [2.0.0-alpha.3]

- Electron 打包窗口改回 `file://` + preload，本机不再被当成浏览器（选目录 / 被控设置可用）；连接 API 仍走 `:19580`。
- SteamCMD 下载失败时带上 CDN 地址，并提示检查 hosts / 代理。

## [2.0.0-alpha.2]

- 安装包内嵌 Service 补齐 `undici` 等生产依赖（修复启动时报 `ERR_MODULE_NOT_FOUND`）。

## [2.0.0-alpha.1]

- Electron 安装包改为通过本机 Service（`http://127.0.0.1:19580`）打开界面，修复连接页 `Failed to fetch`。

## [2.0.0-alpha] — v2 主线

- **技术栈**：Vue 3 + Electron + Node.js（`@a3st/service`）替代 WinForms + C# `Agent.Host`。
- **控制面板**：连接本机/远程被控服务、多服控制台、配置包编辑与「写入游戏配置」。
- **HTTP API**：Fastify `/api/v1`，与 v1 Agent 能力大体兼容（以 `GET /api/v1/actions` 为准）。
- **文档**：新增 [v2-quickstart.md](v2-quickstart.md)；索引与 README 标明 v1/v2 分界。
- **界面用语**：统一「保存 / 写入游戏配置 / 开服检查」；模组页「导入模组」「已选」等。

## [1.6.0] — v1（WinForms）

- **ServerConfigSession 架构**：内存模型为唯一真相；`Patch` 即时更新；`ConfigPersistenceService` 按 UUID 串行落盘；启动列表仅读 manifest 摘要。
- **快照策略**：默认「写入服务器前 + 后台异步」；可在 **服务器** 菜单关闭或改为保存前；设置持久化于 `ui-settings.json`。
- **异步 API**：新增 `WriteAllAsync`、`StartAsync`、`StopAsync` 等异步方法，提升 UI 响应性。
- **并行处理**：配置文件并行写入（`Task.WhenAll`），减少 I/O 等待时间。
- **数据库优化**：批量插入玩家信息，显著提升监控性能；进程验证添加 2 秒超时，避免 UI 阻塞。
- **窗口布局**：优化最小尺寸（820→780），调整分割比例（34%→30%），增加设置面板空间。
- **模组表格**：移除冗余的 Workshop ID 列，重新分配列宽，改善长文本显示。
- **按钮整合**：模组面板 9 个独立按钮整合为 4 个分组（2 个下拉菜单 + 2 个直接按钮），减少视觉混乱。
- **文本简化**：主要按钮和状态文本更简洁（"保存到工具"→"保存配置"，"应用到服务器目录"→"写入服务器"）。
- **托盘提示**：首次最小化到系统托盘时显示气球提示，改善功能发现性；简化 UUID 显示。
- **功能开关**：`PerformanceFeatures` 类支持性能优化的受控发布；扩展 `UiPerformanceProbe` 支持详细性能指标追踪。
- **配置快照**：按 `AutoSnapshotMode` 在保存/写入前可选自动备份（默认写入前）；概览页可手动备份、恢复与删除。
- **开服体检**：概览页一键检测 SteamCMD、模组路径、Bikey 就绪、启动命令行长度、Keys 目录等；报告可复制。
- **Bikey 就绪视图**：模组页显示已启用模组的 🟢🟡🔴 统计，支持「复制缺失 Bikey」仅处理未复制的已启用模组。
- **Agent 能力补全**：`disable_mods`、`PATCH config`；读-改-应用链条统一（Session 失效、`write_cfg`=SaveAndWrite、`writeCfgAfter`/`restartAfter`、REST/上传 `?writeCfg=true`）。

## [1.5.0]

- **A3ST 配置包**：`config/{uuid}/` 分片存储（`manifest.json`、`mods.json` 等）；旧版 `config/{uuid}.json` 自动迁移。
- **保存与应用分离**：「保存到工具」只写配置包；「应用到服务器目录」写 `server.cfg` 等；「启动」不再自动写 cfg。
- **同步状态**：仅「已保存 / 未保存」；不再跟踪游戏目录 cfg 手改漂移。
- **性能**：大模组列表下保存/应用/刷新加速（快照、扫描、启动参数构建等优化）。
- **预检**：无 `server.cfg` 时启动被阻断并提示先应用。
- **Agent**：`save` / `write_cfg` / `start` 语义与 GUI 对齐（见 [config-workflow.md](config-workflow.md)、[agent-capabilities.md](agent-capabilities.md)）。

## [1.4.2]

- 修复仅启用服务器模组时 bikey 不会自动复制的问题。
- 新增「复制全部 Bikey」按钮，可手动对当前扫描列表批量复制。
- bikey 改为只复制不删除；扫描模组时若开启自动复制则同步全部模组；多余密钥不影响服务器运行。

## [1.4.1]

- 修复模组 bikey 签名状态检测与自动复制逻辑不一致（递归查找、复制后文件名判断）。
- Agent：Kestrel HTTP API、能力发现 `GET /api/v1/actions`、配置 CRUD、文件上传、异步任务、SteamCMD/游戏日志读取等（见 [agent-capabilities.md](agent-capabilities.md)）。

## [1.4.0]

- UI 迁移 AntdUI；顶栏与响应式布局；设置 dirty/baseline；模组扫描受保护路径容错；带时间戳安装包等。

## [1.3.0]

- 监控与统计增强、定时任务与导出相关改进（详见归档发布说明）。

## [1.2.x]

- 1.2.3：稳定性与回归修复。  
- 1.2.2 / 1.2.1 / 1.2.0：WinForms 分层、RCon、模组、SteamCMD 等能力补齐。

## [1.1.x]

- 1.1.1 / 1.1.0：开源发布准备、文档与打包流程。

## [1.0.0]

- 去 DevExpress、.NET 10 分层重构后首个公开发布基线。

---

## 发布操作

版本号：`Directory.Build.props` 中的 `Version`。

```powershell
.\scripts\build-release.ps1
```

打 tag 示例（维护者，需先提交版本与文档变更）：

```powershell
git tag -a v1.5.0 -m "Arma3 Server Tools v1.5.0"
git push origin v1.5.0
```

完整清单见 [archive/releases/release-v1.5.0.md](archive/releases/release-v1.5.0.md)。
