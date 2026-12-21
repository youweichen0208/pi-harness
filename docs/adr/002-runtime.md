# ADR 002 · Worker 生命周期与权限

已接受，适用于 3.x。

## 活跃对话

[会话管理器](../../server/pi/managed-session.ts) 为普通对话和受限助手各启动独立 Node 子进程，使用 `process.execPath`。Electron 子进程带 `ELECTRON_RUN_AS_NODE=1`。Worker 用 `createAgentSessionRuntime()` 创建运行时，首次绑定与重新绑定时都要等待 `session.bindExtensions()`。正常退出前等待 `runtime.dispose()`，让在途凭据写入完成。

[进程池](../../server/pi/pool.ts) 默认容纳四个 Worker，启动和关闭中也计入。空闲五分钟回收。满额时优先回收最久未使用的空闲 Worker。全部忙碌时拒绝新请求，只向请求方列出其自身可见的忙碌对话。只读浏览不分配 Worker。

`agent_settled` 与 `isIdle` 共同确认主对话空闲。未决请求和弹窗还会阻止交接或回收。内置 TUI 使用随包的 Pi CLI、单独的 PTY 和交接期间有效的[宿主通道](../../server/pi/tui-wire.ts)。交接期间保留独占锁。SSH 关联、内嵌浏览器和桌面控制授权随原运行实例失效。

## 信任边界

[宿主](../../server/pi/identity.ts) 按连接绑定客户端、对话、运行实例、入口、项目、工具和模型。请求自报的身份不能改变绑定。拒绝重复请求 ID、过期连接、冲突身份和未授权操作。宿主执行敏感操作时还要复查项目、请求和当前授权。断开时撤销尚未完成的调用。

- [受限助手](../../server/pi/assistant-runtime.ts) 使用独立目录与环境。禁用用户资源、MCP、Codemode 和工具搜索。用 `tools` 与 `customTools` 显式授权，启动时同时核对已激活和已注册的工具。主进程用公开 `ModelRuntime` 处理 OAuth 刷新与文件锁。助手用内存 `CredentialStore` 按需取得选定模型的请求凭据。刷新令牌只留在主配置一侧。受限助手的请求监控通过 `registerNativeProvider` 包装流式回调实现，不注册任何扩展，保持 `extensions.length === 0` 启动断言不变。
- [请求监控](../../server/pi/request-collector.ts) 在普通聊天 Worker 中以隐藏、零工具扩展（`harness-monitor`, `hidden: true`）注册。它不代理流量、不改写请求，响应头仅采白名单字段。宿主在[遥测存储](../../server/pi/request-telemetry-store.ts)中按 `fork()` 连接身份覆写 `runtimeId`、`sessionId` 与权威 `actor`（含受限入口），并施加单条 16 KiB 体积上限与速率限制。监控告警只用于事后可观测性与回归守卫，不替代上述运行时安全边界。

## 验证

通过 [SDK 契约](../../tests/pi-contract-test.mjs)、[原生工具与用户命令](../../tests/pi-native-test.mjs)、[受限助手](../../tests/pi-restricted-test.mjs) 和 [TUI 交接](../../tests/pi-tui-test.mjs) 验证工具、权限与会话归属。
