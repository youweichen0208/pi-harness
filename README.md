# pi-harness

pi-harness 是 Oh My Pi（OMP）的 Web 和 Electron 工作台。在同一窗口里与模型对话、查看和编辑文件、运行终端、浏览 Git 改动、操作 SSH 节点和维护 Wiki。普通聊天、Wiki、节点助手和 Playground 助手共享仓库锁定的 OMP 版本，各自使用独立会话。

## 从源码运行

需要 Node.js 22.19 或更高版本。Linux 从源码安装 node-pty 时还需要 Python、make 和 C++ 编译器。

```sh
npm run check:lockfile
npm ci
npm run build
npm start
```

打开 `http://127.0.0.1:8787`。开发模式使用 `npm run dev`。从已安装的 npm 包启动可运行 `pi-harness --cwd /path/to/project --port 8787`。仓库中的迁移随下一次应用发布进入 npm 和桌面安装包。

## 第一次对话

1. 在设置中打开 **配置 OMP 模型**，选择普通聊天、Wiki、SSH 或 Playground，填写模型提供方、接口、Base URL、模型 ID 和密钥。每次保存只配置选定入口。普通聊天默认使用 `~/.omp/agent`，也支持已有的 OMP 配置。
2. 在侧栏添加 Workspace 和项目，打开对话。输入框支持附件、编辑器草稿、追加消息及停止。模型、思考档位、工具和可用命令取自当前 OMP 会话。
3. 桌面右栏上方是 **文件**，下方是 **任务**。拖动分隔线调整高度，双击复位。窄屏可从顶部打开文件或任务。在任务区查看待办、子代理、后台工作、重试和压缩，或发送旁问。用 `/tree` 查看会话树，`/fork` 派生会话。有已保存的对话时，可在空闲后打开 **OMP TUI**，退出后继续同一段 Web 对话。
4. 首次启动 CLI 时会按平台下载并校验官方 OMP。Electron 安装包和 Docker 镜像内置目标平台运行时。Web 服务默认监听回环地址。

## 在聊天页规划和执行

1. 从输入框下方的 **Normal** 菜单选择 **Plan**，或直接发送 `/plan 为导出功能补充回归测试`。单独发送 `/plan` 也能切换模式。计划由当前项目的 OMP 生成。
2. 在对话中回答 OMP 的问题，查看计划卡片。可以编辑正文、选中文字添加批注，或写下反馈点 **要求修改**。关闭审阅后，在 Plan 模式中用 `/plan-review` 重新打开最近的计划。
3. 按需选择执行模型和上下文，点 **批准并执行**。默认的 **仅使用计划** 会让 OMP 新建执行上下文，聊天页仍保留同一对话和之前的规划记录。也可以选择压缩或保留上下文。工具需要另行授权时，聊天页会单独询问。
4. 刷新页面会恢复当前状态。服务重启后可重新打开已落盘的计划，未确认的审批不会重发。执行结束且没有其他模式或后台任务时，聊天会回到 Normal。也可以取消审阅并退出 Plan。

### Precise、思考档位和模型预设

- 从 **Normal** 选择 **Precise**，或发送 `/precise <任务>` 让 OMP 检查遗漏并继续执行。单独发送 `/precise` 可以开启或退出。先退出 Plan、Vibe 或结束当前 Goal（含暂停中的目标）。
- 模型支持时，思考菜单和 `/effort ` 补全会显示 **持续（Persistent）**。使用 `/effort persistent` 可显式选择。自动档不会主动选择持续模式。
- 用 `/modelpreset save 工作` 保存当前角色和思考配置。同名保存会覆盖已有预设。打开模型菜单里的 **模型预设**，或发送 `/modelpreset`，搜索后按 Enter 切换，Esc 取消。切换同时更新当前会话和新会话的默认预设。用 `/modelpreset clear` 恢复配置中的角色模型，`/modelpreset list` 列出名称，`/modelpreset delete 工作` 删除预设。

### 音频消息

在普通聊天中可以播放、下载和重新附加 OMP 历史和工具结果中的音频。上传或重新发送时，工作台把音频作为文件引用交给 OMP。当前 RPC 的 `prompt` 直接接受文字和图片，音频能否被读取取决于 OMP 工具与当前模型。单个音频文件上限为 20 MiB，上传文件默认保留 14 天。浏览器无法解码时可以下载。撤回队列中的音频会随草稿一起恢复。

### 命令与补全

输入 `/pl` 会优先显示 `/plan` 和 `/plan-review`。在 `/plugins `、`/goal ` 等命令后输入空格或冒号可选二级命令。用 ↑↓ 选择，Tab 补全，Esc 关闭。Enter 在命令完整时发送，在部分匹配时补全。用 `/help` 查看当前目录，扩展、技能和提示模板仍由当前会话提供。

锁定版普通聊天的内置目录共 95 个主命令、10 个别名，30 组命令提供 162 个二级选项。下表列出 RPC 命令目录之外的 44 个主命令及 5 个别名。部分入口需要对应的原生设置、账号、设备或终端，菜单会标出已知限制。

| 用途 | 命令 | 在工作台中的行为 |
| --- | --- | --- |
| 模式与任务 | `/plan`、`/plan-review`、`/precise`、`/vibe`、`/goal`、`/guided-goal`、`/loop`、`/pause`、`/queue`、`/schedule`、`/tan`、`/omfg`、`/cleanse` | 使用原生模式、问答、调度和任务。退出交互进程可能结束正在共享的会话或定时任务 |
| 管理与协作 | `/agents`、`/extensions`（`/status`）、`/skills`、`/secrets`、`/debug`、`/collab`、`/join`、`/leave` | 显示 OMP 的面板或状态。共享或加入前需确认。密钥录入及部分诊断只在私密终端中操作 |
| 对话与历史 | `/new`、`/resume`、`/delete`、`/clear`、`/tree`、`/branch`（`/rewind`）、`/fork`、`/btw`、`/hub`（`/subagents`） | 使用项目内会话、会话树、旁问和子代理面板。分屏派生需要终端复用器 |
| 工作台 | `/copy`、`/open`、`/local`、`/git`、`/settings`、`/hotkeys`、`/setup`（`/providers`）、`/login`、`/logout`、`/live` | 复制回答、代码、命令或链接，预览会话文件，打开 Git、设置、账号或语音入口。`/local` 仅预览当前会话 512 KiB 以内的文本 |
| 仅限终端 | `/record`、`/exit`、`/restart`、`/quit`（`/q`） | 只显示使用限制，不会结束 Web 服务或把命令发给模型 |

普通聊天按需在 RPC 和原生交互进程之间交接会话，始终保留单一写入者。工作台通过 OMP 扩展和结构化界面事件显示计划、问题和工具请求。交接后需重新建立 SSH 关联和桌面授权。Wiki、SSH 与 Playground 助手保持各自的工具范围。

## 工作台

| 入口 | 可以做什么 |
| --- | --- |
| 普通聊天 | 使用 OMP 原生命令、技能、扩展、MCP 和工具，观察流式回答和工具执行 |
| Wiki | 编辑本地文档、使用双链和文档历史，在文档独立会话中调用已授权的 Wiki 工具 |
| SSH | 通过已保存的节点使用终端、SFTP 和受限节点助手，敏感命令由宿主确认 |
| Playground | 运行 Python 脚本及用例，在隔离的助手会话中生成代码修改建议 |
| 项目工具 | 文件树与预览、工作区终端、Git、独立小记和 Harness 界面插件 |

浏览器标签页通过 WebSocket 连接本机服务。普通会话以当前操作系统用户的权限工作。受限助手由服务端分配工作目录、配置目录和工具。旧 Pi 的配置、密钥与聊天文件保存在原位置。OMP 会话索引与新历史位于 Harness 数据目录下的 `omp/`。

## 部署与验证

```sh
docker compose up -d
pi-harness server install
pi-harness server status
```

开发检查先运行 `npm run check:lockfile`、`npm run check:protocol`、`npm run check:testenv`、`npm run check:test-integrity`，再运行 `npm run typecheck`、`npm test`、`npm run build` 和 `npm run test:smoke`。独立二进制验收使用 `npm run test:omp-binary -- /absolute/path/to/omp`。构建后运行 `npm run test:omp-interactive`，用锁定版二进制、临时配置、本地模型夹具和 Chromium 验证计划审批、Precise、Persistent、预设切换、音频恢复、命令补全与断线恢复。

`npm run check:omp-capabilities -- /path/to/rpc-wire.schema.json` 用锁定版本的 Schema 核对 [OMP RPC 校验表](tests/fixtures/omp-capabilities.md)。`npm run test:omp-advanced -- --suite=advanced --browser` 用本地模型夹具驱动发行物和浏览器。使用真实模型需单独授权。`npm run test:omp-stability` 离线验证双模型切换、断线恢复、并发、压缩、图片和长输入。`npm run test:omp-native` 离线验证自动压缩、模型回退、检查点与上下文切换、技能管理、结构化子代理交付、SSH 进度、隔离登录、补全和合成音频。

## English

pi-harness is a web and desktop workbench for Oh My Pi. It connects the official OMP executable to a React application over RPC v2. OMP runs the agent, tools, models and native session tree. The workbench manages workspace ownership, file editing, terminals, Git, notes, Wiki and SSH access.

Choose **Normal → Plan** in the composer or send `/plan <task>`. Read the plan, select text to comment, edit the draft, request changes and approve execution in chat. Use `/plan-review` to reopen a saved draft while in Plan mode. Starting fresh gives OMP a new execution context and keeps the planning history in the same chat. Tool approvals remain separate. Enter a space after a command such as `/plugins` to see its subcommands.

Use **Normal → Precise** or `/precise <task>` for OMP’s completion checks. When the current model offers Persistent, choose it in the effort menu or send `/effort persistent`. Save a preset with `/modelpreset save <name>`, then use **Model presets** or `/modelpreset` to search and switch. Switching also updates the default for new sessions. Use `/modelpreset clear` to restore the configured role models.

Audio in user messages and tool results can be played, downloaded and reattached. OMP receives audio uploads as file references (20 MiB per file). Reading the file depends on the tools and model in the session.

Run `npm run test:omp-interactive` after building to exercise the locked binary and Chromium against an isolated local model fixture. The suite covers plan review, feedback, approval, context choices, tool consent, reconnects and command completion.

Build from this checkout with Node.js 22.19+ using the commands above and open `http://127.0.0.1:8787`. Open **Settings → Configure an OMP model** to configure the selected profile. The ordinary chat profile defaults to `~/.omp/agent`. Wiki, SSH and Playground have their own profiles. The CLI downloads a verified target-specific binary on first use. Desktop and Docker builds include it for offline startup. Existing Pi transcripts and credentials stay in their original directories.

Run `npm run test:omp-stability` with the local model fixtures to check switching, reconnection, concurrent tasks, compaction, images and long inputs. Run `npm run test:omp-native` for automatic compaction, fallback, checkpoints, context changes, managed skills, structured subagent results, SSH progress, isolated sign-in, completion and synthetic audio.

[Official OMP repository](https://github.com/can1357/oh-my-pi) · [Runtime lock](runtime/omp-runtime.lock.json) · [License](LICENSE)
