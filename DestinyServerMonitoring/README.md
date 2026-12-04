# DestinyServerMonitoring

Arma 3 RVExtension（C# + DllExport），供 `mod/@a3st_monitor` 的 SQF 通过 `callExtension` 调用。

- 构建、v2 现状与已知缺口见 [../docs/monitoring-cpp-dll-build.md](../docs/monitoring-cpp-dll-build.md)。
- 不属于 npm workspaces，不参与 `npm run build:*` 与 CI；ESLint 与 CI 均忽略本目录。
- **v2 注意**：DLL 仍通过 `WM_COPYDATA` 向 v1 的 `MonitoringHost` 窗口发数据，v2 Service 不创建该窗口，因此 DLL 采集的数据目前没有接收方。
