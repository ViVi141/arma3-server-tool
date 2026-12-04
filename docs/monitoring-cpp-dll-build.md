# DestinyServerMonitoring 原生 DLL 说明

> 关联：[architecture-v2.md](architecture-v2.md) · [README.md](README.md)  
> 更新：2026-12（对齐 v2 TypeScript 主线）

`DestinyServerMonitoring/` 是一个 Arma 3 **RVExtension**（C# + DllExport，输出原生 DLL），由 `mod/@a3st_monitor` 里的 SQF 通过 `callExtension` 调用，用来把游戏内的统计数据（对象数量、FPS、玩家击杀/死亡、上下线）送出游戏进程。

## v2 现状（请先读这一节）

| 项 | 状态 |
|---|---|
| DLL 构建 | 仅 Windows + Visual Studio，**不在 CI 中构建**，仓库不含预编译 DLL |
| DLL → 工具的传输 | 仍是 v1 机制：`FindWindow("A3-Arma3ServerTools-ProcessCommunicationModule")` + `WM_COPYDATA`。该窗口属于 v1 的 `MonitoringHost`，**v2 Node Service 没有这个窗口**，所以 DLL 发出的数据目前无人接收 |
| Service 侧入口 | `POST /api/v1/servers/:uuid/monitoring/ingest`（`{ "message": "<原 SQF 消息>" }`）已实现，解析 `ObjectManipulationNum` 与 `PlayerInfo`，但没有任何组件调用它 |
| 当前实际可用的统计 | Service 定时通过 RCon 采集在线人数/玩家（`POST /monitoring/collect`），FPS 与在线人数另见独立健康模组 `@a3st_health`（未压缩 PBO 心跳 + RPT 增量读取，见 CHANGELOG） |

结论：**在 v2 中启用监控不依赖这个 DLL**；它是遗留可选组件。保留源码是因为 SQF 侧与消息格式仍在使用。若要让 DLL 重新工作，需要把 `ArmaMonitoringService.cs` 里的 `SendMessage` 改为向 Service 的 `/monitoring/ingest` 发 HTTP 请求（需要带 `API_TOKEN`，并在 DLL 内配置服务地址），这一改动尚未做，也需要在 Windows 上实机验证。

## 目录

```
DestinyServerMonitoring/
  DestinyServerMonitoring.sln
  DestinyServerMonitoring/
    DestinyServerMonitoring.csproj   # C# + DllExport，输出原生 DLL
    ArmaMonitoringService.cs
mod/@a3st_monitor/                    # SQF 侧，写入游戏配置时按需部署
```

## 构建步骤（Windows，可选）

| 组件 | 说明 |
|------|------|
| Visual Studio 2022 | 含「使用 C++ 的桌面开发」工作负载 |
| .NET Framework 4.x 目标 | 项目为 legacy `DestinyServerMonitoring.csproj` |
| NuGet `UnmanagedExports` | 用于导出 `DllExport`（`packages.config`） |

1. 用 Visual Studio 打开 `DestinyServerMonitoring/DestinyServerMonitoring.sln`。
2. 配置选 **Release**，平台选 **x64**（与 64 位专用服务器一致）。
3. 生成后在 `DestinyServerMonitoring/DestinyServerMonitoring/bin/x64/Release/` 找到 DLL，重命名为 `DestinyServerMonitoring_x64.dll`。
4. 放到 Service 能找到的位置之一：`<Service 工作目录>/monitoring-server/` 或 `<数据目录>/bundled/monitoring-server/`。启用监控并执行「写入游戏配置」时，Service 会把它复制到服务器根目录（见 `packages/service/src/monitoring/deployment.ts`）。

## 部署逻辑

`deployMonitoringIfEnabled`（`monitoring.enabled` 或 `monitoring.modEnabled` 为真时）会：

- 把 `mod/@a3st_monitor` 复制到服务器目录；
- 找到 `DestinyServerMonitoring_x64.dll` 时一并复制，找不到只给出提示，不阻断写入。

## 故障排查

| 现象 | 可能原因 |
|------|----------|
| 统计页没有 FPS | 未部署 DLL，或（v2 现状）DLL 的传输窗口不存在；改用健康模组的 FPS |
| 写入配置提示「未找到 DLL」 | DLL 不在上述搜索路径；监控模组本身已部署，不影响其他功能 |
| `callExtension` 返回空 | 未加载 `@a3st_monitor`，或 DLL 位数与服务器不一致 |
