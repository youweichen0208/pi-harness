# pi-harness 项目指南

pi-harness 是官方 Pi（`@earendil-works/pi-coding-agent`）的 React 工作台与 Electron 桌面应用：Pi SDK 负责模型、原生工具、会话树、Skills、MCP 与 Codemode；三个内置 Extension 负责规划审批、子代理与阶段任务/后台命令；Harness 负责浏览器协议、进程隔离、权限边界、文件、终端、Git/Review、Wiki、小记、SSH、Playground、内嵌浏览器和桌面能力。

## 上下文指针（按需读取）

- **架构与升级决策**：[产品范围](docs/adr/001-product.md)、[Worker 与权限](docs/adr/002-runtime.md)、[存储与恢复](docs/adr/003-storage.md)、[协议 v94](docs/adr/004-protocol.md)。

- **领域术语与界面文案命名**：先读 `GLOSSARY.md` 与 `CONTEXT.md` 中的术语及 `_Avoid_` 禁用词。
- **桌面打包与三平台发布门禁**：先读 `.github/workflows/release-desktop.yml` 与 `.github/workflows/ci.yml`。
- **Pi SDK 升级契约**：升级 `@earendil-works/pi-coding-agent` / `@earendil-works/pi-ai` 前按「改锁 → 跑 Pi SDK 契约测试 → 审阅上游 changelog → 跑全量门禁」执行。

## Pi 内核、Worker 与安全契约

- **内核锁定**：`package.json` 与 `package-lock.json` 精确锁定 `@earendil-works/pi-coding-agent` 与 `@earendil-works/pi-ai` 为同一稳定版（当前 `1.10.0`）。内置 Pi TUI 与 Worker 统一由 `process.execPath`（Electron 下加 `ELECTRON_RUN_AS_NODE=1`）启动，TUI 指向 `node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`，不依赖系统全局 `node` 或 `pi`。
- **Runtime 生命周期**：每个活跃会话运行在独立 Node 子进程（Pi Session Worker），内部用 `createAgentSessionRuntime()` 承载会话（`newSession()` 仅挂在 `AgentSessionRuntime` 与显式桥接的命令上下文）。初始化后必须 `await session.bindExtensions(...)` 激活钩子；退出前必须 `await runtime.dispose()` 等待在途 OAuth 写回完成。空闲 Worker 按超时 LRU 回收；并发 Worker 触顶且全忙时直接拒绝新会话并提示，只读历史浏览不占 Worker 名额。
- **威胁模型与 IPC 身份绑定**：主进程严格按 `fork()` 连接句柄绑定 `(clientId, sessionId, runtimeId, entryType, allowedTools)`，拒绝一切自报不匹配身份的 IPC 消息。该机制防止跨会话越权与受限助手冒充普通聊天；普通聊天 Worker 与当前 OS 用户同权限运行且加载用户第三方扩展，不构成 OS 级磁盘沙箱。
- **OAuth 刷新与受限助手隔离**：
  - 主进程与普通聊天 Worker 统一复用公开 API `ModelRuntime`（由 SDK 管理凭据文件锁与刷新），严禁手写裸读写 `~/.pi/agent/auth.json` 的刷新代码。
  - Wiki、SSH、Playground 运行在隔离 `HOME` / `agentDir` 下，通过 **`tools: [...allowedCustomTools]`** + `customTools` + `DefaultResourceLoader({ noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp", "codemode", "tool-search"] })` 构造（禁用 `noTools: "all"`，它会同时清空 `customTools`），启动后断言 `activeTools === allTools === allowedCustomTools`，并禁用 `ask`。
  - 受限助手绝不下发 refresh token，通过自定义内存态 `CredentialStore` 注入 `ModelRuntime.create({ credentials })`，按需经 IPC 向主进程拉取仅限当前授权 provider 的短期 access token；刷新令牌失效时返回明确重登提示。
- **三个内置 Extension（Web 与内置 Pi TUI 共用）**：
  - 统一拆分为无头 Core 状态机（`appendEntry()` 持久化 + 纯单测）与 Web Worker / TUI 展示适配层，不向用户的全局扩展目录安装文件。
  - **Plan**：规划期用扩展 API 的 `setActiveTools()` 限制工具列表，以 `before_provider_request` 过滤请求，并在 `tool_call` 再次检查来源与权限，一律禁用 `bash`、`codemode`、MCP 工具与宿主副作用工具；执行模型从 Pi 可用模型直接选 `{ provider, modelId, thinkingLevel }`；「仅使用计划（Fresh Context）」在主进程 SQLite 意图日志保护下执行（`写意图 → runtime.newSession({ parentSession }) → 绑新锁 → 核对首条用户消息已落盘 → 同事务更新索引并完成意图 → 释旧锁`），审批强绑定 `{ sessionId, runtimeId, planId, revision }` 防重入。
  - **Subagent**：与父会话共用同一个会话 Worker，最多 4 路并发；对 SSH / 浏览器 / 桌面工具实施防模型越权的**逻辑隔离**（不注册 + `tool_call` 拦截），禁用递归 `task` 与 `ask`；子对话落盘至专用隔离目录 `dataDir/pi/subagents/<parentSessionId>/<agentId>.jsonl`，绝不写入 Pi 项目会话根目录，父会话 `appendEntry()` 仅存轻量索引。
  - **Tasks**：后台命令独立于项目 PTY，以独立进程组（Unix）或进程树（Windows）运行并做有界输出缓冲；主进程 SQLite 登记 `{ pid, pgid, startTime, bootId }`，监听 Worker `exit` 即时清扫，主进程启动时校验 `bootId` 与进程启动时间做兜底清扫（防误杀复用 PID，不可校验时 fail-safe 只标 `interrupted`），绝不自动重跑。
- **锁、外部 CLI 冲突与空闲判定**：
  - Web ↔ 内置 Pi TUI 交接前须确认主会话 `isIdle === true` + `agent_settled`、无活跃子代理与未结弹窗/审批；交接全程持有 SQLite 进程级独占锁。
  - 与外部官方 Pi CLI 共用会话目录；用 `{ ino, size, mtimeNs, tailHash(末尾 4 KiB) }` 监听外部变更（Windows 叠加轮询，`fs.watch` 失效降级为发前必检）：空闲态自动重载并通知，流式态标 `externalConflict` 暂停自动续写，本轮 settle 后由用户选择重载或另存分支。
  - 发送回执由 `server/prompt-receipts.ts` 持久化，重连先查回执，结果未知保留草稿；`~/.omp/` 与旧 `dataDir/omp/` 永久只读零改动，不保留 OMP 解析器。

## 按改动查入口

| 改动领域 | 先读文件与应保持的行为 |
| --- | --- |
| HTTP / WebSocket 协议 | `server/index.ts`、`server/protocol.ts`、`web/src/types.ts`；改协议同步更新 `server/protocol-version.ts` 与 `web/src/protocol-version.ts`。 |
| 工作台与协议状态 | `server/pi/workbench.ts`、`server/pi/chat.ts`、`server/pi/events.ts`、`web/src/use-chat.ts`。 |
| 会话 Worker 与权限 | `server/pi/managed-session.ts`、`server/pi/pool.ts`、`server/pi/connection.ts`、`server/pi/ipc.ts`、`server/pi/identity.ts`、`server/pi/worker.ts`、`server/pi/runtime.ts`、`server/pi/host-tools.ts`。 |
| 对话归属、锁与交接 | `server/pi/storage-path.ts`、`server/pi/catalog.ts`、`server/pi/ownership.ts`、`server/pi/session-file.ts`、`server/pi/plan-journal.ts`、`server/pi/tui.ts`、`server/pi/tui-wire.ts`、`server/pi/extensions/tui.ts`。 |
| 模型、登录与受限助手 | `server/pi/models.ts`、`server/pi/model-config.ts`、`server/pi/provider-auth.ts`、`server/pi/assistant.ts`、`server/pi/assistant-runtime.ts`、`server/pi/wiki.ts`。 |
| 内置 Extension | `server/pi/extensions/plan.ts`、`server/pi/extensions/subagents.ts`、`server/pi/extensions/tasks.ts` 与 `server/pi/extensions/background.ts`。另查 `server/pi/plan-host.ts`、`server/pi/job-registry.ts` 和对应 UI（`web/src/components/ActivityPanel.tsx`、`SubagentPanel.tsx`、`WorkspaceOverview.tsx`、`web/src/components/PiPlanCard.tsx`、`web/src/components/PiAskCard.tsx`）。 |
| 界面与样式 | `web/src/components/` 相关组件与对应浏览器用例；`web/src/i18n.tsx` 同步中英文，`web/src/styles.css` 仅用设计令牌（过 `npm run check:design`）。 |
| 命令折叠与工具输出 | `web/src/chat-transcript.ts`、`web/src/components/ExecutionGroup.tsx`、`web/src/components/CommandOutput.tsx`。 |
| 文件与附件 | `server/files-service.ts`、`server/attachments.ts`、`server/user-attachments.ts`。 |
| 终端、SCM 与 Review | `server/terminal-registry.ts`、`server/scm.ts`、`server/scm-review.ts`、`server/scm-operation.ts`、`web/src/changes.ts`、`web/src/components/ReviewActions.tsx`。PTY 归属规范化项目目录，切换或删除对话后继续运行。 |
| Wiki 与配套应用 | `web/src/components/WikiWorkbench.tsx`、`server/wiki-service.ts`、`server/wiki-links.ts`、`server/wiki-history.ts`、`server/wiki-deletion.ts`；macOS 独立窗口另查 `electron/wiki-companion.mjs`。 |
| 小记与富文本编辑器 | `server/notes.ts`、`web/src/rich-commands.ts`。 |
| 内嵌浏览器与桌面控制 | `server/embedded-browser.ts`、`electron/embedded-browser.mjs`、`server/desktop-control.ts`、`server/pi/desktop-action.ts`、`server/pi/extensions/web-screenshot.ts`（Qwen 4）。 |
| SSH、Playground 与 Notebook | `server/node-workbench.ts`、`server/node-command-policy.ts`、`server/node-agent.ts`、`server/playground-python.ts`、`server/notebook-kernel.ts`、`server/playground-chat.ts`。 |
| 桌面 IPC、打包与 CLI | `electron/main.mjs`、`electron-builder.yml`（保持 `asar: false` 与 Pi `README.md`/`docs`/`examples` 的 `extraResources`）、`bin/pi-harness.mjs`、`Dockerfile`。 |

## 工作纪律与验证门禁

- **工作区与基线**：动手前先看 `git status --short`，完整保留用户未提交改动；缺陷修复先按用户路径复现并写出能变红的回归测试，再修复并重跑同一路径。
- **分段与接续**：长任务按可独立验收里程碑分段汇报；跨会话状态、设计草案与本地 spec 存入不入库的 `.scratch/<feature>/`（仅记目标、约束、验证结果、待办和预算，不落盘凭据）；扩大权限或变更交付目标前先征得同意。
- **代码约定**：Node.js ≥22.19.0、ESM、Tab 缩进；安装依赖前先过 `npm run check:lockfile`。
- **测试隔离**：自起服务必须用 `tests/lib/isolated-server.mjs` 与 `tests/lib/test-env.mjs`（独立端口 ≥8900、临时 data-dir、临时模型配置，只清理自己启动的进程）。默认用本地模型夹具；真实模型验收须用户显式授权、指定模型并遵守请求预算。

| 改动类型 | 针对性验收（依赖 `dist/` 的用例先 `npm run build`） |
| --- | --- |
| Pi SDK / 升级 | `npm run test:pi-contract`（覆盖事件、扩展、`appendEntry` 分支重放、工具防逃逸、`ModelRuntime` 文件锁） |
| 协议 | `npm run check:protocol` + `node tests/version-handshake-test.mjs` + 93/94 前后端缓存重载验证 |
| 权限与安全边界 | IPC 伪造身份负面测试 + Plan/受限助手注入用户写扩展与 `mcp.json` 防逃逸测试 |
| 可靠性与崩溃恢复 | Worker 崩溃注入 + Fresh Context SQLite 意图日志崩溃点测试 + 孤儿进程清扫防 PID 复用误杀测试 |
| 发送、重连与终端 | `node tests/prompt-receipts-test.mjs`、`node tests/terminal-workspace-scope-test.mjs` |
| 界面与保存 | 跑 `npm run test:pi-browser` 和 `tests/` 对应 Playwright / Electron 用例；改布局须人工查宽窄屏与明暗截图，改保存逻辑须重开文件核对磁盘 |

- **提交前门禁**：`npm run check:lockfile`、`npm run check:protocol`、`npm run check:testenv`、`npm run check:test-integrity`、`npm run typecheck`、`npm test`（含 `check:design`）、`npm run build`、`npm run test:pi-contract`、`npm run test:smoke`；文档改动另过 `git diff --check`。
- **发布与协作**：`@youweichen/pi-harness` 版本同步更新 `package.json` 与 `package-lock.json`（预览版用 `--tag next`）；三平台离线打包回归通过后才上传，**Windows 终端读写失败必须阻断发布**。Issue 分诊标签：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。
