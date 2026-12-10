# write / edit 参数流式预览

## Goal

write / edit 工具卡在**模型生成参数期间**就展开，并随参数增长逐段显示绿色新增行（真实流式：显示的就是模型此刻已生成的参数，不做客户端补间动画）。工具结束后的行为保持不变。

非目标：

- 不做「假打字」动画（拿到完整内容后按时间重放）。
- 不改 bash / bash_task 现有 `commandCall` 行为。
- 不给其它工具（read / grep / MCP 等）加参数流。
- 不改模型上下文、持久化、会话文件、协议版本号。
- 不改完成态 / 历史 / 失败态卡片的展开与折叠规则。

## Design

Design revision: 1

### 事实（已核对当前仓库与 SDK）

- SDK `message_update.assistantMessageEvent` 有 `toolcall_start` / `toolcall_delta` / `toolcall_end`：`ame.partial.content[ame.contentIndex]` 是 toolCall 块，`arguments` 是 `StreamingJsonParser` 的**部分对象**（`JSON.stringify` 后仍是合法 JSON），`toolcall_end` 携带完整 `ame.toolCall`。
- 服务端 `server/agent-service.ts` 的 `message_update` 只对 bash / bash_task 发 `commandCall`（`serializeCommandPreview`）；write / edit 不发任何增量。
- 流式期间 snapshot 降为 2s 检查点（`STREAMING_SNAPSHOT_INTERVAL_MS = 2000`、`DELTA_ACTIVE_WINDOW_MS = 1500`），只靠 snapshot 做不到逐段显示，必须走 `message_delta`。
- 前端 `applyMessageDelta`（`web/src/message-delta.ts`）已支持按调用 ID 替换 / 追加 toolCall 草稿。
- `EditWriteCard`：`status()` 在参数生成期是 `pending`（无 result、无 tool_status），`open = manual ?? (err || !empty && (running || live || done))` → 卡片折叠；工具结束才一次性展开 —— 这就是「一次性生成」的来源。`docs/ui-design.md`（378 行）已写「运行中随参数流式更新」，当前未实现。
- `editWriteChange` 用 `JSON.parse(argumentsText)`，解析失败退化为空内容；预览必须保持**合法 JSON**（不能像快照那样整串截断后追加 `… [truncated]`）。

### 改动

1. `server/serialize.ts` 新增 `serializeChangePreview(call, complete)`：write / edit 的有界合法 JSON 预览 —— 超预算时裁剪长字符串字段（`content` / `edits[].oldText` / `edits[].newText`）而不是截断整串，置 `argumentsTruncated`；`complete` 时与快照同一 `ARGS_CAP`。
2. `server/agent-service.ts` 的 `message_update`：write / edit 也发预览；`toolcall_start` / `toolcall_end` 必发，中间 `toolcall_delta` 按每对话 60ms 节流（预览是累计值，跳过的增量不影响 seq 链）。
3. `server/protocol.ts`：`message_delta.assistantMessageEvent.commandCall` 更名为 `toolCall`（语义覆盖两类调用；server 与 web 同仓同步发布）。
4. `web/src/message-delta.ts`：字段更名，逻辑不变（按 id 替换 / 追加）。
5. `web/src/components/EditWriteCard.tsx`：参数生成期（`pending` + `view.streaming` + 非 abandoned + 内容非空）视为 live → 卡片展开，正文随预览增长；标题仍用 `toolPendingLabel`，内容为空时沿用 `changeWaiting`（「正在接收编辑参数…」）。完成 / 历史 / 失败 / 未执行规则不变。
6. 文档：`docs/architecture-core.md`「`message_delta` 实时增量通道」补 write / edit 预览与节流；`docs/ui-design.md` 378 行补「参数生成期即展开」。

### 影响

- wire 字段更名（`commandCall` → `toolCall`），两端同仓同步，无跨版本兼容负担。
- `message_delta` 体积：单条 ≤ `ARGS_CAP`（20KB）、≤ 约 16 条/秒，仅活动对话；本地 WS + permessage-deflate。
- 模型上下文、持久化、会话文件、快照权威性不变（snapshot 仍覆盖增量漂移）。

## Approval

Status: approved
Approved revision: 1
Approved content SHA-256: 882575ace4472b1658e177a98955a5e642a7b6076b9cdd2305b05a7d2182c023（`## Goal` 至 `## Acceptance Criteria` 全部正文，去掉首尾空白）
Evidence: 用户在当前请求中明确回复「可以帮我开始吗」，同意按 revision 1 实现

## Acceptance Criteria

- [x] 模型生成 write 参数期间卡片已展开，`.changes-line.add` 行数随参数增长逐步增加（不等工具结束）。
- [x] edit 同理：`newText` 增长时替换预览逐步出现（`fromArguments`）。
- [x] 工具结束 / 结果落盘后与现状一致：12 行预览、「展开其余 N 行」、完成态图标、可手动收起。
- [x] 未执行（aborted / error）的调用不会显示成正在流式写入。
- [x] 超大参数（> 20KB）预览期间不出现空白卡片（合法 JSON + `argumentsTruncated`）。
- [x] `npm run typecheck` 通过；新增 / 更新的单测与浏览器回归通过。

## Implementation

1. 服务端：预览序列化 + 60ms 节流 + 协议字段更名。单测：预览合法 JSON 与裁剪；`tests/unit/message-delta.test.ts` 字段更名并补 write 预览用例。
2. 前端：`EditWriteCard` 生成期展开。
3. 浏览器回归 `tests/write-stream-ui-test.mjs`（零 token，注入 `message_delta` 序列，断言行数增长）；`tests/edit-card-settled-ui-test.mjs`、`tests/write-stall-ui-test.mjs` 不回归。
4. 文档同步（见上）。

## Delivery

### 实际命令与证据

- `npm run typecheck`（server / web / tests 三端 tsc）通过。
- `npm test`：design tokens 0 errors；vitest 208 个文件 / 1380 项通过、1 skipped（含新增 `tests/unit/change-preview.test.ts` 8 项与 `tests/unit/message-delta.test.ts` 新增的 write 预览用例）。
- `npm run check:protocol` 通过（v77，协议版本未升）。
- `npm run build` 通过；`node tests/write-stream-ui-test.mjs` 通过（零 token）：`toolcall_start` 即展开；write 绿色行 1 → 4 → 9 → 12（超过 12 行出现「展开其余 N 行」）；edit 替换预览 1 → 3 行且保留一行原文；执行中、工具已结束但结果未落盘、已持久化但结果未到（下一条回复已开始流式）均保持展开；完成态 12 行 + 展开入口 + 工具图标 + 手动收起 / 展开；未执行的调用为 skipped 且折叠；页面无脚本错误。
- **真实模型端到端**（`tests/scratch/write-stream-live-check.mjs`，自起隔离 server + 本仓库 web/dist，模型 deepseek-v4.1-flash，提示「用 write 写 80 行文件」）：write 预览帧逐条递增（1404B/37 行 → 2887B/81 行，共数十条 `toolcall_delta` + `toolcall_end`），随后模型又发了一次 edit，同样逐条预览（2B → 154B/3 行）；DOM 采样显示卡片在 `pending` 期已展开、绿色行 6 → 12（预览上限）同时头部统计 +6 → +79；`finished` → `done` 全程 `body=true`（无收起）；磁盘文件 80 行；页面无脚本错误。截图：`dev/write-stream-live-generating.png`、`dev/write-stream-live-settled.png`。
- 既有浏览器回归：`bash-expand-jitter-browser-test`、`edit-write-state-style-test` 通过。`edit-card-settled-ui-test`（第 90 行等待 `done`）与 `write-stall-ui-test`（第 58 行 `.task-progress-head`）失败；用 `git stash` 去掉本次源码改动后重跑，失败完全相同 → 既有失败，与本次改动无关，未修。

### 与设计的差异（已确认）

1. 卡片在参数生成期**即使内容为空也展开**（显示「正在接收编辑参数…」），而不是等第一份非空预览；`ChangeBody` 对生成期空内容改用 `changeWaiting`，避免把「还没写完」显示成「空文件」。原因：否则卡片会先折叠再弹开。
2. `serializeChangePreview(call)` 没有 `complete` 参数：始终输出有界且可解析的 JSON（`toolcall_end` 也一样），并额外限制数组长度（`PREVIEW_MAX_ITEMS = 128`），否则上千个小 edit 会因结构开销超上限而退化成空卡片。
3. 真实模型实测发现「工具已结束（`tool_status` end）但结果消息尚未落盘」时卡片会收起约 0.8s 再展开（下一条回复已开始流式 → `turnContinues` → `live=false`）。新增 `finishedLive`（finished + 运行中 + 非空）保持展开，并把该窗口写进浏览器回归。

### 范围限制（实测）

harness 默认开启 codemode / tool_search；该模型会把写文件包进 codemode 脚本（嵌套 `write` 调用），此时**没有顶层 write/edit 调用**，聊天里只有一行 codemode 状态，不存在可流式的改动卡片。上面的真实模型验证是在隔离 agent 目录里把 `defaultTools` 设为 `["read","bash","edit","write"]`（不动真实 `~/.pi/agent/settings.json`）后跑的。codemode 嵌套调用的流式展示不在本次范围内。

### 文档处置

- **Updated**：`docs/architecture-core.md`（「`message_delta` 实时增量通道」：字段更名 `toolCall` + write / edit 累计预览与 60ms 节流 + 回归入口）；`docs/ui-design.md`（378 行：参数生成期即展开、工具结束到结果落盘之间保持展开、未执行保持折叠、回归入口）。
- **Unchanged**：`AGENTS.md`（未提及该字段）、`docs/project-map.md`（未新增源码模块，只在 `server/serialize.ts` 内新增函数）、协议版本（两端同仓同步）。

### 未决项

- codemode 嵌套的 write/edit 不流式（见「范围限制」）：是否需要，取决于你平时是否常用 codemode 写文件。
- 两个既有失败的浏览器回归未修（不在本次范围）。
