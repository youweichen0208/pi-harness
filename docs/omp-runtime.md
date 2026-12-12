# OMP 运行时

发布锁位于 `runtime/omp-runtime.lock.json`。刷新时运行 `node scripts/lock-omp-runtime.mjs`。脚本读取正式 Release、固定提交下的 Wire Schema 与发布证书，使用 OpenSSL 验证分离 CMS 签名和证书链，并逐项比对签名清单与 GitHub 资产摘要。发布者证书变更需要核实新证书指纹。

首次使用时按系统、CPU 和 Linux libc 下载匹配资产到 `<dataDir>/omp/runtime/<tag>/<target>/`。可用 `PI_WEB_OMP_CACHE_DIR` 指定缓存；每次取得可执行文件都验证锁定摘要。Electron 打包时在资源内加入目标二进制的 gzip 副本，首次启动从该副本解包。Docker 构建时将可执行文件装入 `/opt/omp-runtime`。

## 会话

Node 创建 `omp --mode rpc-ui` 子进程，服务端持有会话目录与宿主工具定义。握手、协议 v2 协商、会话 UUID 绑定、工具与 URI 注册以及状态检查全部通过后才允许提示请求。初始化期间持续处理扩展弹窗。stdout 按物理行解码，超大输出先校验再重组。进程关闭时先关闭 stdin，再排空 stdout 并等待退出。

活动会话使用独立的 SQLite 排他事务，持锁范围覆盖子进程整个运行期。宿主在绑定前另外持久化子进程 PID，父进程退出后仍存活的子进程会阻止第二个写入者。会话索引位于服务数据目录的 `omp/sessions.sqlite`。认证、原始请求和凭据不写入索引。

## 验证

`npm run test:omp-binary -- /absolute/path/to/omp` 对真实二进制进行哈希校验，再用临时配置和本地模型服务验证 host tool 调用、取消、超过 1 MiB 的 Unicode 回复、状态收敛、双进程 lease 观察、扩展启动弹窗及同一个会话的 RPC → 官方 TUI → RPC 交接。已在 macOS arm64 观察到 OMP 对另一个活跃进程持有的会话返回 free，Harness 的所有权锁必须覆盖交接全过程。

明确需要真实模型时增加 `--claude-settings`。该模式从当前用户的 Claude Code 配置中只取模型、Anthropic 兼容端点和对应凭据，运行无项目内容的一次工具问答并核对随机验证码，测试后删除临时配置。每次调用会消耗所选模型的额度。

Playground 浏览器验收运行 `npm run build` 与 `node tests/playground-chat-test.mjs --browser`。首次运行会准备锁定二进制，可指定相同的已验证缓存。普通聊天和 Wiki 的恢复、隔离、收据及 TUI 交接由 `npm run test:omp-workbench` 验证。测试会在模型回复中途终止一个 OMP 进程，检查另一会话仍可用，并在重启后使用相同请求 ID 验证去重。SSH 浏览器验收使用 `node tests/node-agent-test.mjs --browser`。

## 四个入口

| 入口 | OMP 配置目录 | 可用工具和数据 |
| --- | --- | --- |
| 普通聊天 | `~/.omp/agent`，可通过 `PI_WEB_OMP_HOME` 选择 home | OMP 原生工具、模型和命令，外加当前客户端授权的 SSH 或桌面工具 |
| Wiki | `<dataDir>/omp/profiles/wiki/.omp/agent` | 当前知识库的列举、读取、搜索、版本校验写入。显式选定附加项目的单轮只读授权由服务端校验 |
| SSH | `<dataDir>/omp/profiles/ssh/.omp/agent` | 已连接节点的工具。命令遵循节点审批策略，客户端断开时撤销授权 |
| Playground | `<dataDir>/omp/profiles/playground/.omp/agent` | 当前草稿的修改提案，由用户审核应用。代码执行沿用工作台运行器 |

一个服务实例属于一个操作系统用户。部署给多个不互信的用户时，各自运行服务、profile 和数据卷。三个受限入口使用私有 home、工作目录、环境变量白名单和 `--no-tools --no-extensions --no-skills --no-rules --no-context-files`。启动时检查 OMP 的实际工具清单。进程仍受宿主操作系统用户权限约束。

Wiki URI 使用 `wiki://<session-id>/<相对文档路径>`。读取返回正文和版本。写入要求同一 URI 带上读取到的 `?version=<sha256>`。路径、符号链接、知识库、版本与大小校验在服务端执行。成功更新记入 Wiki 改动记录，保存与审计失败会进入错误路径。

## 会话和界面

- `prompt` 的响应表示准入。`prompt_result` 描述该请求完成、被中止或出错。如果其中的 `sessionSettled` 为 false，工作台继续显示运行中，并读取 `get_state.hasPendingAsyncWork` 区分后台任务与其他排队工作。OMP 可以启动后续模型轮次，直到 `session_settled` 结束这段活动。断线后按请求 ID 查询持久化回执。
- 聊天会话与 Wiki 在协商 v2 后启用 `set_event_filter({ events: null, messageUpdates: "delta" })`，由服务端 `server/omp/delta-assembler.ts` 按 OMP `messageId` 增量重建流式消息，并向前端换算投影 `contentIndex`。OMP `ThinkingContent` 同时投影为 `thinking` 与 `displaySummary`（流式携带 `summaryDelta: true`），`narration: true` 投影为正文，`redactedThinking` 标记 `redacted: true`，`anthropicServerTool`、`pythonExecution`、`hookMessage`、`fileMention` 与 `bashExecution` 均保留可见投影。
- 聊天、工具输出、思考、表单、队列（含单条移除、follow-up 提前插话、立即中止并发送队列）和会话树（含 `abort_branch_summary` 取消分支摘要）使用 OMP RPC。会话活动展示 Todo（支持 `set_todos` 编辑）、Goal 模式（`goal` 创建/暂停/继续/取消与顶置状态条）、Handoff（`/handoff` 与活动面板交接）、子代理（保留思考与工具记录）、后台等待、重试/回退/预热/顾问审阅/TTSR 规则以及旁问。模型菜单支持 `@` 快捷角色查询（`get_model_picker`）、快慢模式与队列/中断模式设置，模型配置弹窗支持已连接账号凭据查询与登出（`get_logout_accounts`/`logout`），用量弹层展示生成速率（`tokensPerSecond`）与配额状态（`usageLimit`）。桌面听写与实时语音需要显式启动，浏览器支持 WebRTC `live_connect` 与 `live_mute`。
- 主聊天可以从空闲且已落盘的会话交接至官方 TUI。服务先排空 RPC，等待 PTY 退出，再以相同的 UUID 打开历史。受限入口始终使用各自的能力清单。
- 每个项目和每个所有者最多有 8 个运行实例，单个服务数据目录最多 24 个。闲置后台会话在 15 分钟后回收。所有权事务和进程记录涵盖整个交接过程。
- 宿主的项目设置、笔记、终端和 Wiki 文档保存在原目录。新会话索引位于 `<dataDir>/omp/`。旧 Pi 的历史、凭据和恢复记录保留在原位置。

## 发布验证

| 验证对象 | 可重复的入口 |
| --- | --- |
| 版本、签名、平台与摘要 | `node scripts/lock-omp-runtime.mjs` |
| 冷缓存并发、下载截断、损坏缓存、升级失败及离线切换版本 | `node tests/omp-install-test.mjs` |
| npm 包首次使用 | `npm run build && npm run test:omp-npm` 在临时目录安装实际 tarball，以 CLI 启动服务并验证首次下载、版本和原生会话就绪 |
| 原生进程、协议、取消与所有权交接 | `npm run test:omp-binary` |
| 后台任务返回、模型后续轮次与会话结束 | `npm run test:omp-workbench` 验证 Bash，追加 `-- --background=eval` 或 `-- --background=task` 分别验证 Eval 和子代理 |
| 工作台、版本化文件、SSH 和 Playground | `npm run build && npm run test:smoke` |
| Electron 知识库冷启动与浮动助手窗口 | `node tests/wiki-assistant-window-test.mjs --window-only` |
| 真实 OMP 思考流式/落盘、Goal、Todo 与用量浏览器验收 | `node tests/omp-thinking-and-controls-browser-test.mjs` |
| 临时 profile 的真实模型验证 | `node tests/omp-live-workbench-test.mjs --claude-settings`，Wiki 工具回读增加 `--wiki` |
| 项目切换、空会话复用与长历史 | `node tests/project-switch-test.mjs`、`node tests/project-new-chat-test.mjs`、`node tests/long-history-browser-test.mjs` |
| Electron 包内资源、离线启动 | `node tests/omp-packaged-test.mjs <Resources/app> <Electron 可执行文件>` |
| 升级后的工作台用户数据 | `node tests/packaged-upgrade-test.mjs <旧程序> <旧 app 根目录> <新程序> <新 app 根目录>` |

本次锁定版在 macOS arm64 的双进程受限夹具中，两个进程就绪后采样 RSS 分别为 468080 和 256976 KiB，启动到完成绑定分别耗时 2741 和 187 毫秒。样本包含首次初始化和暖启动。自定义扩展、MCP、工具和模型请求会影响生产负载。Linux arm64 的 Electron 和 Docker 以及 macOS arm64 Electron 均执行了包内离线启动验证。Windows 的原生执行由发布工作流验证。

v19.5.1 迁移验收使用 Claude Code 配置中的 `deepseek-v4.1-flash`。普通聊天通过 WebSocket 收到真实回复，Wiki 会话通过 `wiki_read` 读取了测试文档中的随机验证码。后台 Bash、Eval 和 Task 分别在临时 profile 配合本地模型夹具验证，三种任务均在首轮让出后自动触发后续轮次，工作台能读取已结束子代理的对话记录。Docker 替换容器后，在断网状态下从同一数据卷恢复了原会话 ID 和模型。桌面升级测试使用已安装的 2.13.1 作为旧版，在临时数据目录中验证 2.13.2 能继续读取工作台数据。

Windows x64 桌面验收使用 `.github/workflows/verify-windows-desktop.yml`。选中包含本次改动的分支，保留空的 `release_tag`，即可在 Windows runner 上构建并测试当前源码、打包程序与便携版重启。
