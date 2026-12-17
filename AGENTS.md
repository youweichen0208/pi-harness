# pi-harness 项目指南

pi-harness 是当前以 Oh My Pi（OMP）为内核的 React 工作台与 Electron 桌面应用：OMP 负责模型、工具、技能、扩展、MCP、压缩、重试、子代理和会话树（行为以锁定版 RPC 为准）；Harness 负责浏览器协议、工作区与会话归属、文件、终端、Git/Review、Wiki、小记、SSH、Playground、内嵌浏览器和桌面权限。

## 上下文指针（按需读取）

- **切回官方 Pi v1.10.0 迁移**（设计、实施、契约或架构决策）：先读 `.scratch/official-pi-migration/design-plan.md` 与 `.scratch/official-pi-migration/spike/REPORT.md`；阶段 4 切换完成后用 `.scratch/official-pi-migration/AGENTS.target.md` 替换本文件。
- **领域术语与界面文案命名**：先读 `GLOSSARY.md` 与 `CONTEXT.md` 中的术语及 `_Avoid_` 禁用词。
- **桌面打包与三平台发布门禁**：先读 `.github/workflows/release-desktop.yml` 与 `.github/workflows/ci.yml`。

## OMP 与会话硬契约

- **发行物锁定**：改协议或打包前核对 `runtime/omp-runtime.lock.json`、`runtime/ensure-omp.mjs` 与 `tests/omp-binary-test.mjs`；锁文件是唯一版本源，安装/缓存按平台与架构校验大小与 SHA-256。
- **初始化门禁**：`server/omp/transport.ts`、`server/omp/framing.ts`、`server/omp/session.ts`。stdio RPC v2 须在会话绑定、能力注册和状态读取完成后放行普通请求；扩展初始化期间保持响应 UI 请求。
- **子进程、独占锁与交接**：`server/omp/managed-session.ts`、`server/omp/ownership.ts`、`server/omp/registry.ts`。Web 与官方 TUI 交接期间持续持有 SQLite 进程级独占锁；恢复会话时将中断请求留给用户手动重发，不自动重放。
- **空闲与状态同步**：`server/omp/workbench.ts`、`server/omp/chat.ts`、`web/src/use-chat.ts`。主会话空闲以 `session_settled` 和原生 `get_state.isSettled` 为准。
- **发送回执**：`server/prompt-receipts.ts` 仅记录接收事实。重连时先按原请求 ID 查持久回执；结果未知时保留草稿等待用户重发。
- **受限助手与临时授权**：`server/omp/wiki.ts`、`server/node-agent.ts`、`server/playground-chat.ts`、`server/omp/shared-model.ts`。Wiki、SSH、Playground 即使共享模型配置，也各自隔离配置目录、会话与工具白名单，工具调用按当前客户端、会话、工作区和请求校验；普通聊天的 SSH 关联、内嵌浏览器与桌面授权随运行实例失效。

## 按改动查入口

| 改动领域 | 先读文件与应保持的行为 |
| --- | --- |
| HTTP / WebSocket 协议 | `server/index.ts`、`server/protocol.ts`、`web/src/types.ts`；改协议同步更新 `server/protocol-version.ts` 与 `web/src/protocol-version.ts`。 |
| 模型配置与共享 | `server/omp/model-config.ts`、`server/omp/shared-model.ts`、`server/omp/model-test.ts`。 |
| 界面与样式 | `web/src/components/` 相关组件与对应浏览器用例；`web/src/i18n.tsx` 同步中英文，`web/src/styles.css` 仅用设计令牌（过 `npm run check:design`）。 |
| 任务、子代理与规划卡 | `web/src/components/ActivityPanel.tsx`、`SubagentPanel.tsx`、`WorkspaceOverview.tsx`、`OmpPlanCard.tsx`、`server/omp/interactive-session.ts`。 |
| 命令折叠与工具输出 | `web/src/chat-transcript.ts`、`web/src/components/ExecutionGroup.tsx`、`web/src/components/CommandOutput.tsx`。 |
| 文件与附件 | `server/files-service.ts`、`server/attachments.ts`、`server/user-attachments.ts`。 |
| 终端、SCM 与 Review | `server/terminal-registry.ts`、`server/scm.ts`、`server/scm-review.ts`、`server/scm-operation.ts`、`web/src/changes.ts`、`web/src/components/ReviewActions.tsx`。PTY 归属规范化项目目录，切换或删除对话后继续运行。 |
| Wiki 与配套应用 | `web/src/components/WikiWorkbench.tsx`、`server/wiki-service.ts`、`server/wiki-links.ts`、`server/wiki-history.ts`、`server/wiki-deletion.ts`；macOS 独立窗口另查 `electron/wiki-companion.mjs`。 |
| 小记与富文本编辑器 | `server/notes.ts`、`web/src/rich-commands.ts`。 |
| 内嵌浏览器与桌面控制 | `server/embedded-browser.ts`、`electron/embedded-browser.mjs`、`runtime/omp-web-extension.mjs`（Qwen 4 截图 hook）、`server/desktop-control.ts`、`server/omp/desktop-action.ts`。 |
| SSH 准入与节点代理 | `server/node-workbench.ts`、`server/node-command-policy.ts`、`server/omp/remote.ts`。 |
| Playground 与 Notebook | `server/playground-python.ts`、`server/notebook-kernel.ts`、`server/playground-chat.ts`。 |
| 桌面 IPC、打包与 CLI | `electron/main.mjs`、`electron-builder.yml`、`bin/pi-harness.mjs`。 |

## 工作纪律与验证门禁

- **工作区与基线**：动手前先看 `git status --short`，完整保留用户未提交改动；缺陷修复先按用户路径复现并写出能变红的回归测试，再修复并重跑同一路径。
- **分段与接续**：长任务按可独立验收里程碑分段汇报；跨会话状态、设计草案与本地 spec 存入不入库的 `.scratch/<feature>/`（仅记目标、约束、验证结果、待办和预算，不落盘凭据）；扩大权限或变更交付目标前先征得同意。
- **代码约定**：Node.js ≥22.19.0、ESM、Tab 缩进；安装依赖前先过 `npm run check:lockfile`。
- **测试隔离**：自起服务必须用 `tests/lib/isolated-server.mjs` 与 `tests/lib/test-env.mjs`（独立端口 ≥8900、临时 data-dir、临时模型配置，只清理自己启动的进程）。默认用本地模型夹具；真实模型验收须用户显式授权、指定模型并遵守请求预算。

| 改动类型 | 针对性验收（依赖 `dist/` 的用例先 `npm run build`） |
| --- | --- |
| 逻辑 / 单测 | `npm run test:unit -- <test-file>`（如 `tests/unit/omp-transport.test.ts`） |
| 协议 / 锁定二进制 | `npm run check:protocol` + `npm run test:omp-binary` |
| 发送与重连 | `node tests/prompt-receipts-test.mjs`（验证回执丢失、刷新与重启后不重跑且保留草稿） |
| 终端作用域 | `node tests/terminal-workspace-scope-test.mjs` |
| 界面与保存 | 跑 `tests/` 对应 Playwright / Electron 用例；改布局须人工查宽窄屏与明暗截图，改保存逻辑须重开文件核对磁盘 |

- **提交前门禁**：`npm run typecheck`、`npm test`（含 `check:design`）、`npm run build`、`npm run test:smoke`；文档改动另过 `git diff --check`。
- **发布与协作**：`@youweichen/pi-harness` 版本同步更新 `package.json` 与 `package-lock.json`；三平台桌面打包在各自已打包应用回归通过后才上传，**Windows 终端读写失败必须阻断发布**。Issue 分诊标签：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。
