# 核心架构

## 原生上下文边界


会话由 pi 1.7.0 原版 SDK 创建。WebUI 只桥接用户输入、原生事件和界面交互；普通本地会话通过可关闭的后台命令扩展复用原生 bash，不注入终端状态消息。原生配置文件、技能、用户扩展和官方 MCP/Codemode/tool_search 由 pi 加载。WebUI 设置支持显示偏好、界面插件可见性及原生配置管理；Extensions 管理用户明确选择的包；系统提示词页编辑用户选择的原生 SYSTEM/APPEND/上下文文件，空闲时原生 reload，下一次请求由 SDK 应用变化；来源、文件校验与运行中保存见 [系统提示词架构](architecture-system-prompt.md)。新会话、切换、恢复和重载共用同一个原生运行时工厂。历史 transcript 不会改写。

> 改代码前必读。本文档覆盖快照驱动、协议单源、安全边界、多对话并发等全局架构决策。

## 快照驱动

Pi 1.0 工具结果的 `nestedCalls` 投影为独立子调用记录（参数、状态、耗时与错误），不会伪造成顶层助手调用。工具返回的 image 块作为图片保留；工具执行增量和结束事件传递 `parentToolCallId`。虚拟模型快照保留用户选择的 `model` 并附带 SDK `session.routedModel`，模型控件显示实际路由。

模型编辑器只修改聊天模型和表单拥有的字段；保存时保留 image/classifier 条目、operations、headers、采样及其他未知字段。不同 operation 可以使用相同模型 ID。已保存的密钥不回传表单，留空表示保留服务器上的密钥。`model-config-preservation-test.mjs` 覆盖实际读写路径。

账号登录由 `server/provider-auth.ts` 桥接公开 `ModelRuntime.login/logout`。浏览器仅收到授权 URL、设备码或请求提示，凭据由 SDK 保存；响应同时匹配 requestId/promptId，取消和 dispose 中断待处理请求。OpenAI ChatGPT 登录的稳定设备 ID 来自 SDK SettingsManager。模拟 OAuth 回归不证明真实账号授权成功；浏览器回归验证授权码提交、取消及中英文展示。

模型选择目录共用 `server/provider-catalog.ts` 的精确 provider ID 策略，仅过滤 `openai-codex`：`ModelAdminService` 的内置状态（管理与首次引导共用）及自定义目录、`ClientSession.listModels`、节点 Agent 的 models 投影、`/model` 枚举。策略不作用于 SDK 注册、配置读写、认证存储或当前／历史模型投影，不自动迁移或切换模型。普通 `openai` 的 ChatGPT OAuth 继续使用原生认证桥。回归：`tests/provider-catalog-test.mjs`；弹窗搜索、草稿与响应式布局见 `tests/model-config-ui-test.mjs`。

OpenAI 代理由 `server/openai-proxy.ts` 在服务启动时安装，默认关闭。配置经同源、共享口令保护的 `/api/openai-proxy` 读写，按版本拒绝过期保存，原子写入 `<dataDir>/openai-proxy.json`；不属于项目或对话，代理地址不进入模型上下文。仅接受不含凭据的 HTTP/HTTPS 代理 URL，用户自行填写端口。分流 Dispatcher 仅代理默认 TLS 端口上的 `api.openai.com`、`auth.openai.com`、`chatgpt.com`，其他地址交还原 Dispatcher；失败不自动回退直连。启用时使用同一 Undici 版本的 fetch、WebSocket 和 Dispatcher，覆盖 OAuth 交换/刷新、Responses SSE 与旧 Codex WebSocket，不修改 SDK 或进程代理环境变量。保存后需重启服务以清除 SDK 缓存的长连接，`/reload` 不生效；浏览器授权页仍使用浏览器自身网络。`tests/openai-proxy-test.mjs` 用隔离 CONNECT/TLS/WebSocket 夹具验证真实 SDK OAuth 刷新、网络分流、鉴权和重启持久化，`--browser` 验证表单；不验证真实账号登录或地区可用性。

- **服务端是唯一事实源**：每次 SDK 事件后节流 60ms 推快照（`UiState`），浏览器只按快照渲染。重连只需重发 `get_state`。
- **增量快照（协议 v2）**：持久化消息内容不可变 + 对象引用稳定，`emitSnapshotNow` 用 O(n) 指针等同性遍历检测追加式增长——能追加则发 `snapshot_delta`（轻字段 + `appended` 尾部，baseRev 链），中途变更/截断/切会话/强制 resync 回落全量 `snapshot`。前端 reducer 按 rev 链合并，缺口触发防抖 `get_state`；背压下 delta 与 snapshot 同样可丢弃，丢包靠 rev 链断裂自愈。`get_state` 恒返全量。回归：`snapshot-delta-test`。**测试适配**：等「动作后快照」的测试必须同时接受 snapshot_delta（参照 conv-cwd/vision-bridge 的 rev 链合并写法）；连接后的首个快照恒为全量。
- **WS permessage-deflate**：WebSocketServer 开启压缩（threshold 16KB），大会话多 MB snapshot 线上传输降数倍；小消息（notice/心跳）不压省 CPU。
- `/restart` 仅重建当前对话的原生运行环境，重新加载扩展代码并清除扩展内存状态；复用原 SessionManager，保留当前历史分支、模型、思考档位和手动终端，其他对话继续运行。任务或恢复操作进行中时拒绝重启；准备新运行环境失败时保留旧会话。重启期间拒绝项目/会话切换，新环境就绪后重新绑定扩展 UI 并推送快照。它不会重启服务端进程，也不会发起模型请求。
- `/reload` 使用带 `conversationId`、`requestId` 的 `reload_status` 事件发送运行中及完成状态，包含资源数量、名称、耗时和加载诊断；前端按请求更新同一条对话事件，不通过通用 notice 浮层。事件保存在当前标签页的 sessionStorage，刷新后仍可查看，不写入 Agent 上下文。
- **多标签页序列化共享**：emit 把同一消息对象发给客户端的所有 socket，index.ts 用 WeakMap 按对象身份缓存 stringify 结果——N 个标签页共享一次序列化，新 snapshot 即新对象自动失效。
- 序列化时**对象引用稳定**：`uiMessageCache` + 消息数组签名比对，消息没变就不重建数组，前端 `React.memo` 因此能跳过整条消息——**不要**破坏这个缓存（stable id、引用复用）。缓存使用完整内容指纹与原生 entry ID；同时间戳、相同前缀或内容相同的不同条目保持独立身份。指纹按不可变原生消息对象复用，plan 历史投影使用相同 entry 身份。
- 强停恢复在销毁、创建和绑定扩展的异步边界检查对话是否仍有效；删除或关闭期间失效的 runtime 会清理，异步 `session_start` 晚到的资源也会收到最终 shutdown。
- `UiState` 携带 `thinkingLevel`（当前生效）和 `availableThinkingLevels`（当前模型实际支持的级别，SDK 会把集合外的请求静默就近钳制——UI 只能启用这些，否则用户点"低/中"看起来"改不了"）。

### `message_delta` 实时增量通道

活动对话的 bash / bash_task 与 write / edit 通过可选 `toolCall`（bash 同时兼容旧版 `commandCall`）随增量发送调用草稿，客户端按调用 ID 替换。bash 生成中最多显示命令开头 512 个字符，参数结束时使用快照相同的大小限制。write / edit 的草稿是**累计参数预览**：`serializeChangePreview` 裁剪超预算的字符串字段（`content` / `edits[].oldText` / `edits[].newText`）与数组长度，保持 JSON 可解析（整串截断会让前端 `JSON.parse` 失败、卡片空白），超预算时置 `argumentsTruncated`；`toolcall_start` / `toolcall_end` 必发，中间 `toolcall_delta` 按每对话 60ms 节流（`changePreviewDue`，跳过的增量不影响 seq 链，下一份预览自带最新全文）。执行状态仍由工具生命周期确认。回归：`tests/write-stream-ui-test.mjs`、`tests/unit/change-preview.test.ts`。

`message_update` 事件 → 只对**活动对话**推 `message_delta`（`conversationId` + 每对话单调 `seq` + `messageId = stream-<ts>`（与 `serializeStreamingMessage` 的稳定 id 一致）+ 实时 usage + 剥离 `partial` 后的 thinking/text delta）。它**不经 snapshot 通道**——`send()` 背压只丢 snapshot，增量永远可达，大会话不再因背压停更。前端 `applyMessageDelta`（`web/src/message-delta.ts` 纯函数、不可变——StrictMode 双调 reducer 会把原地 mutation 加倍）patch `streamingMessage` + `stats.tokens`；seq 缺口触发防抖 `get_state` 重同步；snapshot 权威收敛。首个增量先于快照到达时，新建流式消息必须带 `role: "assistant"`，确保思考块和命令归入同一回复，避免快照补齐前出现空白头部与间距跳变。

输入框用量入口使用 SDK `getSessionStats()` 的当前上下文总量、窗口大小和累计 token 用量；每条 assistant 消息仍序列化其模型返回的 `input/cacheRead/cacheWrite/output`。弹窗只显示上下文窗口总量与缓存命中率，后者按 `cacheRead / (input + cacheRead + cacheWrite)` 计算。模型接口不返回「系统提示、工具、对话、附件」四类上下文精确值；`server/context-breakdown.ts` 保留归一化估算供协议数据使用，界面不展示分类估算。缓存数据不能推断服务商缓存失效的具体原因。

同时：delta 活跃期（1.5s 内有增量）snapshot 降为**事件驱动检查点**——agent_settled 立即 flush，tool_execution_end 立即推状态并在 60ms 内合并快照；纯文本和思考增量直接更新客户端，其他流式事件触发 2s 兜底（增量负责流畅度、快照只做边界校准）。单测：`tests/unit/message-delta.test.ts`。

### Codemode 持久展示记录

协议 v52 的 `UiState.codemode` 从当前持久分支定位最近真实用户请求，保留压缩前的调用元数据与当前运行详情。它不属于模型上下文，不修改 `messages` 或原生 JSONL。新请求替换记录，自动提醒不重置；切分支、恢复及刷新以权威快照为准。详情见 architecture-plugins.md「原生 Codemode 卡片」。

### `tool_delta` 同协议

SDK `tool_execution_update.partialResult` 是累计输出快照，服务端发送 `replace: true`，前端替换当前工具输出（包括空快照），避免重复拼接。`bash_execution_update` 才是真正的增量，保持追加。两条路径均保留浏览器输出长度上限。协议版本 22 要求旧前端刷新。


也带 `conversationId` + `seq`，与 message_delta 共享同一每对话单调序列（`conv.deltaSeq`）；前端按对话 Map 追踪 seq，仅活动对话缺口触发重同步（后台对话切回时 snapshot 收敛）。

### 协议版本协商

`hello` 可带 `protocolVersion`，`ready.serverVersion` 回带运行中 pi-harness 包的版本（不是 pi SDK 的 `VERSION`，底栏也显示此值）；前端比对协议不一致时显示持久刷新横幅（应用原地更新后「界面新的/WS 旧的」混跑防护）。常量在 server/ 与 web/ 各一份 protocol-version.ts，`check:protocol` 校验两份一致——改协议时必须同步 bump。

## 全局缓存预热（Pi 1.6.0）

`cache-warming.ts` 只调整原生全局 `cacheWarming` 的缺省读取：没有明确值时使用 `streaming`，显式 `off` / `streaming` / `idle` 保留；项目配置不能开启付费预热。界面通过 `set_cache_warming` 请求原生 SettingsManager 持久化，并串行同步普通、Wiki、后台及 SSH 的已加载会话；新创建与替换的会话也登记，dispose 时注销。原生 SDK 负责调度，宿主不增加预热模型请求。

快照 `runSettings.cacheWarming` 是全局模式，`stats.cacheWarming` 投影原生状态、原因、nextWarmAt 与本会话费用。费用只从原生 SessionManager 的 `usage/kind=cache_warm` 累计，范围与原生 `getSessionStats()` 一致，已包含在总费用中；不会写第二份账本或插入聊天记录。`entry_appended` 更新快照，但预热用量不能重置任务静默计时或伪造任务活动。输入框用量详情打开时，每 5 秒发送所属 conversationId 的 `get_cache_warming`；关闭、切会话或卸载即取消，隐藏页面不发送。

回归：`tests/cache-warming-test.mjs`（原生设置优先级、并发写入、普通/Wiki/SSH 同步、费用与活动隔离、持久历史及 SSH 退出竞态，零模型请求）。

## 协议单源（types.ts 是 re-export shim，不再手工同步）

`server/protocol.ts` 是唯一事实源；`web/src/types.ts` 用 `export type * from "../../server/protocol"` 全量再导出（纯类型，构建时擦除），前端本地类型（FileListing/ToolStatus）附在 shim 下方；FileContent 直接从 ServerMessage 提取。

新增/修改任何消息：只改 `protocol.ts`，然后在 `server/index.ts` 的 `dispatch` switch 和 `web/src/use-chat.ts` 的 `onmessage` switch 各加一个分支。注意 protocol.ts 必须保持**纯类型导出**（不能加 const/function 等运行时代码，否则破坏 type-only 前提）；`npm run check:protocol` 守护这两个不变量。

## 安全边界

- **默认只绑 loopback**（`PI_WEB_HOST`，默认 `127.0.0.1`）：本地个人工具不暴露到网络；局域网/容器需显式 `PI_WEB_HOST=0.0.0.0`（docker-compose.yml 已内置，Docker 端口映射才能工作）。
- **WS 升级做 Origin/Host 同权威校验**（`server/index.ts` 的 `originAllowed`，`WebSocketServer({ noServer: true })` + 手动 `handleUpgrade`）：Origin 存在时其 hostname+**有效端口**必须与请求 Host 一致（浏览器里 `example-host:8445` 与 `example-host:9443` 是不同源）；非浏览器客户端（无 Origin）放行；`PI_WEB_ALLOW_ORIGINS` 白名单绕过（dev:server 已内置 `http://localhost:5173,http://127.0.0.1:5173`，反代场景自配）；`PI_WEB_ALLOW_HOSTS` 可选严格 hostname 白名单。**不要**加回「本地任意端口放行」——那正是提案要修的洞。
- **quiesce 准入控制**（`AgentService.quiesce/unquiesce`）：进入排空后**拒绝一切新工作**——新 prompt（native slash 命令例外，纯配置无 token）、new_chat、edit_message 分支/派生、switch_session；存量运行继续跑完。已知 clientId 仍可 attach 看存量（发 notice 提示），**全新客户端 attach 抛 `QuiesceRejectedError` → index.ts 以 4403 关 WS**，浏览器重连循环在 unquiesce 后自动恢复。
- **控制 socket**（`server/control-socket.ts`）：CLI 的 `server status|quiesce|unquiesce` 经本地 mode-0600 unix socket / Windows 命名管道（`\\.\pipe\pi-harness-<port>`）与运行中进程通信，`status` 报告真实 socket 数（`noteSocketOpen/Close`，index.ts 维护）、active/pending 计数、quiesce 状态；无鉴权 HTTP 端点。
- **provider headers 不下发浏览器**（`models_config` 不再携带 `headers` 字段，可能含 Authorization/API key）：`saveModelConfig` 保存时若 config 无 headers 则保留旧值（`prevHeaders`）。`UiProviderConfig.headers` 已从 protocol.ts / types.ts 删除，前端没有任何地方编辑 headers（仅 apiKey 经独立消息 `set_provider_api_key` 走浏览器）。
- **dev 兼容**：vite :5173 代理 /ws 到 :8788 时 Origin(:5173) ≠ Host(:8788)，靠 `PI_WEB_ALLOW_ORIGINS`（dev:server 内置）放行，勿删。

## 主题

只有一套固定主题，写死在 `web/src/styles.css`（浅色底 + Inter/IBM Plex Mono 自带字体 + 深色代码/终端区块），没有主题选择、切换事件、`/api/themes` 路由或用户自定义主题目录。`web/src/theme.ts` 现在只保留 `buildTermTheme()`（把 `--term-*` CSS 变量转成 xterm 调色板）供 `TermXterm.tsx` 在终端初始化时读取，以及一个未使用的 `THEME_CHANGE_EVENT` 常量占位。

## 多对话并发

- 每客户端 `convs: Map<convId, Conversation>`，**每个对话一个独立 `AgentSessionRuntime`**：`new_chat` 新建 runtime + 新 session 文件（旧对话继续在后台跑，不中断）；`switch_conversation` 只换 `activeId`（不碰其他 runtime）；`runtime`/`session` 访问器指向当前活动对话。**对话按项目归属**：`conv.cwd` 即所属项目，每个项目各自的活动对话互不干扰。
- **`set_cwd` 不再重建当前对话**——改为切到目标项目自己的对话（该项目最近活动的那个；没有则新建一个并恢复该项目最近的持久会话）。
- **「运行的对话」列表生命周期**（每个对话 `listed` / `promptedSinceActive` / `lastActiveAt` 三字段）：
  - 入列：活动对话仍在流式输出、等待恢复、执行 Bash 命令或等待投递命令完成通知时，切到后台（new_chat / switch_conversation / set_cwd）→ `listed=true`；
  - 留在列表：后台跑完不移出（用户可能还没看结果）；
  - 移出：打开它（切为活动）→ 没有继续对话（期间没发过 prompt），没有上述待处理工作且项目已满 8 个实例 → 切走时 `displaceActive()` 返回它，`removeConversation` 释放 runtime（会话已持久化，历史列表仍可恢复）。
- 新建普通会话只复用当前项目的空白会话；其它项目缓存的空白运行实例不参与复用，避免新建时跳回先前项目。浏览器回归：`tests/project-new-chat-test.mjs`。
- 上限 `MAX_OPEN_CONVERSATIONS = 8` **按项目计**，满额时仍可切到已有对话或其他项目。需要创建本项目第 9 个实例时提示容量已满。
- 所有对话共享**一个 ModelRuntime**（首个对话创建时播种，`makeRuntimeFactory` 传入复用）——顶栏换模型对全部对话生效。**消息序列化缓存（msgIds/uiMessageCache/签名）按对话隔离**：两个对话可能产生相同的 (role, timestamp) 键，共享会串号。
- `snapshot` 带 `conversationId`；`conversations`（ServerMessage）推当前活动对话及当前项目已入列的后台对话。新对话尚未落盘时，活动项仍可在左栏显示；`switch_conversation`（ClientMessage）只在同项目内切换。
- 删除历史会话（`delete_session`）的保护条件按“真实占用”区分：正在流式输出或有待发队列的对话拒绝（活动对话提示先停止任务，后台对话点名后台任务）；**活动对话可以直接删除**，服务端先自动离开它（本项目中最近活跃的其它对话，没有则新建空白对话）再释放 runtime 并删除记录，不再要求用户手动切走（回归：`tests/delete-session-terminal-test.mjs`）；**只有仍在运行的 PTY 才因终端拦截**：首次删除被拒绝并点名终端标题，同时开启 15 秒确认窗口，窗口内再次删除即关闭这些终端并删除对话（终端页签属于后台对话、用户无法到达，硬性拒绝会把会话永久锁死，issue #194）。已退出终端只剩滚动回放，不阻塞删除。退出终端仍参与 `displaceActive()` 的保活判断（用户可能还要看输出）。回归：`tests/delete-session-terminal-test.mjs`（已退出终端可删、活终端首次拒绝并点名、确认重试后删除、活动对话经兄弟对话与新建空白对话两条路径删除）。
- `switch_session`（恢复持久会话）会为目标会话创建独立 runtime，再按上述生命周期把当前对话移到后台；若目标会话已在运行列表中则直接复用其 conversation，绝不因打开历史记录中断当前生成。回归测试：`tests/switch-session-background-test.mjs`。`edit_message` 默认在同一会话文件内分支重问，用户可选择派生新文件（见 [会话树](architecture-session-tree.md)）；`dispose` 遍历销毁全部对话；attachSink 重连时补推 conversations。
- 前端：左栏「运行的对话」区（≥1 个时显示，活跃高亮、流式绿点），MessageList 以 conversationId 为 key 强制切换重挂载。
- `/new` 直接调用 SDK `runtime.newSession()`：生成新的 SDK 会话 ID 和文件路径，旧会话历史与标题保留，可手动恢复；新会话的消息、上下文、用量和任务从空状态开始。Web 只复用 conversationId（终端本来就属于项目工作区，不随 `/new` 变化）并同步模型与思考档位，不复用旧会话文件、不自建重置分支、不扣减 SDK 统计基数。“新对话”按钮创建独立 runtime，允许原对话在后台继续。`/compact` 直接调用 SDK `session.compact(args || undefined)`，压缩规则与摘要由 SDK 负责。`conversations.activeId` 先于新快照到达时，消息、用量和任务进度只展示与活动对话 ID 匹配的快照；等待期间禁止发送，并安排 `get_state` 补取快照。回归：`tests/new-chat-context-test.mjs`（mock 模型 + 浏览器延迟快照，零 token）；`tests/native-session-commands-test.mjs` 复用无浏览器模式进入 CI，校验新会话身份、旧历史保留、取消、重复新建及重新打开。

## 其他桥接

### 工具结束实时状态（`tool_status`）

普通聊天在工具真正开始时复用现有 `tool_status` 发送 `running: true`。顶层调用的开始通知只携带身份与状态，嵌套调用沿用已有参数摘要。结束通知为 `running: false`，结果到达前工具行显示执行已结束，后台命令优先使用对应进程的生命周期。

服务端 `onEvent` 监听 `tool_execution_start/end`（AI 调工具路径，注意区别于 `bash_execution_update`——那是 `!cmd`/终端直接执行路径专属）。`tool_execution_end` 触发时立即推 `tool_status`（toolCallId/toolName/isError/exitCode/durationMs），**先于** toolResult 快照落盘——浏览器 tool 卡片随即从「执行中」切到「已结束 · 等模型 · 耗时」，一眼区分「命令还在跑」vs「命令完了在等模型响应」。退出码统一优先读取 `structuredContent.exit_code`（含 0），其次是旧 `details.exitCode`，仅旧错误结果回退文本正则；`tool_execution_start` 时刻记在 `conv.toolStartTimes`（按对话隔离）算真实执行耗时。前端状态回落到权威 toolResult；`toolStatuses` 在结果落盘后清除，仅为 27a 命令卡保留当前 transcript 中 bash 的实测耗时，切换会话或工具移出 transcript 时清除。历史无计时记录时显示未知，不估算执行用时。

### Agent Execution Trace（默认开启）

`server/execution-trace.ts` 默认通过原生 inline extension 的 `before_provider_request`、`after_provider_response`、`provider_stream_event` 与 SDK 生命周期事件记录执行 trace；`PI_TASK_TIMINGS=off/0/false` 停止新采集。Trace 不进入模型上下文，不保存提示词、工具参数、header 值或响应正文，但 session/run/request/tool/model 标识和时间仍属于非匿名 metadata。宿主 prompt accepted 使用独立 hostRequestId，SDK agent_start 使用随机 runId，并由宿主 `onEvent` 注入 conversationId，因此排队或自动续接的 run 也保留会话归属；host request 的映射仍可单独标记为 ambiguous。provider request、assistant timestamp、toolCallId/parentToolCallId 分层关联。response 只在同 session 唯一活动请求下归属，stream 另校验 provider/api/model；SDK 1.6.0 的 message 事件对象身份不稳定，使用经契约测试验证的 assistant timestamp 回退。并发、乱序或缺 hook 写 `ambiguous`/`unmeasured`，不猜测归属。

所有耗时使用单调 wall clock；model/tool/host 采用分层区间并集，不把并行工具或嵌套宿主处理重复累加，也不把 wall time 称 CPU。`task_e2e`、`agent_active`、`queue_wait` 分开，模型与工具之间的空档只称 gap。trace 同时报告已识别请求覆盖率；完全不可见的内部请求不在分母中。首次助手输出事件为 SDK 报告的非空 delta（文本、思考或工具参数）或 toolcall_start，新记录通过 firstOutputKind 指明具体类别。根工具缺少结束时间时，工具并集及依赖该区间的未归因时间均标记未测量。每个 session 最多保留 50 个内存 run，registry 最多 32 个 session；每 run 的 Host 在线聚合保留每类最慢 10 个样本（旧 measureHost 路径最多 2048 条）、512 个 request、1024 个 tool 和 32 个 response attempt；run 外的 request/tool 分别最多保留 512/256 条，宿主请求最多 256 条。请求／工具截断、旧 Host 记录截断、请求归属歧义或请求区间不完整会把受影响的精确聚合降级；新 Host 在线聚合的样本裁剪不影响完整区间并集。受影响的指标降级为 `null + unmeasured/ambiguous`，同时保留 observed lower bound，不能显示成 0。

`server/trace-store.ts` 将 run_start、provider_request、tool_end、run_settled 以 JSONL 写入 `<dataDir>/traces/`，文件名是 sessionId 的 SHA-256 前缀，权限为私有目录/文件，不提供任意路径读取。重启后未闭合 run 显示 `interrupted`；合法末尾截断可恢复，中间损坏转为 quarantine，原文件不删除。完整旧 run（包括历史 interrupted）原子压缩，活跃 run 不压缩；2MiB 是单文件压缩触发阈值而非严格字节保证，全局超过 64MiB 时优先删除最旧的非当前 session 文件。写盘失败只降级 trace 并发送一次 warning，不进入 Agent/SDK 事件链。`persistence` 中的 appendAttempts/appendedRecords/compactions/prunedFiles 是纯数值计数器，供容量与开销验收使用，不包含正文。

内置浏览器发现快照已失效时，工具结束记录使用 `status: "stale_snapshot"`、`isError: false`，保留本次耗时。模型需重新读取页面或截图。缺少必填参数和真正的执行异常仍按 SDK 错误处理。

协议 v74 的 `trace_get` 默认读取当前原生 Session。响应按交接顺序列出历史段标识；选择历史段时服务端从当前对话的祖先链解析标识，读取该 Session 的 Trace 与交接时分支上的正文。单段导出使用面板选中段，普通斜杠导出使用当前段。协议 v75 的整链导出按钮及 `/trace-export conversation` 按最早祖先到当前段的顺序，将各段详细 Trace 脱敏后逐段写入同一 JSON 的 `sessions` 数组，复用受控临时下载。协议 v76 支持 `/trace-export conversation html` 和面板 HTML 下载，逐段写入离线时间线与转义后的详细元数据，复用单段 HTML 的运行视图和 CSP。两种整链格式均只含调用元数据；当前段与祖先段均按 sessionId 读取全部保留 run，历史重开后的新 conversationId 不再过滤旧 run。过期 `trace_chain_export.sessionId` 返回明确错误通知，不生成下载。顶栏 Trace 和 `/trace` 打开 `TraceWorkbench`：run 筛选、聚合指标、模型／工具／宿主时间线及调度 gap；运行中每 2 秒刷新。`/trace-export` 和标题栏 HTML 按钮下载包含 transcript 与 Trace 的本地静态 HTML；所有不可信字段均转义，CSP 禁止脚本与外部资源。`/trace-export json` 或 JSON 按钮只下载 trace metadata，明确标注非匿名；与 OMP 的 transcript/Timeline/Trace 导出相似，但本实现额外区分 onEvent、snapshot 与 WS 宿主归因，不提供公网分享。

协议 v64 增加 `session_export`。`/export`／`/export html` 调用原生 `exportToHtml()`，包含完整会话树、系统提示词和工具定义/结果，可能含其他分支及敏感上下文；`/export jsonl` 调用 `exportToJsonl()`，只包含当前分支。Web 不接受任意输出路径，`session-export.ts` 在生成前校验 client/conversation/session 归属、源文件大小、Entry 数和单客户端并发，再写入 `<dataDir>/exports/` 的唯一私有文件并检查最终大小。随机短期单次 token 绑定三类归属；HTTP 原子消费后以 attachment 文件流下载，完成、中断、超时、会话替换或 TTL 后清理，不能在应用 Origin 内预览执行 HTML。原生导出与 Trace 导出互不混用，均不调用模型。

`PI_TASK_TIMINGS_OUT` 另外在优雅停机时输出按 client/session 分离的完整内存 JSON。快照管线 `SnapshotTimings` 默认 `summary`，只记录有界 duration/count；`PI_SNAPSHOT_TIMINGS=1/detail` 才逐报文执行 `Buffer.byteLength` 并统计 bytes。契约回归为 `tests/execution-trace-test.mjs`，浏览器与恢复回归为 `tests/trace-browser-test.mjs`（含下载 HTML 的离线浏览器安全验收）；真实文件系统故障、120-run 压缩和重开回归为 `tests/unit/trace-store-reliability.test.ts`，导出攻击矩阵为 `tests/unit/trace-export.test.ts`。

### 模型／工具静默状态（`agent_silence`）

服务端在运行中连续 3 分钟没有 SDK 事件时，按 `conversationId` 推送 `agent_silence`，并根据正在执行的工具区分模型等待和工具运行。任意后续 SDK 事件会发送 `active` 清除状态；重连时重放仍有效的静默状态。浏览器忽略工具静默事件，只为模型静默在输入框上方显示状态行，同步输入框和底栏，并持续更新时间。浏览器只为纯文本、无工具调用的模型静默轮次提供用户点击的手动重试；宿主不自动重发。前后端排除原生压缩和重试阶段，服务端核对当前用户轮次及工具记录，中断后再次检查归属才发送。WebSocket 心跳只表示浏览器与本机服务连接正常，不代表模型接口已响应。

长时间持续输出思考时不再显示额外时长警告（#126），用户仍可使用输入框的停止按钮；真正没有 SDK 事件的静默状态继续按上述规则显示。思考菜单单独提供「关闭」档：「极简」仍开启思考预算，部分 Anthropic 兼容服务会忽略预算。

### 当前任务进度（`taskProgress`）

服务端只在当前用户轮次至少调用一次工具后，从权威 transcript 推断当前任务；纯聊天的 taskProgress 可以为空，右栏根据可见待办和后台任务显示列表或空状态；运行但尚无工具步骤时显示 Running 与尚无步骤说明，不创建任务。任务概览使用服务端 title/status，保留未完成计划等待、失败和截断语义；仅有 Codemode 记录时不推断整体成功。相邻工具调用组成步骤，工具结果决定完成或失败；流式回复期间工具已完成但模型尚未继续时保留“正在分析请求”步骤；settle 后仍无结果的调用视为已结束但未执行（中断或丢失），所在步骤记为失败（提示“有工具未执行”），不显示完成，也不再停留“执行中”。短句“继续”等沿用上一条实际任务请求作标题。任务耗时从用户消息时间算到 `agent_settled`；恢复历史时用消息时间回退。`taskProgress` 随全量和增量快照传递，ID 来源于原消息 ID，切换对话不会串进度。前端右栏优先展示原生或兼容历史计划的清单；无计划的任务按工具步骤归并为阶段行（task-progress-view.ts 的 progressPhases/phaseSummary，复用计划行样式），不虚构计划。进度与输出始终挂载并共用滚动区域；输出通过 task-outputs.ts 从当前任务步骤的成功 write/edit 工具结果收集，按工具 ID 去重、按路径合并，不包含只读文件和工作区其他改动。详情见 ui-design.md「进度与输出」。

任务展示由本轮工具调用归并出的执行阶段推导，不推断完成；已移除内置 plan 扩展；可识别的旧内置 plan 调用及结果不再显示卡片，原始会话保留，第三方同名工具继续显示。

### 输出长度上限（#143）

最后一条助手消息的 `stopReason === "length"` 表示回答被输出额度截断；有正文、只有思考或完全空内容均保留可见提示。`agent_settled` 仍表示运行结束，但不代表回答完成：有任务时复用 `failed` 状态，已成功的工具步骤不改为失败，原生计划快照不改写。后续正常助手回复可清除本轮截断失败判定。纯聊天不虚构任务。

提示区显示本轮实际输出 token 用量和自动恢复结果，不提供手动调整额度入口。正常非空正文或只有思考的 `length` 在原生恢复稳定结束后最多自动续接两次，保留正文、思考和工具结果，不提高额度、不重发原问题。续接前确认 SDK projection 仍保留目标 assistant；projection 缺失、续接请求报错或 provider 拒绝思考回放时以 `failed` 停止。完全空回复、没有正文或思考、包含未完成工具调用或原生恢复失败时不自动续接。连续续接仍耗尽后只显示回复未完成；最终已停止的部分正文仍提供「准备继续」，追加普通后续请求到草稿，保留已有输入，由用户发送；不承诺断点续写。

### 重复输出保护与有界续接（#173 / #174）

`run-recovery.ts` 为每个原生会话管理恢复；`repetition-detector.ts` 按助手消息及内容块检测 text/thinking，位置在非活动会话流式投影过滤之前。尾窗最多 8192 个 UTF-16 字符，至少 1024 字符；检测 1–256 字符周期、至少 20 次且占尾窗 95% 的连续重复，每 256 字符检查，连续两次命中才中止。正文代码围栏排除，工具参数和结果不检测。确定性周期守卫不声称覆盖所有语义循环。

检测命中后使用绑定 conversation 的 `interruptRun`，保留 SDK `aborted` 语义及强制重建兜底。等原中断完成后唯一定位已落盘的失败 assistant；只在该消息没有 toolCall、会话 idle 且归属未变化时通过原生 `appendContextEdit(id,null)` 和 `refreshContext()` 隔离。原日志保留，当前上下文、压缩和分支摘要不再使用该消息；不删除此前正常工具调用与结果。首次异常通过可见 `pi-harness:run-continuation` custom message 从已有进度恢复，第二次仍中止隔离，但不续跑。不得直接使用底层 `agent.continue()`，也不得在 `agent_settled` 回调内立即发起新 run，否则原 abort 会等到恢复结束。

每个真实用户请求最多 length 续接 2 次、重复恢复 1 次、正常 stop 且只有非空 thinking（无正文和工具调用）时 no-text 恢复 1 次，连同既有工具文本自动提醒共享 3 次宿主自动动作额度。原生 SDK 工具循环、压缩与重试不计入此宿主次数。次数和可见状态保存在不进入模型上下文的 `pi-harness:run-recovery` custom entry 中，按当前分支恢复；页面重连不清零，进程重启不自动启动任务。新用户请求重置次数，自动消息不重置。

用户停止撤销待续接；队列、原生恢复、历史操作、外部修改、运行时重建与 quiesce 阻止自动动作。没有明确未完成证据的普通 `stop` 不续跑。仅有思考的 stop 通过原生 custom message 请求最终答复，不将思考改写为正文，不重放工具。无正文兜底提示保留原思考展开入口；历史恢复不自动重启。`runRecovery` 快照独立于 SDK `recovery`；`auto-recovery` 消息跳过问题导航和用户轮次计数。运行设置提供默认开启的 `repetitionProtection`，保存在原生会话 custom entry，明确需要大量重复内容时可关闭。

验证：`tests/run-recovery-test.mjs` 使用真实 SDK、本地 SSE 和 WS 检查截断次数、正文/思考重复、工具结果保留、原始日志及上下文隔离、停止、后台归属与开关；单测覆盖分块、尾换行、围栏和协调器竞态。真实 Windows 网关故障仍需脱敏事件回放，不能用模拟服务通过代替现场验收。

#145 验证边界：SDK 1.5.0 在同模型、未发生压缩的普通后续请求中回传 thinking；Anthropic 有签名块原样保留，无签名块按适配器规则转换。普通「继续」不会提高预算；模型切换或原生压缩／溢出恢复仍可能改变上下文，WebUI 不绕过原生处理。`tests/output-limit-context-test.mjs` 使用本地 Anthropic 兼容接口验证签名／无签名回传、相同预算反复截断，以及显式提高同步额度后的请求。回归：`tests/output-limit-test.mjs`（真实 SDK、本地模拟接口、中英文浏览器）、任务进度与空消息过滤单测。

### 长时间工具执行

当前实现没有通用的 20 分钟工具看门狗，也没有 `PI_WEB_TOOL_TIMEOUT_MS` 执行逻辑。工具期限由原生工具或脚本显式设置；正常长任务不因静默提示自动中止。用户停止继续使用 `interruptRun` 与 abort 超时后的 Runtime 重建机制。


### 扩展 UI 桥

每个 Conversation 独立拥有 `WebUIContext`。widgets/statuses/notice/dialog、关闭事件、临时标题和输入替换均携带 conversationId。浏览器只显示当前对话的状态和弹窗，后台请求显示项目/对话来源，点击后经既有 Wiki/文件草稿保护切换。标题不改持久会话名称。

弹窗 ID 使用 UUID。响应必须属于活动对话和当前 UI 上下文，且值符合请求类型；缺失归属、过期、重复、跨对话响应无效。协议 v35 要求旧页面刷新。select/confirm/input 支持 signal/timeout，confirm 取消返回 false，其他返回 undefined；提前 abort 不发弹窗，每个结束路径清理监听器/timer。editor 使用多行确认；custom 立即返回 undefined；getEditorText 返回空字符串。setEditorText/pasteToEditor 只替换所属对话草稿，不发送消息；浏览器按事件 ID 消费一次。

断线不解决服务端请求。重连重放仍有效的弹窗、widget、status 和标题；浏览器重建展示状态。reload、会话替换及 Wiki/普通对话释放时取消旧弹窗、释放 widget 并使旧上下文失效。原生 reload 使用公开 beforeSessionStart/runner.setUIContext 接口绑定新上下文。

ACP 第三方扩展的固定 `acp_delegate` 通知通过 `sendUserMessage` 注入时，`delegate-notification.ts` 仅在界面序列化层识别完整通知标记与运行 ID，投影为 `custom/acp-delegate`。失败／完成状态常显，原文可展开；不修改原生消息、模型输入或触发新的模型调用。回归：`delegate-notification-test.mjs`，`--browser` 核对真实扩展注入、键盘展开、窄屏与刷新。

### 原生恢复状态

SDK 用 `context_edit replacement:null` 移除失败回复时，`session-errors.ts` 从当前分支补充仅供界面显示的错误消息（issue #121）。保留错误文本及原顺序，去重且不跨分支，不恢复被移除的正文／工具内容，不写回 SDK 模型上下文。投影按 SessionManager 与 leaf 缓存。回归：`tests/gateway-error-test.mjs`。

`recovery` 快照分别保存 compaction、auto retry 和 summary retry 的生命周期、操作 ID、原因、次数、截止时间和最长 500 字符错误。摘要重试结束只清理其子状态；agent_settled 清理整轮状态。切换及重连从权威快照恢复，恢复期间不触发静默提示或宿主重发。

普通聊天和 Wiki 显示阶段与退避倒计时。取消携带 conversationId 和 operationId，仅匹配当前操作时调用原生 abortCompaction/abortRetry/abortBranchSummary。当前对话运行菜单的自动压缩和自动重试开关保存在每实例独立的内存映射中，由 SettingsManager 的 getCompactionEnabled/getRetryEnabled 在读取时优先应用（包括显式 false）；原生 setter、reload 和信任变化不会清除覆盖，getSettings() 仍返回原生配置，新对话重新继承原生配置；切换开关不取消正在执行的操作。

### 原生工具结果与下载

serialize.ts 投影 edit 的 diff/firstChangedLine、bash 的退出码和截断摘要，以及工具结果的完整输出路径；diff 遵守 100,000 字符上限并标记截断。节点 remote_command 仅额外投影 terminalId/commandId/lines/durationMs，以支持终端定位。plan/codemode 保留白名单专用投影，任意扩展字段和 structuredContent 中的完整输出正文不会透传。缓存按实际投影变化失效，消息数组按对象引用复用。

`/api/tool-output` 与按需清单 `/api/tool-output-list` 受通用口令鉴权，参数为 clientId/conversationId/toolCallId，下载可再带 outputId；浏览器不提供文件路径。服务端从原生全部条目查找，覆盖压缩前与分支历史；清单保留 fullOutputPath；仅 codemode、mcp__…__… 和 read_mcp_resource 收集 MCP binary resource 及 Codemode image saved 标记。完整输出按 64 KiB 分块异步扫描，最多前 8 MiB，跨块 UTF-8 和完整标记保留，截止处不完整标记忽略。Bash、PowerShell 及其他工具的正文和日志不做标记扫描。扫描范围外、且未在原生结果正文出现的额外文件不进入清单，但完整文本始终可以全部下载。路径去重后生成稳定 ID，清单只返回 ID/文件名。

文件限定为工作区普通文件或真实系统临时目录中的 SDK 文件：Bash/PowerShell 的 16 hex `.log`、MCP 的 16 hex 加 1–8 位字母数字扩展名、Codemode 的 16 hex `.txt/.png/.jpg/.gif/.webp`。校验真实路径、文件类型和符号链接后用打开的句柄传输原字节，Content-Disposition 使用实际文件名。无 outputId 保持默认完整文本下载；默认输出 ID 经原生路径的稳定 ID 核对后直接下载，不再扫描完整输出；没有溢出引用时返回原生文本块。401 为认证失败，403 为身份/路径拒绝，404 为文件不存在（可能已清理），其他错误为 500。通用工具卡、Codemode 卡和树全文面板共用入口，多文件显示选择列表。

`snapshot` 里 `streamingMessage` 是进行中的消息（60ms 粒度流式），`messages` 是已落盘的。

## Workspace 项目分组

Workspace 是共享的项目分组，不是 SDK 工作目录或多根 Agent 会话。`server/project-workspaces.ts` 独立保存 `<dataDir>/project-workspaces.json`（原子写入）；同一项目允许属于多个分组，删除分组和移除成员只改索引。每组最多 1000 个路径、最多 100 组，添加时校验绝对路径和目录存在，失效路径仍可移除。

协议 v42：`list_project_workspaces` 返回 `project_workspaces` 并订阅该服务的后续变化；`project_workspace_action` 提交 create/rename/delete/add/remove/rename_project，携带 revision 和 requestId，`project_workspace_result` 确认结果。过期 revision 拒绝写入并返回当前 catalog。写入失败不提交内存状态；损坏索引保留并报错，避免覆盖用户数据。断线取消订阅，重连重新读取。分组操作不访问 SDK、不生成模型调用，项目切换期间也可处理。

项目菜单的「重命名」通过 `rename_project` 保存分组内的 `projectNames` 显示别名（1–80 字符）；不改路径、磁盘目录、会话归属或模型上下文。移除成员同时移除别名。旧 catalog 没有别名时继续显示目录名。

浏览器本地保存当前分组选择，服务器 catalog 在各客户端共享。`web/src/project-workspaces.ts` 合并最近项目与分组成员，确保超过最近项目 20 条限制的成员仍可见。过滤及搜索不改变 cwd；点击项目仍使用 `set_cwd` 和原有草稿保护。移动端分组操作和目录浏览保持抽屉打开。

回归：`tests/unit/project-workspaces.test.ts`（持久化、超过 20 项、过期写入、损坏/写入失败、非破坏删除），`tests/project-workspaces-test.mjs`（双客户端协议），加 `--browser` 验证侧栏交互。

## 项目切换与展示缓存

`set_cwd` 可携带 `requestId`，服务端通过 `cwd_result` 明确确认成功或失败。界面手动切换还携带 `source: "ui"`，成功后只更新工作区状态；命令切换在目标会话的 transcript 中追加不进入模型上下文的 custom entry，快照通过 `cwdEvents` 传给前端并以居中事件显示，不弹成功通知。
同一 ClientSession 串行准备和提交项目切换；尚未开始的请求合并为最后一次选择，
被替代请求收到 `superseded`。目录校验、运行时创建和扩展绑定成功后才改变活动会话。
切换期间前后端均阻止会话操作；前端允许继续选择项目和请求权威快照。
成功提交优先推送全量快照及确认，再刷新项目相关目录。文件树由可见面板请求。

`use-chat` 的 reducer 始终保存权威状态，展示层临时覆盖目标项目的消息、历史和文件列表。
`project-cache.ts` 是内存 LRU：最多 3 个项目，以 JSON UTF-16 长度估算总预算 32MiB，
单项超预算不保留；刷新页面后重建。缓存不参与快照 rev 或消息增量校验。
只有匹配最新请求的确认及目标权威快照到达后，才恢复操作。失败显示重试入口。
断线撤销待确认展示，重连重新请求权威状态。

`sessions`、`files`、`file_content`、`scm_data`、`search_files_result` 携带捕获于请求开始时的
`cwd`，前端丢弃旧工作区结果。查询缓存复用进行中的扫描：项目 30 秒、历史 5 秒，
过期时先返回缓存并后台刷新；历史查询缓存上限 24 个项目、每项目 200 条摘要，项目列表只缓存路径/时间聚合，不保留 SDK 的全文检索字符串。项目按最近使用或对话活动时间排列；再次打开会移到前面，历史的首次添加时间只用于同一时间的排序。新建、删除、重命名会话及移除项目清除相关缓存。
文件扫描仅合并进行中的相同工作区/路径请求，不缓存文件内容。

聊天输入草稿和附件按会话隔离；文件编辑草稿按工作区/路径保护离开（见 architecture-attachments.md）。消息列表保留有限的滚动位置、折叠状态及窗口化高度数据，
不保留各项目的消息 DOM。终端、Git、插件宿主首次访问后才挂载；隐藏文件栏停止
轮询，隐藏 Chat 跳过消息列表更新，隐藏终端继续接收输出，仅在显示时适配尺寸。

回归：`tests/project-switch-test.mjs`（隔离真实服务及 Chrome，固定短/长会话、延迟确认、
缓存内容首帧、草稿与视图保留），`tests/project-switch-electron-test.mjs`（隔离桌面壳），
`tests/unit/project-cache.test.ts`（LRU、预算、扫描合并及失效）。

## Wiki 文档工作区

Wiki 复用当前工作区，使用原生内存会话，离开后释放，不写入聊天历史；返回普通聊天时创建普通原生会话。输入范围可查看，文件改动记录保存在界面数据目录。修改用户消息构建、任务结束记录或文件恢复时读 [Wiki 架构](architecture-wiki.md)。

## 原生会话树

协议 v38 的树投影、原地切换、摘要与取消、label、编辑重问、派生、外部修改检测和草稿保护见 [会话树架构](architecture-session-tree.md)。原生 JSONL 是唯一事实来源，树请求按活动对话和 reqId 归属。

重试倒计时：服务端仅内部保留 deadline，快照通过 `recoverySnapshot` 采样 remainingMs，不下发绝对时间。浏览器接收完整或增量快照时，用 performance.now() 建立本地截止时间；重连重新采样，不依赖两端系统时钟一致。

### 待发撤回与附件分组（协议 v38）

每个问题及其文件上下文合为一条原生用户输入，图片通过 SDK prompt(images) 附加；尊重用户的 steeringMode/followUpMode，不直接改写 agent 队列模式。扩展命令保留原始文本并交由 SDK 拦截。历史独立 custom file 卡片继续兼容；新消息编辑时保留问题内部的文件上下文及图片。队列快照先将完整技能调用转成 skill:name 与用户指令摘要，再限制每条 2000 字符；普通文本保留换行。旧服务截断的技能块由前端仅提取技能名，避免铺开技能原文。取回内容仍使用原生完整文本。

待发摘要固定在输入框上方，单条显示摘要，多条显示数量并可展开；不进入消息流，不在状态栏重复计数。“全部撤回编辑”发送 conversationId/requestId，服务端只允许活动对话调用公开 clearQueue，不中断当前回复。公开 SDK 无单条删除接口，暂不提供多条队列中的单条撤回；仅一条待发且输入为空时，↑ 等同全部撤回编辑。宿主仅临时跟踪尚未消费的 WebUI 图片，以便与原生返回文本一起恢复；不建立第二套运行队列。结果 queue_recalled 经现有草稿保护选择替换、追加或保留，并按对话隔离；浏览器确认 queue_recall_ack 前服务端保留结果，断线重连重放，同一 requestId 幂等。内存待确认结果最多 8 份，达到上限拒绝新的撤回，避免丢失此前取回内容。

### 压缩结果展示

普通聊天和 Wiki 的压缩进行态改为无边框紧凑行，共用 Thinking 的 RunningIndicator 绿色呼吸灯并保留取消入口；断线时不显示活动绿灯且禁用取消。成功或取消后状态行消失，不再显示独立结果卡；失败仍保留可关闭错误反馈。compaction_end 的 completed/aborted/error、原因和 token 数仍保留在快照供重连恢复，不修改原生压缩数据。lastCompaction 不阻止后续 Working 状态；SDK agent_settled 仍是运行结束的唯一判据。

SDK 在压缩与分支摘要正文末尾追加 `<read-files>`／`<modified-files>` 块（`formatFileOperations`），供模型读取。浏览器渲染器不带 `rehype-raw`，直接透传会把这些标签显示成正文。`server/serialize.ts` 的 `splitSummaryFiles` 只解析**结尾**的块（最多 8 段），把路径移入 `UiMessage.summaryFiles { read, modified }`（≤200 条、单路径 ≤512 字符），正文再走原有截断。`server/summary-read-history.ts` 在原生条目装饰阶段为读取路径附加 `readRefs`：同路径取摘要前最近一次 Read，分支摘要只扫描 `fromId` 到分支点，最多扫描 10000 条；快照只携带结果 entryId／调用参数，不嵌入正文。前端 `SummaryFilesCard` 按「修改文件／读取文件」折叠，读取组展开后按视口需要通过现有 `tree_content` 恢复历史结果并渲染默认展开的同款 Read 卡片；找不到引用时保留路径入口，不重新读取当前磁盘，因此工作区外历史文件也能显示当时输出。修改文件仍只列路径。正文中间出现的同名标签仍属于摘要文字，不解析。模型上下文、当前 leaf 与文件编辑状态不受影响，只改展示。回归：`tests/unit/summary-files.test.ts`、`tests/summary-files-ui-test.mjs`。

## 未执行的工具调用

部分模型（实测 DeepSeek V4 Pro / Volc）偶尔把工具调用写进正文（`<invoke name=…>`、DSML，或只剩 `<parameter …>…</parameter></invoke>` 后半截，开头被泄露的推理吞掉）。SDK 只看到一段普通回答，运行随之结束，任务停在半途。

- 识别：`server/tool-text.ts` 的 `unexecutedToolText` 是唯一实现，服务端与界面共用。严格规则要求完整的 `<invoke name>`…`</invoke>`；兜底规则只看正文**结尾**是否为若干 `<parameter>` 加 `</invoke>`，所以闭合代码块、行内代码和其后还有正文的示例都不算。文本永远不会被当作工具调用执行。
- 自动继续：`agent_settled` 时若最后一条助手消息没有真实工具调用、正文以上述标记结尾、未中止、无排队消息，则以可见的用户消息 `TOOL_TEXT_CONTINUE_PROMPT` 请模型重新调用。传输投影添加 `origin: "auto-reminder"` 与 `toolText: { incidentId, attempt }`，界面显示事件行，不改写 SDK 的原始消息。
- 防循环：每条用户请求最多 `TOOL_TEXT_MAX_CONTINUES`（1）次，即使中间执行过工具也不再自动提醒；用户发出新消息时计数清零。被拦下时停止运行，消息上的恢复卡片仍提供手动重试或换模型重试。
- 回归：`tests/tool-text-continue-test.mjs`（单次泄露、执行后再次泄露也不再续、持续泄露只续一次、普通回答不续）与 `tests/unit/tool-text.test.ts`。


33a 展示由 `tool-text-incidents.ts` 重放原生消息统一推导：同一次用户请求共用 incidentId，工具文本和提醒后无工具的普通回复关联为同一次异常；真实工具调用恢复状态。原问题与附件用于手动重发，提醒不参与问题导航、编辑、折叠摘要。重连及历史会话按同一规则恢复。

### 工作区代码搜索（协议 v43）

`search_content` 以请求 ID 关联 `search_content_result` 批次，后者带 cwd、done、截断和错误状态。每个 ClientSession 只保留一个 rg 子进程；空查询取消，新查询替换，dispose 终止。浏览器在输入变化时立即取消，300ms 后发新查询，按跨弹窗唯一 ID 与当前 cwd 接收批次；旧批次不进入新搜索。文件名搜索优先使用包内 `rg --files`，不可用时保留有预算的遍历回退。

### Wiki 客户端直达初始化（#114）

可选 `hello.wikiCwd` 只用于创建新客户端：校验目录后，在目标工作区用 `SessionManager.inMemory` 创建首个 Wiki 会话；不恢复最近普通聊天。已有客户端重连忽略该参数，避免覆盖活动会话。快照可选 `wiki` 字段标识会话类型，前端首次进入直接复用，不再新建第二个运行环境。普通 hello 行为不变。

## 全局导航与小记

Workspace 列表与项目目录分为两栏，选择分组保持当前会话与工作目录。小记使用独立 HTTP 存储，不生成 Agent 会话或模型上下文；保存、冲突和测试约定见 [全局小记](architecture-notes.md)。

### 发送回执（协议 v44）

普通聊天与 Wiki 的 `ClientSession.prompt` 共用 `server/prompt-receipts.ts`；WebSocket 和 Wiki HTTP 入口都先占用请求 ID，再执行附件、扩展或原生命令。浏览器 prompt 携带 cwd、运行中 conversationId 与稳定的原生 sessionId，异步保存期间切换或重建会话不能把旧输入送进新会话。SSH 节点聊天不使用这条路径。

回执以 clientId + requestId 隔离，原子写入 `<dataDir>/prompt-receipts.json`（目录 0700、文件 0600）。记录只含身份、载荷摘要、时间与结果；不保存输入正文、附件或凭据。重复 ID 返回已有状态，载荷或目标不一致返回 conflict。`query_prompt_receipt` 使用同一个 `prompt_result` 返回 processing / accepted / rejected / unknown / missing / expired / conflict；结果成功落盘后才发回客户端。损坏或写入失败时不继续接收新请求，不能把异常当成空存储。

SDK started/queued 只证明当时接收，**不表示模型完成、transcript 已落盘或内存队列能在重启后继续**。原生命令执行后才确认；扩展 input/command 已开始但没有确认结果时为 unknown。进程恢复时未完成的处理记录也是 unknown，不自动重放。SDK 副作用与本地回执不构成原子事务，因此不承诺 exactly-once；当前文件原子替换保障进程重启，不承诺断电耐久。

终态结果可查询 7 天；之后返回 expired，并在下一次写入时移除结果、保留请求 ID 和摘要墓碑，避免旧 ID 再次执行。处理中记录不按时间淘汰。当前容量上限为 10,000 个 ID，达到后拒绝新请求并报告错误；不可把删除账本当作正常清理操作，这会失去去重依据。

浏览器保留 pending request 身份到标签页 sessionStorage，断线/刷新后只查询、不重发。等待最多 30 秒；unknown、missing、expired 或查询超时解除界面操作锁并保留草稿、显示核对提示。明确接收后只清除与原发送文本相同的草稿，期间输入的新内容保留；恢复后的回执不按可复用的 conversationId 清除另一原生会话的输入。再次发送是用户显式操作，使用新 ID。已确认接收但对话已变化时，输入框提示显示 5 秒后自动关闭，草稿保留与请求去重逻辑不受影响；接收状态未知的核对提示继续保留。

回归：`prompt-receipts-test.mjs` 使用真实 SDK 扩展验证副作用计数、重复 ID、断线/刷新查询、进程重启与执行中 SIGKILL；单测覆盖容量、损坏、写失败、过期与客户端隔离。

模型来源自动同步（Pi / Claude Code / Codex / OpenCode）、内存凭据、独立副本和协议 51 见 [模型配置来源](architecture-model-sources.md)。

`/new` 的成功回执可能晚于新原生 session 的快照。当前挂载的输入框发出该命令且回执确认 commandExecuted、请求原 sessionId 与运行中 conversationId 均匹配时，允许清除仍等于发送原文的命令草稿；后续新输入不清除。此例外不持久化，刷新恢复的旧回执仍遵守跨原生会话草稿保护。回归：`tests/new-session-draft-browser-test.mjs`（真实 `/new`、延迟回执、零模型调用）。


## 移除 Workspace 调查扩展（协议 v61）

内置 Workspace 调查扩展及专属进度、详情／停止消息已移除。历史会话文件不改写，原工具调用与结果由通用工具卡展示；第三方扩展的注册和 ACP 委派展示保留。升级后旧客户端按协议版本提示刷新。构建时清理已删除服务端源码的旧编译产物。

图片设置目录协议 v70：`get_image_models` / `image_models` 仅查询当前普通会话，携带 reqId/conversationId，返回原生 Codemode 状态和 provider/id/name，不传凭据。响应前复核 Runtime、来源版本、重载版本及配置事件版本；前端按当前浮层实例请求匹配。详见 [插件架构](architecture-plugins.md) 与 [1.7 升级记录](pi-1.7-upgrade.md)。

Host 请求归属：SDK queued 回执不等于消费。宿主临时记录原生展开后队列文本的 SHA-256 与 steering/followUp 通道（不导出正文或摘要），先由 queue_update 确认队列移除，再由原生 user message_start 按 SDK 的 steering 优先、同文 FIFO 顺序确认消费，记录 consumedMs 与当前 runId。同一 run 可以消费多条用户请求；queue_wait 从 acceptedMs 到 consumedMs，agent_active 从消费到 settle，不把消费前的整段 run 算给排队请求。共享 run 的 unclassified 保留 unmeasured/shared_run_attribution。唯一 started 请求独立映射，不被旧 queued 候选污染。settle 给已消费请求记录 completed/aborted；明确撤回的请求记录 cancelled/queue_recalled。缺少消费证据时记录 unknown 与原因，不假称执行或取消，后续真实消费证据可更新归属；ambiguous 导出 candidates（hostRequestId、acceptedMs、terminal、runId），裁剪后的候选保留 unknown。独立手动压缩不收尾聊天请求。原生队列仍自动消费，Trace 不另建执行队列或重放用户输入。

Trace 的 provider_requests_total 是已识别 SDK 请求数，responseAttempts 是原生响应回调记录，不等同于全部 HTTP 请求；相同状态码不去重。无法观察的网络阶段保留 unmeasured/ambiguous。费用只取原生 Usage，reasoning/imageOutput 是子项，不再次累加。

导出脱敏：Trace HTML 与原生 HTML／JSONL 默认生成脱敏副本，扫描密码、命名 token、Bearer、连接串与私钥，并替换已识别值的重复位置。原生 HTML 按 SDK 1.7 的单一 base64 session-data 契约解码，连同所有分支、系统提示、工具定义及预渲染内容处理；结构不匹配即拒绝并清理临时文件。原会话文件不改写。命中计数只包含类别和数量，不包含秘密值。

原生原文导出使用 `/export [html|jsonl] --original`，通过当前客户端／对话的 WebUI 确认桥显示类别计数，60 秒超时。确认后复核会话条目修订、导出文件摘要和归属；变化或取消即清理并要求重新准备。每次导出独立确认，不复用下载 token。Trace 工作台的「导出原文」同样逐次确认，绑定当前窗口的会话与准备内容并检查 60 秒有效期；默认 HTML 仍脱敏，JSON 入口只导出 metadata。

Trace 请求保存原生 message_end 的 input/output/cacheRead/cacheWrite，缺失字段不补零；这是 SDK 返回的用量口径，不额外计费。重复结束事件不覆盖已记录用量。预算推导的 contextTokens 标记为 sdk_estimate，不能与原生输入用量混称。

原生压缩请求绕过普通聊天扩展钩子；`summary-trace.ts` 在每会话 ModelRuntime facade 观察其 `streamSimple`，底层认证、模型配置与缓存仍共用原 Runtime。自动压缩归当前 run，空闲时手动压缩单独建立 purpose=compaction 的 Trace 活动，不关联待发送的聊天回执；每次摘要流（含重试/失败）单独记录 purpose=compaction、observationSource=summary_stream 和 native_summary 用量。保留 SDK 原有 streamFunction，不替换其 OAuth 解析标记。摘要流未提供 HTTP headers 时序及普通聊天可见增量时序，因此这些指标保持 unmeasured，不能推测 HTTP 状态或把摘要文字当成聊天正文。摘要 routing ID 不注册为会话；结束记录持久化，旧数据不补造缺失摘要请求。

原生压缩阈值可在 pi settings.json 的 compaction.modelOverrides 中按完整 provider/model-id 设置 reserveTokens 与 keepRecentTokens，例如 `{"compaction":{"modelOverrides":{"provider/model-id":{"reserveTokens":16384,"keepRecentTokens":12000}}}}`。每项依次采用模型覆盖、普通 compaction 设置、SDK 原生默认值（见下节）；显式配置的原生校验保留，设置不由 Trace 修改。原生 prompt compaction 会改变模型上下文；TraceStore 的日志压缩只整理本地诊断文件，两者互不替代。

Trace 的 processObservation 使用每进程共享的事件循环延迟直方图（20ms 分辨率），报告采集起点、PID、样本数及 p99/max/mean；未采样时为 null。它包含该进程所有客户端和会话的影响，不属于单个 run 的精确归因。快照历史统计与上下文拆分按会话、消息数组及长度、模型、系统提示和树投影修订缓存；非 message_update 事件使缓存失效，缓存预热状态仍单独刷新。

Trace HTML 的内嵌 metadata 与默认 JSON 导出使用精简摘要，保留 run 聚合、每类 Host 统计、压缩与逐请求 token 来源；详细诊断 JSON 按需下载，保留逐请求时序和最慢 Host 样本。两种 JSON 均不含正文并执行已知凭据脱敏。edit 失败对 SDK 明确返回的错误分类 exact_match / overlap / other，摘要计数；分类不把附加诊断里的“合并重叠替换”建议当成 overlap 错误。工具结果中的文件候选正文不复制进 Trace metadata。

### 上下文预算与 edit 诊断

上下文压缩完全使用 pi 1.7 SDK 的原生默认值与用户配置，不覆盖 reserveTokens 或 keepRecentTokens。自动压缩由原生 SDK 按 contextTokens > contextWindow - reserveTokens 判定；用户普通/模型配置、自动压缩开关与会话级开关保持原有行为。Harness 不额外设置请求输入硬上限；普通请求与压缩请求遵循模型实际窗口和原生 SDK 预算。请求估算继续用于 Trace 遥测，不作为宿主拒绝请求的条件。

`edit-diagnostics.ts` 使用原生 `tool_result` 钩子，在明确的匹配、重复匹配或重叠错误后追加只读诊断：最多读 256KiB 普通 UTF-8 文件、扫描前 8192 行，最多展示 3 个 edit 的各 3 个候选窗口。JSON 引号让 Tab/空格可见，候选包含行号与相邻锚点；正文约 6k 字符封顶，大文件/二进制/不可读取时保留原错误并建议定向 read。候选只是相似行，不是已确认匹配；原生匹配、已有空白/换行归一化和重叠保护不变。没有参数改写、自动容错写入或宿主重放。连续失败按会话/路径计数（最多 64 路径），成功 read/edit 后清零，重复失败明确要求重读。嵌套 Codemode 的原生 edit 同样走该钩子。

`tool-loop-guard.ts` 使用同一 `tool_result` 钩子做只读纠偏（#220）：同一轮内连续 3 次「同名工具 + 规范化参数」调用时，第 3 次结果追加一次提示，同一签名每轮至多一次；连续 2 次搜索类调用返回空结果（去掉 `Command exited with code 1` 状态行后无输出，或原生 `No matches found`／`No files found matching pattern`）时，第 2 次追加提示并清零计数。搜索类指原生 `grep`／`find`、名称以 `search|grep|find|query` 结尾的工具，以及命令任一管道段以 `rg|grep|egrep|fgrep|ag|ack|fd|find|git grep` 开头的 shell 调用；普通会话的 remote_exec 按结束状态、退出码及 output 判断，连接异常或超时不计为空。`ls`／`read` 不算。提示只追加到 `content` 末尾，不改原始输出、`isError`、`details` 与 `structuredContent`，不阻断、不重试、不改参数。嵌套 Codemode 调用与 `engineering_todo`／`bash_task`／`remote_task` 不计数；用户消息开始与 `agent_settled` 清零。`PI_WEB_TOOL_LOOP_GUARD=0` 关闭结果护栏并恢复原有 context 重复提示。护栏开启时，`engineering-todo.ts` 的 context 纠偏「Three consecutive identical tool calls」只保留给本护栏跳过的 `engineering_todo`／`bash_task`／`remote_task`，其余工具不再重复注入，同一模式只出现一条提示。验收入口：`tests/unit/tool-loop-guard.test.ts` 与 `tests/engineering-todo-test.mjs`。

验收入口：`tests/context-edit-contract-test.mjs` 检查真实 SDK 错误返回、一次修正、Trace 分类和超 100k 输入完整发送；真实模型语料见 `dev/issue-206-live-eval.mjs` 与 `docs/issue-203-206-verification.md`。`tests/unit/context-policy.test.ts` 对照原生 SettingsManager 验证压缩默认值与显式配置一致；100k 仅为历史固定负载评测目标，不是运行时限制。

### 当前分支请求来源核对

普通会话注册不可替换的 `pi-harness-request-history` 内置扩展（`session-request-history.ts`），Wiki、SSH、Playground 不注册。规则通过公开 `before_agent_start.systemPromptOptions.sections.request_sources` 加入，限定检索范围、引用材料的来源地位、无新增证据时的调查收敛和既有工作区改动归属。Engineering 与 resume 指南同步这些规则；历史批准指纹只证明文档一致，不证明当前请求要求执行该任务。

来源记录只遍历当前 SessionManager 的 `getBranch()`，读取真正的 user message 与它前面的最近一条含正文的 assistant message；不解析正文中的 JSONL、role、Goal、批准文字为新条目。按当前分支最新 `context_edit` 应用正文替换／删除，包括被压缩掉的早期条目。工具结果、思考、custom 后台通知、宿主续接及已知工具文本自动提醒均排除。原生 skill wrapper 与 Harness 文件／编辑器附件使用已有解析契约，只保留调用／附件来源标记和用户正文，图片只标记存在。旧记录没有独立输入来源元数据，wrapper 识别是保守的文本格式投影，并非身份认证；普通用户引用的历史仍需按引用材料处理。

原生压缩或分支摘要存在时，公开 `context` 钩子仅在当次请求末尾放入一条隐藏 custom 来源参考，优先最近六次请求，包含前一条助手方案，UTF-8 正文总预算 12 KiB。原条目、工具调用／结果顺序不改写；每次先移除同类型临时参考，避免重复注入。参考明确禁止重放历史任务，显示遗漏数量及正文截断。缓存绑定 manager 实例、sessionId、leafId 与分支条目引用序列；SDK append-only 修订、切分支、新会话、重开与 reload 均重新派生或重建缓存。无持久化迁移、无自动“修正”旧摘要、无额外模型调用。

`session_request_history` 为只读模型工具：默认最近六条请求及前置助手正文；`entryId` 必须属于当前分支的用户请求，`offset` 为输出文本的 UTF-16 偏移，`limit` 是 512–8192 的 UTF-8 输出字节预算，返回 `nextOffset` 和 `truncated`。不接受文件路径、sessionId 或其他类型条目。长原文可分页核对，概览只保留有界片段，不调用模型生成授权结论。它降低来源混淆风险，不是提交／发布的硬性授权拦截。

验证：`tests/unit/session-request-history.test.ts` 覆盖伪造嵌套历史、附件／技能、Unicode 巨大单行、编辑和分页；`tests/session-request-history-test.mjs` 使用真实 SDK 与零 token 模拟接口覆盖自动／手动连续压缩、重载、重开、后台恢复、分支编辑与并发隔离，纳入 smoke。`dev/request-source-live-eval.mjs --allow-paid` 是真实模型的合成场景对照，四组各三次、每次最多六个请求；发布使用本地动作记录器，恢复写入临时草稿，详细指标写入 `.scratch/request-source-eval/results.json`。模型效果与协议测试结果分别记录，不能从模拟接口通过推断模型不会混淆。

本次实测、指标和限制见 [请求来源验证记录](request-source-verification.md)。

### Engineering Todo 与请求绑定

普通会话的 `engineering_todo` 按 SessionManager 当前分支投影。SDK 在消息消费后写入原生 user entry，此时才选择新请求。排队、撤回、宿主提醒、压缩和后台通知都不会开始新请求。新请求初始清单为空。每次内容变化以稳定 taskId 和条目 ID 写入一个 `pi-harness:engineering-todo` custom entry。create 在同一条目写入首版与请求绑定；resume 只改绑定；append / update 只写指定清单的新版本。get 可显式读取分支上的清单，无参数时优先返回当前绑定，其次返回最近可续用清单。

写入前检查当前分支上的原生助手调用、请求归属和 revision，同请求重复的工具调用 ID 返回已有结果。过期版本返回冲突及最新内容。完成项恢复待办或进行中需在 evidence 记录原因。压缩与重建后，临时 context 提示提供 taskId 和版本，新请求可按需读取缺失的条目 ID。工具轮次不重复提示读取；但当前请求绑定的清单仍有未完成项、且模型连续三个含工具调用的助手轮次没有调用 `engineering_todo` 时，临时 context 提示一次 taskId、当前 revision 与未完成项数，要求按该 revision 标记进行中与已验证完成项。每三个静默轮次最多一次；清单全部完成、只有文本轮次或未绑定清单时不提示。当前请求连续三次相同工具和参数时，临时提示模型使用现有结果继续或等待通知。全量快照发送 engineeringTodo 或 null，增量省略表示沿用，null 清除旧清单。

本机 bash 和关联节点 remote_exec 在启动时保存命令摘要、助手条目 ID、用户条目 ID 与当时绑定的 taskId。命令转后台及结束沿用原生分支记录，结果交付携带宿主核验的命令归属。跨请求结果只允许按交付的 commandId 更新原清单内容，不能改变当前请求的绑定。旧命令照常恢复，已结束的历史命令不在任务面板展示。SDK 的空闲、停止与命令终态都不会改变 Todo 条目。

回归 `tests/engineering-todo-test.mjs` 通过本地模型、真实 SDK、WebSocket 与独立服务进程验证排队／撤回、迟到结果、重开、编辑重问、压缩与服务重启。

### 请求级思考档位

原生会话在消费用户条目后决定出站档位。协议 v72、四入口隔离、固定回退、分类 Trace、按模型放行条件与实测记录见 [请求级思考档位](automatic-thinking.md)。

### 普通对话自动交接

协议 v77 的交接恢复操作绑定队首请求 ID。投递结果未知时，后续消息等待用户明确重试或撤回队首；删除保护覆盖持久收件箱。摘要使用源 Session 独立的 handoff Trace run。普通对话默认在 SDK 有效窗口使用率达到 50% 后等待稳定边界；用户也可通过 `/skill:handoff` 请求切换。宿主的续接判定完成事件与 SDK 的 settled 事件共同决定交接时机。交接中的输入由持久收件箱接收。恢复、历史分段与整聊 ZIP 契约见 [自动交接](changes/automatic-handoff.md)。
