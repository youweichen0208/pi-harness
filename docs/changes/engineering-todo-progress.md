# Engineering Todo 运行中进度提示

## Goal

普通会话的待办清单只在模型主动调用 `engineering_todo update` 时变化，宿主不做任何自动推导。请求入口的一次性 context 提示结束后，工具轮次不再提示，长任务因此长期停在首版：实测一次会话的 5 条记录全部集中在收尾，且从未出现 `in_progress`，右栏任务页既不变状态，也没有「当前在做哪一步」。

目标：当前请求绑定的清单仍有未完成项、且模型连续多个工具轮次没有触碰它时，注入一条有界提示，让清单随进度更新并标出进行中条目。

非目标：不改 revision／绑定／后台投递语义；不在右栏任务页新增「工具步骤」区（`docs/ui-design.md` 规定工具步骤只在聊天查看）；不改工具描述与 `assets/skills/engineering/SKILL.md` 文案；不做自动状态推导，也不阻断任何工具调用。

## Design

Design revision: 1

在 `server/engineering-todo.ts` 的 `pi.on("context")` 中新增一段有界提示，与既有入口提示、后台投递提示和重复调用提示并列：

- 只在 `current`（当前请求绑定的清单）存在时计算；仅有 `resumable` 旧清单时不提示。
- 从当前请求最后一条 user 消息向后扫描助手消息，只统计**含 toolCall** 的助手轮次，遇到第一条含 `engineering_todo` 调用的助手消息即停止，得到 `silent`（连续未触碰清单的工具轮次数）。纯文本轮次不计入，等待后台结果时不会被反复催促。
- `open` = 状态为 `pending` 或 `in_progress` 的条目数。
- 仅当 `open > 0 && silent >= 3 && silent % 3 === 0` 时追加一条隐藏 custom 提示（`hintType`、`display: false`），文本给出 taskId、当前 revision 与未完成项数，并要求按该 revision 标记进行中与已验证完成项。
- 每 3 个静默轮次最多一次，避免每轮增长上下文；不写入会话、不改工具结果、不影响 revision。

影响：只改变模型请求里的一条隐藏提示，不改协议、持久化、绑定或 revision 语义。提示文本避开了 `tests/engineering-todo-test.mjs` 现有断言的匹配串（`Current engineering Todo`、`Read with engineering_todo get`、`Three consecutive identical tool calls`）。

## Approval

Status: approved
Approved revision: 1
Approved content SHA-256: b72930d035d16acfaf7570f9c026cce651ede86a9128e6c5bc302fc74d5c58d1（Goal + Design + Acceptance 正文，勾选框按 `- [ ]` 归一化后计算）
Evidence: 用户在调查结论后回复「Q1：(a) 继续实现哪一个」，即选择继续实现；范围按调查结论中的选项 A（改行为）执行，用户未逐条确认设计细节。

## Acceptance Criteria

- [x] 绑定清单有未完成项、且连续 3 个工具轮次未调用 `engineering_todo` 时，模型请求体包含进度提示；第 1、2、4 个静默轮次不包含。
- [x] 调用一次 `update` 后静默计数归零，下一个工具轮次不再提示。
- [x] 清单全部完成（无 `pending`／`in_progress`）后，连续 3 个工具轮次也不提示。
- [x] 现有回归不受影响：`npm run typecheck`、`npm test`、`node tests/engineering-todo-test.mjs` 通过。

## Implementation

1. `server/engineering-todo.ts`：context 钩子新增静默轮次统计与提示。
2. `tests/engineering-todo-test.mjs`：新增夹具场景（create → 4 次 read → update `in_progress` → read → update `completed` → 3 次 read），断言触发与不触发。
3. 构建与回归验证。
4. 同步 `docs/architecture-core.md`「Engineering Todo 与请求绑定」。

## Delivery

命令与运行证据：

- `npm run typecheck`：server／web／tests 三个 tsconfig 均无错误。
- `npm run build`：vite 与 `tsc -p tsconfig.server.json` 均成功。
- `npm test`：设计令牌 0 errors；vitest 208 个文件、1380 通过（1 skipped）。
- `node tests/engineering-todo-test.mjs`：PASS，新增场景位于脚本末尾。
- 红／绿证据：把阈值临时改为 `silent >= 30` 并重新 `npm run build:server` 后，同一测试在 `tests/engineering-todo-test.mjs:274` 断言失败（`false !== true`）；恢复源码、重新构建后再次 PASS。

与设计的差异：无，实现与 Design revision 1 一致。

文档处置：`docs/architecture-core.md`「Engineering Todo 与请求绑定」已补该提示的触发条件与边界；界面未改，`docs/ui-design.md` 无需同步；本文件保留为变更文档，未归档。

未决项：

- 夹具只能验证提示是否注入，真实模型是否照提示更新清单未做评测。
- 调查结论中的选项 B（面板「进行中」文字标签）与选项 C（工具描述／SKILL 文案约束）未实现。
- 工作区存在本次之外的既有改动（`server/agent-service.ts`、`web/src/styles.css`、`web/src/components/TaskLists.tsx` 等），本次未触碰、未提交。
