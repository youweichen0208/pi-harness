# ADR 004 · WebSocket 协议 v96

已接受。服务端与客户端分别从 [服务端版本](../../server/protocol-version.ts) 和 [浏览器版本](../../web/src/protocol-version.ts) 读取同一协议号。HTML 使用 `Cache-Control: no-store`，编译后的静态资源使用内容哈希。健康检查公开 `ok`、`piVersion`、`pid`。

## 握手与缓存

1. 浏览器在 `hello` 中发送 `protocolVersion`。服务端回复 `ready`，包含 `clientId`、`serverVersion` 和 `protocolVersion`。
2. 面对无版本或旧版本的 `hello`，服务端先回 `ready` 触发旧页面的刷新提示。保持连接与心跳。该连接不绑定工作台、接收插件广播或订阅快照，后续业务请求也会被拒绝。
3. v93 服务端可能先发快照。v95 及后续页面确认 `ready` 相容以前忽略业务消息，暂缓发送和重放。版本不符时保留未发送的草稿，提示刷新，避免反复重连。
4. 成功握手后按对话和序号校验增量。发现序号缺口时重取快照。发送状态不确定时按原 ID 查询回执，保留未知结果供用户判断。

## 工作台投影

`UiState.runtime` 保存 SDK 版本、运行实例、就绪状态、权限、冲突和 TUI 交接状态。`activity` 保存 Pi 生命周期事件、重试和压缩状态。v95 删除规划交互、任务、后台作业、子代理与产物列表相关消息。保留原生 `steer`、`followUp`、中止和清空队列。Worker IPC、浏览器协议和内置 TUI 通道分别校验身份。

改动时同步 [消息定义](../../server/protocol.ts) 与 [前端处理](../../web/src/use-chat.ts)，运行 `npm run check:protocol`、[版本握手测试](../../tests/version-handshake-test.mjs)、[刷新与草稿测试](../../tests/pi-version-browser-test.mjs) 和 [缓存测试](../../tests/static-cache-headers-test.mjs)。

v96 从请求监控 HTTP 类型中删除 v3.0.0 已不再产生的规划与子代理角色、细分统计及子代理元数据。历史遥测仍保留其用量与费用，读取时将退休角色归为 `unattributed`；旧 `subagents/<id>/*.jsonl` 的保留与清理规则不变。
