# 聊天执行轨迹与结论分层

## Goal

解决用户提出的四个痛点：视觉权重不均（展开的 `tool_search` 卡片又大又空，关键过程却折成极小单行）、信息层级混杂（技能加载、工具探测、文件/命令动作与结论平铺）、动作行缺少耗时与状态、界面中英混排。

范围：

1. 轨迹分组与阶段标签：连续同类操作按组给出可读的摘要（做了什么、结果如何），异常与空结果一眼可辨。
2. 过程轨迹与结论输出分层：最终结论独立排版。
3. 通用工具卡片（含 `tool_search`）降噪：收紧留白、参数行内化、空结果徽标。
4. 动作行元信息：命令折叠行补耗时与状态，路径突出。
5. 界面文案中英规则统一。

非目标：不改协议、持久化与工具执行；不做内容摘要或额外模型调用；不改右栏任务页；不自动展开成功输出；不恢复已结束的「Thought for Ns」思考行（另一会话已移除，另行确认）。

## Design

Design revision: 1

### 0. 协调前提（阻塞项）

另一个会话正在同一工作树改动同一批文件（13:15–13:39 仍有写入）：`MessageList.tsx`、`Message.tsx`、`ToolCallBlock.tsx`、`BashGroup.tsx`、`ProcessGroup.tsx`、`CodemodeCard.tsx`、`ThinkingBlock.tsx`、`styles.css`、`docs/ui-design.md` 及多个浏览器测试。本设计未获确认、且协调方式未确定前不动这些文件。

### 1. 轨迹分组与阶段标签

- 新增纯函数模块 `web/src/trace-groups.ts`（形状沿用 `todo-transcript.ts`）：`projectTrace(messages, running)` 返回 `{ messages, groups }`，`groups` 是以调用 id 为键的旁路映射 `{ kind, count, failed, empty, durationMs }`。不改协议块类型，不在块上挂未声明字段。
- 阶段种类：`skill`（技能加载）、`search`（grep／find／tool_search）、`read`、`command`（bash／bash_task）、`edit`（edit／write）、`other`。思考块不打断分组；正文与其他种类打断分组。
- 组头（已有 ReadGroup／ProcessGroup 的折叠行）统一加阶段标签（11px 弱化文字，不铺底色）与状态摘要：`执行 · 运行了 14 条命令 · 2 项失败 · 3.2s`、`读取 · 读取了 6 个文件`、`检索 · tool_search · 0 条结果`。
- 默认展开规则不变（成功组收起）；含失败或空结果的组在组头显示徽标，组内对应行保持可见。

### 2. 结论区块

- 判定：每个用户请求里，最后一条助手消息的最后一段正文（其后没有活动行、也没有下一条用户消息）渲染为结论区块；其余正文保持普通样式。
- 样式：正文沿用聊天文本的左边线和排版，上方留 12px；12px「结论」标签与首段相距 4px。
- 流式期间按普通正文渲染，回合结束（无运行中工具）后切换为结论区块。判定只影响样式，不改内容、不新增请求。

### 3. 通用工具卡片降噪

- `.transcript-tool.tool-card`：外边距 8px → 4px，圆角 `--r-lg` → `--r-md`，头部最小高度 40px → 32px、内边距 8px 12px → 6px 10px，正文与输出内边距同幅收紧。
- 参数：键值同行排布（键 11px 弱化等宽、值 12px 等宽、间距 4px 12px），「参数」标签保留为 11px 弱化文字。
- 空结果：输出为空或匹配 `No matching tools found.`／`No matches found`／`No files found matching pattern` 时，行内显示灰色徽标「0 条结果」（英文 `0 results`），展开后不再用 `<pre>` 孤零零摆一行，原始文本保留在悬停标题与次级行。
- 范围：所有通用工具卡片（`tool_search`、MCP 工具等），不只 `tool_search`。

### 4. 动作行元信息

- 命令行（已结束的成功行）右侧补耗时（≥0.1s，如 `120ms`）；失败行保留退出码与红色图标；运行中保留实时计时。读取行不加耗时（沿用既有用户决定）。
- 组头保留数量、失败数、总耗时，补阶段标签。
- 路径：读取／编辑／写入行保持等宽底色文件名；长绝对路径显示为「项目名/…/父目录/文件名」，若现有 `toolPathLabel` 已满足则不改。

### 5. 文案

- 规则：界面说明用界面语言；工具名、命令、路径、参数、退出码保留原文。
- 现状冲突：执行状态词（Done／Running／Thinking／Error／Cancelled）由 `chatStatusKeys` 强制英文，与中文动作词（运行了命令、读取了文件）混排。是否改为中文需用户确认（会推翻 `docs/ui-design.md` 的既有决定）。
- 「深度 review」属于模型回复措辞，不是 UI 文案，不在代码改动内。

### 影响

- 改动文件：新增 `web/src/trace-groups.ts`；`MessageList.tsx`、`Message.tsx`、`ToolCallBlock.tsx`、`BashGroup.tsx`、`ProcessGroup.tsx`、`i18n.tsx`、`styles.css`、`docs/ui-design.md`。
- 不改协议、持久化与工具执行；纯展示层投影。
- 与另一会话在途改动高度重叠（见 0）。

## Approval

Status: approved
Approved revision: 1
Approved content SHA-256: 7386590f37fb593372b2686874bf7de0589a3922e39888708dd083cac355eb6c（Goal + Design + Acceptance Criteria 三节正文，勾选框统一为 `- [ ]`、行尾去空格、LF、节间空一行后计算）
Evidence: 用户在设计呈交后回复「确认」。五项待定按建议执行：等另一会话结束后动手（核对：另一会话最后写入 13:39，确认时 22:44 无新写入）；状态词改为界面语言；卡片降噪覆盖所有通用工具卡片；每个请求最后一条助手消息的最后一段正文为结论；读取行不加「只读」标签。

## Acceptance Criteria

- [ ] 连续同类操作折叠后的组头显示阶段标签、数量、失败数与总耗时；失败或空结果有徽标且无需展开即可辨认。
- [ ] 每个请求的最终结论以结论区块渲染；中间正文与流式正文保持普通样式。
- [ ] 展开的通用工具卡片高度明显小于当前版本（头部 32px、正文内边距 6px 10px）；空结果显示「0 条结果」徽标。
- [ ] 已结束的成功命令行右侧显示耗时；读取行不显示耗时。
- [ ] 界面文案符合确认后的中英规则，中英文案同时补齐。
- [ ] `npm run typecheck`、`npm test` 通过；下列回归通过或按新契约更新断言。

## Implementation

1. `web/src/trace-groups.ts` + `tests/unit/trace-groups.test.ts`（纯函数，先红后绿）。
2. 组头阶段标签与摘要；命令行耗时。
3. 通用工具卡片收紧与空结果徽标；`tests/tool-card-redesign-browser-test.mjs` 扩展。
4. 结论区块；新增 `tests/trace-conclusion-browser-test.mjs`。
5. 文案规则与 `docs/ui-design.md` 同步；更新受影响的既有浏览器测试（`activity-rows`、`reading-hierarchy`、`bash-group-codex`、`classic-layout` 等）。

## Delivery

本次交接后用户明确选择执行状态词统一使用英文，覆盖 Approval 中此前的语言选择。阶段标签、结果数量和结论标签随界面语言。实现复用现有消息归并与工具行，统计与分类由 trace-groups.ts 提供；缺少任一成员耗时时省略合计。

验证：typecheck、build、npm test（1382 通过、1 跳过）及 trace-conclusion、tool-card-redesign、bash-group-codex、activity-rows 四项浏览器回归通过。classic-layout 等待已移除的 .compact-empty-create；reading-hierarchy 等待“试了 2 次”。两处在未修改的 810004c 上复现。
