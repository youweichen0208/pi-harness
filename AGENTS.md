# pi-harness 项目指南

pi-harness 是 Oh My Pi 的 React 工作台和 Electron 桌面应用。OMP 负责模型、工具、技能、扩展、MCP、压缩、重试、子代理和会话树。Harness 负责浏览器协议、工作区与会话归属、文件服务、终端、Git、Wiki、小记、SSH、Playground 和桌面权限。

## 代码入口

- `runtime/omp-runtime.lock.json` 为正式发行物的唯一版本来源。`runtime/ensure-omp.mjs` 管理按架构校验、安装及缓存。修改协议和打包前先核对这两个文件与 `tests/omp-binary-test.mjs`。
- `server/omp/transport.ts` 与 `framing.ts` 实现 stdio RPC v2。普通请求等到会话绑定、能力注册和状态读取完毕。扩展初始化期间必须能回应 UI 请求。
- `server/omp/managed-session.ts`、`ownership.ts`、`registry.ts` 管理子进程、独占写入和持久身份。Web 与官方 TUI 交接期间持锁；禁止将会话恢复解释为授权重放中断的请求。
- `server/omp/workbench.ts` 与 `chat.ts` 把普通聊天和 Wiki 投影为 WebSocket 状态。`session_settled` 和原生 `get_state.isSettled` 判定会话空闲。用户发送有持久回执，重连先查回执。
- `server/node-agent.ts`、`playground-chat.ts` 与 `server/omp/wiki.ts` 管理受限助手。所有工具按当前客户端、会话、工作区和请求校验。普通聊天的 SSH 关联和桌面授权随运行实例失效。Wiki、SSH 与 Playground 使用各自的受限模型配置。
- `server/index.ts` 管理 HTTP、WebSocket 和工作台服务。`server/protocol.ts` 定义传输类型，`web/src/types.ts` 重新导出。变更协议时同步服务端和前端的 `protocol-version.ts` 与分发。
- `web/src/use-chat.ts` 管理状态和重连。`web/src/components/` 放置组件。`web/src/i18n.tsx` 同时维护中英文，`web/src/styles.css` 统一使用设计令牌。修改界面先核对相关组件、样式和界面测试。

## 工作台契约

修改文件及附件读 `server/files-service.ts`、`server/attachments.ts` 和 `server/user-attachments.ts`。终端、SCM 和改动面板读 `server/terminal-registry.ts`、`server/scm.ts` 和 `web/src/changes.ts`。命令折叠另读 `web/src/chat-transcript.ts`、`web/src/components/ExecutionGroup.tsx` 和 `web/src/components/CommandOutput.tsx`。终端归属规范化的项目目录，删除对话不能杀掉项目 PTY。

修改 Wiki 窗口、索引、双链、工作区、自动保存和历史前读 `web/src/components/WikiWorkbench.tsx`、`server/wiki-service.ts` 和 `server/wiki-links.ts`。修改 macOS 知识库配套应用另读 `electron/wiki-companion.mjs`。小记使用独立存储，见 `server/notes.ts`。编辑器格式命令共用 `web/src/rich-commands.ts`。

修改 SSH 准入或终端读 `server/node-workbench.ts` 和 `server/node-command-policy.ts`。Python 执行限制和 Notebook 读 `server/playground-python.ts` 和 `server/notebook-kernel.ts`。桌面 IPC、打包和服务安装分别读 `electron/main.mjs`、`electron-builder.yml` 和 `bin/pi-harness.mjs`。当前 Agent 行为以锁定版 OMP RPC 和运行时契约为准。

## 开发与发布

使用 Node.js ≥22.19.0、ESM 和 Tab 缩进。先运行 `npm run check:lockfile` 再安装依赖。开发命令为 `npm run dev`，生产启动为 `npm start`。提交前运行 `npm run typecheck`、`npm test`、`npm run build` 与 `npm run test:smoke`。协议变更增加真实锁定二进制验收。测试使用独立端口（≥8900）、临时 data-dir 和临时模型配置；只清理自己启动的进程。真实模型验收必须显式选择。

npm 包为 `@youweichen/pi-harness`，版本同步维护在 package.json 与 lockfile。桌面发布由 tag 触发，各平台运行已打包应用的回归再上传。Windows 终端读写失败必须阻断发布。详见 `.github/workflows/release-desktop.yml`。本地 issue/spec 放在不入库的 `.scratch/<feature>/`。五个 triage 标签为 `needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human` 和 `wontfix`。术语见 `GLOSSARY.md`。
