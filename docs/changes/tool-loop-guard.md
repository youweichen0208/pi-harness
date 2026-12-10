# 重复调用与空结果护栏（#220）

## Goal

在 harness 扩展层检测同一轮内的「连续相同工具调用」与「连续空结果搜索」，达到阈值时向工具结果**追加**一次性纠偏提示：只提示，不阻断、不重试、不改写原始输出、不改变 `isError`。

非目标：

- 不做模糊「同意图」识别：参数不同即视为不同调用（验收要求）。
- 不改上游 SDK（`pi-agent-core` agent-loop）。
- 不做真实模型 A/B（`dev/skill-eval/`）：本轮只提供开关与单测，收益评估另行安排。
- 不动 SSH 节点会话（已有 `nodeDiagnosisGuard`）与 Playground 运行时。

## Design

Design revision: 2

### 事实（已核对当前仓库）

- 可用钩子：`pi.on("tool_result", handler)`，返回 `{ content?, details?, structuredContent?, isError? }`；`server/edit-diagnostics.ts` 与 `server/node-diagnosis.ts` 都用它追加提示。issue 里写的 `tool_execution_end` 只能观察、不能改结果，因此改用 `tool_result`。
- 结果形状：原生 bash 非零退出返回 `content: [{ text: "<output>\n\nCommand exited with code N" }]`、`structuredContent.exit_code`、`isError: true`；原生 `grep` 无匹配返回 `"No matches found"`，`find` 返回 `"No files found matching pattern"`。
- 计数重置先例：`node-diagnosis.ts` 在 `message_start`（role=user）与 `agent_settled` 重置。
- 现有内置工具名：`engineering_todo`、`bash_task`/`remote_task`、`embedded_browser`、`source_search` 等知识工具、`codemode`、MCP 工具。

### 改动

1. 新增 `server/tool-loop-guard.ts`，导出 `toolLoopGuard: ExtensionFactory` 与纯函数（便于单测）：
   - `toolCallSignature(toolName, input)`：工具名 + 参数规范化 JSON（键排序，字符串值 trim 并折叠空白）。
   - `isSearchCall(toolName, input)`：原生 `grep`/`find`；名称匹配 `(^|[_-])(search|grep|find|query)$` 的自定义/MCP 工具；`bash`/`powershell`/`remote_command` 命令任一管道段以 `rg|grep|egrep|fgrep|ag|ack|fd|find|git grep` 开头。`ls`/`read` 不算搜索。
   - `isEmptyResult(event)`：无图片内容，且文本去掉尾部状态行（`Command exited with code N`、`SSH command exit: N` 等）或等于 `No matches found` / `No files found matching pattern` 后为空。
2. 规则：
   - **重复**：连续相同签名调用达到 3 次 → 第 3 次结果追加提示；同一签名每轮只提示一次；出现不同签名即清零。
   - **空结果**：连续 2 次搜索类调用返回空结果 → 第 2 次追加提示，随后计数清零（再连续 2 次才会再提示），避免提示刷屏。
   - 跳过：嵌套调用（`parentToolCallId`，Codemode 脚本内）、`engineering_todo`、`bash_task`、`remote_task`。
   - 重置：用户消息开始（`message_start` role=user）与 `agent_settled`。
   - 提示为英文短句，追加到 `content` 末尾；不设置 `isError`，不改 `details`/`structuredContent`。
3. 开关：环境变量 `PI_WEB_TOOL_LOOP_GUARD`（`0`/`off`/`false` 关闭，默认开启）。
4. 注册：`server/agent-service.ts` 与 `pi-harness-edit-diagnostics` 同位置（普通与 Wiki 会话）；SSH 节点会话不注册。
5. 文档：`docs/architecture-core.md`「上下文预算与 edit 诊断」旁补一段；`docs/env-vars.md` 增加开关说明。
6. 与既有 #215 纠偏去重（方案 A′）：`server/engineering-todo.ts` 的 context 钩子「Three consecutive identical tool calls」收窄为**只**覆盖本护栏跳过的三类工具（`engineering_todo`／`bash_task`／`remote_task`）；其余工具的重复纠偏由本护栏的工具结果提示承担。跳过名单从 `tool-loop-guard.ts` 导出（`LOOP_GUARD_SKIPPED_TOOLS`）作为单一来源。`tests/engineering-todo-test.mjs` 现有断言（`engineering_todo` 第 3 次出现 context 提示）继续成立，并新增一段真实会话断言：非跳过名单工具第 3 次相同调用只在工具结果里出现一条提示、context 不再注入。

### 影响面

- 公开协议：不变。持久化：不变。
- 模型上下文：仅在达到阈值时向工具结果追加一段短提示（每轮每模式至多一次／每两次连续空结果一次）。
- 平台：无平台差异；bash 命令匹配为纯字符串判断。
- 风险：既有脚本化测试若连续 3 次发出完全相同的工具调用，或连续 2 次空搜索，结果会多一段文本；需跑全量单测与冒烟确认。

## Approval

Status: approved
Approved revision: 2
Approved content SHA-256: 8f38c01ff8f33cac4e384c5cc63fb225dac6de45c58bc24dbe1b86cf3723afdc
Evidence: revision 1 由用户消息「按设计做」（2026-12-09）批准；revision 2 由用户消息「A′」（2026-12-09，本会话）批准——在核对 issue 闭环时发现与 #215 的 context 纠偏重复，用户选择 A′：旧纠偏只保留给本护栏跳过的三类工具。

## Acceptance Criteria

- [x] 连续 3 次相同 `bash` 调用：第 3 次结果附带一次提示，原始输出与 `isError` 不变；第 4 次相同调用不再提示。
- [x] 连续 2 次空结果搜索（参数不同）：第 2 次附带提示；紧接着第 3 次空结果不再提示。
- [x] 参数不同或工具不同的调用不触发重复提示；非搜索类空输出（如 `mkdir`）不触发空结果提示。
- [x] 嵌套 Codemode 调用与 `engineering_todo`／`bash_task`／`remote_task` 不参与计数。
- [x] 用户新消息或 `agent_settled` 后计数清零。
- [x] `PI_WEB_TOOL_LOOP_GUARD=0` 时不追加任何提示。
- [x] 非跳过名单工具连续 3 次相同调用：只在第 3 次工具结果里出现一条提示，context 不再注入「Three consecutive identical tool calls」。
- [x] `engineering_todo`／`bash_task`／`remote_task` 连续 3 次相同调用：仍由 context 纠偏提示，工具结果不带提示（`tests/engineering-todo-test.mjs` 现有断言继续成立）。
- [x] `npm run typecheck`、`npm test` 通过。

## Implementation

- Slice A：`server/tool-loop-guard.ts` 纯函数 + 扩展；`tests/unit/tool-loop-guard.test.ts` 用假 `pi` 驱动序列（先红后绿）。
- Slice B：注册与开关；`docs/architecture-core.md`、`docs/env-vars.md`。
- Slice C：`npm run typecheck`、`npm test`、`npm run test:smoke`（若可用）回归。

## Delivery

### 实际命令与证据

- `npx vitest run tests/unit/tool-loop-guard.test.ts`：模块不存在时先失败（红），实现后 10 项全部通过（绿）。
- `npm run typecheck`：server／web／tests 三个工程均无错误。
- `npm test`：design tokens 0 错误；vitest 208 文件、1380 通过、1 跳过（含新增 `tests/unit/tool-loop-guard.test.ts`）。
- `npm run build`：通过。
- `node tests/engineering-todo-test.mjs`：PASS。原有 `engineering_todo` 第 3 次相同调用的 context 提示断言继续成立；新增真实会话断言：`read` 连续 3 次相同调用只在第 3 次工具结果里带提示，context 不再注入。
- `npm run test:smoke`：A′ 改动后重跑 133 通过、0 失败、0 超时、0 跳过。

### 与设计的差异

- 提示返回值必须透传 `details`、`structuredContent` 与 `usage`：SDK 在 `tool_result` 处理器只返回 `content` 时会删除 `structuredContent`（`runner.js` `emitToolResult`），并在 `_afterToolCall` 用 `hookResult?.details`／`hookResult?.usage` 覆盖原值。实现已透传并加单测断言，保证 exit_code、截断信息与工具用量不丢。

### 文档处置

- `docs/architecture-core.md`：「上下文预算与 edit 诊断」段后新增 `tool-loop-guard.ts` 说明。
- `docs/env-vars.md`：新增 `PI_WEB_TOOL_LOOP_GUARD`。

### 未解决项

- 重复规则已在真实会话验证（`tests/engineering-todo-test.mjs` 新增断言）；空结果规则仍只有单测覆盖。
- **与既有 #215 纠偏的重复已按方案 A′ 处理**：`engineering-todo.ts` 的 context 纠偏收窄为只覆盖 `engineering_todo`／`bash_task`／`remote_task`（跳过名单从 `tool-loop-guard.ts` 导出为单一来源），其余工具只由本护栏在工具结果里提示。
- issue 建议 4 的真实模型 A/B（`dev/skill-eval/`）未做。
- 工作区同时存在另一处进行中的改动（`server/protocol.ts`、`server/serialize.ts`、`web/src/message-delta.ts`、`docs/changes/write-edit-streaming.md` 等），非本次改动，未触碰。

### #220 真实模型复核

MiniMax-M4 在同一合成任务、同一两次空搜索历史下作出下一步工具选择。按 off/on/on/off 顺序，仅切换第二条结果末尾的真实护栏提示。开启时两次均扩大到项目根目录并改搜 migrat（各一次调用）；关闭时一次并行搜 migrat 和 config，一次扩大目录但再次搜 config_migrator。保留目前默认值与关闭开关。本次四个样本只测下一步决策，不能推断任务耗时或总体成功率。
