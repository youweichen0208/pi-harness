# pi-harness

## 3.0.0-alpha.1 · Web 和 Node CLI 预览版

此版本使用官方 Pi SDK 1.10.0。安装本地预览包后，在项目目录用 Node.js 22.19.0 或更高版本启动。

```sh
npm install --prefix ./preview ./youweichen-pi-harness-3.0.0-alpha.1.tgz
./preview/node_modules/.bin/pi-harness --cwd . --no-browser
```

浏览器打开 `http://127.0.0.1:8787`。首次使用可在 **设置 → 模型配置** 添加模型。已有的 Pi 配置默认在 `~/.pi/agent`，项目对话使用 Pi 的 JSONL 目录。工作台在 `~/.pi-web/pi` 保存索引、发送回执和独占锁。环境变量 `PI_CODING_AGENT_DIR` 和 `PI_WEB_DATA_DIR` 可以分别指定这两个目录。

- 已开放普通对话、流式工具结果、附件、模型设置、对话树、导出、文件、终端、Wiki 文档、SSH 终端和 Playground 执行。首次打开项目会新建对话，之后恢复上次选择。中断时请检查草稿并手动重发。
- 预览版暂未开放规划、子代理、任务、Wiki / SSH / Playground 助手、宿主自动操作和内置 TUI。桌面安装包将在后续阶段单独验证。
- 与 2.x 的页面协议不兼容。服务切换后请刷新页面。旧版 OMP 数据保留在原处。要回退，请先停止预览服务，再使用 2.13.2 安装包。旧版无法看到 Pi 新建的对话。

## Web and CLI preview

Run the local package with Node 22.19.0 or newer. Pi SDK 1.10.0 uses the official Pi profile and session directories. Refresh browser tabs after upgrading or rolling back. The preview supports ordinary chat, file editing, terminals, Wiki documents, SSH terminals and Playground execution. Planning, subagents, tasks, restricted assistants, host automation and the TUI are pending. Stop the preview and reopen 2.13.2 to access earlier OMP data.

---

## 2.x 历史使用说明

以下运行时、模型设置、桌面和部署步骤仅适用于旧版。The remaining reference describes version 2.x.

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

1. 打开 **设置 → 模型配置**，选择协议，填写服务商、Base URL、API 密钥和模型 ID。保存一次即可在对话、Wiki、SSH 和 Playground 中使用。普通聊天默认使用 `~/.omp/agent`，也支持已有的 OMP 配置。
2. 在侧栏新建 Workspace，点 **添加项目文件夹** 打开第一个项目。之后点工作区名称，从下拉菜单添加更多项目。输入框支持附件、编辑器草稿、追加消息及停止。模型、思考档位、工具和可用命令取自当前 OMP 会话。
3. 右栏默认收起。点顶栏的 **插件**、**Skills**、**终端**、**任务** 或 **文件**，右栏就会切换到对应工具。再点一次即可收起。窄屏下可以从 **更多** 打开工具。
   - 在 **插件** 列表中打开界面插件，点左上角的返回箭头回到列表。点底部的 **重新加载插件** 刷新列表。
   - 在 **Skills** 中按名称或说明搜索技能。选中后，技能命令会插入聊天草稿，原有正文保留，确认后再发送。
   - **终端** 使用左侧选中的项目。点标签栏的 **+** 新建终端，双击标签或按 F2 重命名。收起右栏或切换工具时，命令继续运行。点标签上的 **×** 关闭该终端。
4. Agent 开始执行并列出新任务清单时，右栏会自动展开 **任务**。正在终端中输入时，任务清单不会打断操作。手动收起后，同一清单的进度更新不会重复打开面板。**任务清单**下方是**子代理**和**后台任务**。点子代理名称可展开详情，点右侧图标在主对话旁打开独立标签，查看记录、发送指引或停止执行。关闭标签不会停止子代理。后台任务按名称、状态和耗时排列，展开后可返回对应的对话记录。点任务标题旁的网格图标，可切换到含**产物**的精简视图。点精简视图右上角的清单图标可返回完整列表。当前目标和旁问可从 **设置 → 会话操作** 查看。在顶栏点 **Review** 查看代码改动。用 `/tree` 查看会话树，`/fork` 派生会话。有已保存的对话时，可在空闲后打开 **OMP TUI**，退出后继续同一段 Web 对话。
5. 首次启动 CLI 时会按平台下载并校验官方 OMP。Electron 安装包和 Docker 镜像内置目标平台运行时。Web 服务默认监听回环地址。

### 添加兼容 Anthropic 或 OpenAI 的模型

按服务商支持的接口选择 **Anthropic Messages**、**OpenAI Chat Completions** 或 **OpenAI Responses**。可以使用 **自定义**、**阿里云百炼** 或 **官方 API**。在 **模型列表** 中按服务商或模型名搜索，点已配置的模型即可载入地址、协议和模型 ID。已保存的密钥不会回填到页面。

以百炼的 Qwen 为例，先选协议，再点 **阿里云百炼**。表单会填入北京地域按量付费的 Base URL 和示例模型 ID。核对账号实际开通的模型和[地域地址](https://help.aliyun.com/zh/model-studio/base-url)，然后填写 API 密钥。可粘贴完整请求地址，检查下方的 POST 路径后保存。

同一服务商的多个模型可共用一个 API 密钥和 Base URL。在 **模型 ID** 旁点 **添加模型** 或按 Enter 新增一行，也可以直接粘贴多个 ID，用换行、英文逗号或中文逗号分隔。保存时自动去重，保留已有模型及其参数。移除输入行只会修改本次填写的列表。

同一服务商标识仅绑定一个协议和地址。切换协议、服务商或地址后，密钥输入框会清空。给已有服务商添加模型时，留空即可沿用原密钥。如果其他入口已有不同的连接配置，请换一个服务商标识。保存后，已有对话仍使用原来的模型。要切换模型，选中需要的模型，再点 **在当前对话使用**。

要检查连通性，点已保存模型或正在填写的模型 ID 旁的 **测试**。每次点击会向这个模型发一条简短请求，可能产生少量费用。成功时显示耗时，失败时提示原因，15 秒后超时。测试不会写入对话或保存配置，保存也不会自动发出测试请求。使用账号登录、命令或环境变量获取凭据的模型，需填写 API 密钥才能测试。

对话、Wiki、SSH 和 Playground 共用本次配置的 API 模型，各自保留对话记录和工具权限。Playground 的 **AI 助手** 也会列出 Chat 的 `models.yml` 中直接填写密钥的兼容模型。新对话优先使用已有的 Playground 专用配置，否则沿用 Chat 当前模型。手动切换只影响当前 Playground 对话。

保存后，Playground 和已连接的 SSH 助手会在空闲时刷新模型列表，并保留草稿。已有 SSH 对话继续使用原来的模型。

### 输入框季节效果

在 **设置 → 所有设置 → 外观** 选择 **自动**、**静态** 或 **关闭**。按设备本地日期切换，3–5 月是春花，6–8 月是夏萤，9–11 月是秋叶，12–2 月是冬雪。开启系统减弱动态效果后，自动模式保留静态装饰。

### 在桌面聊天中查看和操作网页

从源码启动桌面版时，先运行 `npm run build`，再运行 `npm run start:electron`。在普通对话顶栏点 **Web**，打开网页或切换到已有标签页。点 **问此页** 可以在聊天框里起草问题。使用支持图片的模型时，点相机还能把当前可见区域附到草稿。两种操作都要等你发送。

可以让助手列出标签页、读取当前页、看图表、滚动或填写表单。聊天记录里会显示 `Listing tabs`、`Reading page`、`Viewing page` 等英文动作。遇到需要确认的操作，检查 Web 面板提示的网站和目标，再选择确认或取消。

**Web** 控制范围是 pi-harness 桌面应用内的浏览器。外部 Chrome、Safari 和其他网页客户端的标签页不会自动共享。默认只在当前会话的面板可见时授权。即使启用了后台浏览，截图、输入和需要确认的操作也要求面板可见。

### 在聊天旁审阅、提交和创建 PR

点顶栏的 **Review** 或输入 `/git`，在聊天旁查看未提交的改动。绿色和红色数字分别表示新增和删除的行数。可以搜索文件名或代码、展开文件列表，或切换到整个分支、本轮改动和提交历史。**⋮ → 分支与同步** 里可以切换分支、推送或拉取。再次点 **Review** 可收起面板。

点 **提交** 检查文件列表，用 **＋** 暂存文件、**−** 取消暂存。已有暂存内容时只提交暂存部分。没有暂存内容时，**全部提交** 会暂存并提交当前项目内的改动，包括未跟踪文件。本地提交不会自动推送。

本地提交完成后点 **创建 PR**，或从提交按钮的下拉菜单打开。确认目标分支、标题和说明，可选草稿。未发布的提交需要点 **推送并创建 PR** 才会推送。已有同一分支到同一目标的 PR 时，面板提供已有 PR 的链接。此功能使用服务所在电脑上已登录的 GitHub CLI（`gh`），要求 `origin` 的拉取和推送地址指向同一 GitHub.com 仓库。

### 查看和编辑代码文件

在文件树中打开代码或配置文件，点顶部标签切换文件。代码区默认跟随工作台外观。要单独调整，点右上角 **… → 代码文件配色**，选择浅色、深色或跟随系统。选择 **跟随工作台** 可恢复默认配色。

点 **只读** 可以选取行并引用到聊天。切换到 **编辑** 后，修改会暂存为草稿，点 **保存** 或按 `⌘S`（Windows 和 Linux 用 `Ctrl+S`）写入文件。

### 在聊天中打开 Markdown 文件

在文件树里点击 `.md` 或 `.markdown` 文件即可直接编辑，修改会自动保存。点击标题旁的铅笔可以修改标题，文件名保持不变。顶栏可以展开大纲或当前对话。文档自带目录时，大纲默认收起。点 **专注模式** 可以暂时隐藏大纲和对话，退出后恢复原来的布局，草稿会一直保留。

在 Markdown 窗口和 Wiki 中，点工具栏右侧的 **−** 或 **+** 可以缩小或放大文档，每次调整 10 个百分点，范围为 50% 到 200%。点中间的百分比可恢复到 100%。两处共用本机记住的阅读比例，文档内容和字号设置保持不变。

### 知识库助手使用哪个模型

知识库助手优先使用 Wiki 配置中的模型。如果 Wiki 尚未配置过模型，从聊天页打开知识库时，助手会尝试沿用当前选择的聊天模型。切换聊天模型后，重新打开知识库即可跟随。文档对话历史和工具权限始终独立。

支持沿用 Chat 的 `models.yml` 中直接指定 API 密钥的兼容模型。如果聊天模型仅支持账号登录或命令获取凭据，可在「问 pi-harness」中打开「配置模型」，添加具备 API 密钥的模型。没有可用模型时仍能阅读和编辑文档。

### 在知识库里查找和恢复文档

- 按 `⌘K` 或 `Ctrl+K` 搜索文件名和正文。按回车跳到命中位置，按 `⌘Enter` 或 `Ctrl+Enter` 把片段加入提问草稿。确认后再发送。文档超过 512 KiB 时，可在「问 pi-harness」中选择要发送的行。
- 点击标题旁的铅笔可修改文档标题，文件路径保持不变。保存时遇到外部修改，可先比较版本、复制草稿，再决定保留哪个版本。
- 误删文件或文件夹后，打开 **最近改动**，点 **恢复**。如原路径已被占用，选 **恢复为副本**。每个库最多保留 100 条记录，备份总量上限为 128 MiB。超出保留范围的记录会被清理。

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
| 工作台 | `/copy`、`/open`、`/local`、`/git`、`/settings`、`/hotkeys`、`/setup`（`/providers`）、`/login`、`/logout`、`/live` | 复制回答、代码、命令或链接，预览会话文件，打开 Review、设置、账号或语音入口。`/local` 仅预览当前会话 512 KiB 以内的文本 |
| 仅限终端 | `/record`、`/exit`、`/restart`、`/quit`（`/q`） | 只显示使用限制，不会结束 Web 服务或把命令发给模型 |

普通聊天按需在 RPC 和原生交互进程之间交接会话，始终保留单一写入者。工作台通过 OMP 扩展和结构化界面事件显示计划、问题和工具请求。交接后需重新建立 SSH 关联和桌面授权。Wiki、SSH 与 Playground 助手保持各自的工具范围。

## 工作台

| 入口 | 可以做什么 |
| --- | --- |
| 普通聊天 | 使用 OMP 原生命令、技能、扩展、MCP 和工具，观察流式回答和工具执行 |
| Wiki | 编辑本地文档、使用双链和文档历史，在文档独立会话中调用已授权的 Wiki 工具 |
| SSH | 通过已保存的节点使用终端、SFTP 和受限节点助手，敏感命令由宿主确认 |
| Playground | 运行 Python 脚本及用例，在隔离的助手会话中生成代码修改建议 |
| 项目工具 | 文件树与预览、工作区终端、Review（Git 改动、提交和 GitHub PR）、独立小记和 Harness 界面插件 |

浏览器标签页通过 WebSocket 连接本机服务。普通会话以当前操作系统用户的权限工作。受限助手由服务端分配工作目录、配置目录和工具。旧 Pi 的配置、密钥与聊天文件保存在原位置。OMP 会话索引与新历史位于 Harness 数据目录下的 `omp/`。

## 部署与验证

```sh
docker compose up -d
pi-harness server install
pi-harness server status
```

开发检查先运行 `npm run check:lockfile`、`npm run check:protocol`、`npm run check:testenv`、`npm run check:test-integrity`，再运行 `npm run typecheck`、`npm test`、`npm run build` 和 `npm run test:smoke`。独立二进制验收使用 `npm run test:omp-binary -- /absolute/path/to/omp`。构建后运行 `npm run test:omp-interactive`，用锁定版二进制、临时配置、本地模型夹具和 Chromium 验证计划审批、Precise、Persistent、预设切换、音频恢复、命令补全与断线恢复。

`npm run check:omp-capabilities -- /path/to/rpc-wire.schema.json` 用锁定版本的 Schema 核对 [OMP RPC 校验表](tests/fixtures/omp-capabilities.md)。`npm run test:omp-advanced -- --suite=advanced --browser` 用本地模型夹具驱动发行物和浏览器。使用真实模型需单独授权。`npm run test:omp-stability` 离线验证双模型切换、断线恢复、并发、压缩、图片和长输入。`npm run test:omp-native` 离线验证自动压缩、模型回退、检查点与上下文切换、技能管理、结构化子代理交付、SSH 进度、隔离登录、补全和合成音频。

构建后运行 `npm run test:omp-ui-stress`，用模拟会话在 Chromium 中检查长问卷、子代理、后台任务、长输出、重复调用、Thinking 和 Diagnosing。此命令不调用付费模型。

用 `npm run test:omp-web-live -- --omp-model=provider/id` 显式选择支持图片的 OMP 模型，可在有图形界面的电脑上实测 Web。脚本会启动隔离的 Electron 窗口和本地样例页，验证随机画布数字、截图草稿、填写表单和按图点击，并只确认样例页中的两次操作。每次最多发出 24 个模型请求。默认测试不会调用此脚本。

用 `npm run test:omp-live -- --omp-model=provider/id --scenario=plan-ui,goal-ui --max-requests=32` 在临时项目里实测聊天页。用例会自动打开浏览器，重载并修改模拟计划，在窄屏上批准一次，然后在独立项目里创建任务和目标，核对模型读到的随机文件内容。可以单独指定一个场景。以上两条命令都消耗真实模型额度，可用 `PI_UI_EVIDENCE_DIR` 指定独立目录保存测试截图。

用 `npm run test:omp-live -- --omp-model=provider/id --scenario=subagents-ui --max-requests=32` 实测四个并发子代理。每个子代理读取不同的临时样本，测试会核对聊天行和后台任务，逐一展开子代理的记录，再检查窄屏布局。

用 `npm run test:omp-live -- --omp-model=provider/id --scenario=diagnostics-ui,background-ui --max-requests=20` 实测故障恢复和长命令。前一项在临时项目里触发预期失败，在中文界面检查 `Thinking` 和 `Diagnosing`，再核对修复后的磁盘内容和 Review 差异。后一项等待原生 OMP 将命令转入后台，检查任务跳转和结果送达。长命令会运行一分钟以上。

### 本机比对与桌面原生验收

构建后运行 `node tests/desktop-parity-test.mjs`，在同一 Chromium 中比对 macOS、Windows 两种桌面布局与字体，并逐像素核对聊天正文和侧栏按钮。设置环境变量 `PI_RENDER_OUTPUT` 可保存每组截图和测量数据。`node tests/composer-seasons-browser-test.mjs` 可检查四季、减弱动态效果和草稿保留。

在 macOS 和 Windows 各运行一次 `node tests/windows-rendering-test.mjs`，也可在命令后指定打包好的应用可执行文件。将两端的输出目录放到同一父目录，再运行 `node scripts/compare-desktop-rendering.mjs <父目录>`。现有的 [Verify desktop rendering](.github/workflows/verify-rendering.yml) 会用两端的安装包目录检查实际字体、换行和控件尺寸，Windows 覆盖 100%、125% 和 150%。

运行 `node tests/model-settings-browser-test.mjs` 验证保存、切换和助手配置隔离。运行 `node tests/model-protocol-browser-test.mjs` 用锁定的 OMP 和本机模拟服务验证三个接口的鉴权、流式回复和页面呈现。两项测试均使用临时配置。

## English

pi-harness is a web and desktop workbench for Oh My Pi. It connects the official OMP executable to a React application over RPC v2. OMP runs the agent, tools, models and native session tree. The workbench manages workspace ownership, file editing, terminals, Git, notes, Wiki and SSH access.

Choose **Normal → Plan** in the composer or send `/plan <task>`. Read the plan, select text to comment, edit the draft, request changes and approve execution in chat. Use `/plan-review` to reopen a saved draft while in Plan mode. Starting fresh gives OMP a new execution context and keeps the planning history in the same chat. Tool approvals remain separate. Enter a space after a command such as `/plugins` to see its subcommands.

Use **Normal → Precise** or `/precise <task>` for OMP’s completion checks. When the current model offers Persistent, choose it in the effort menu or send `/effort persistent`. Save a preset with `/modelpreset save <name>`, then use **Model presets** or `/modelpreset` to search and switch. Switching also updates the default for new sessions. Use `/modelpreset clear` to restore the configured role models.

Audio in user messages and tool results can be played, downloaded and reattached. OMP receives audio uploads as file references (20 MiB per file). Reading the file depends on the tools and model in the session.

Run `npm run test:omp-interactive` after building to exercise the locked binary and Chromium against an isolated local model fixture. The suite covers plan review, feedback, approval, context choices, tool consent, reconnects and command completion.

Run `npm run test:omp-ui-stress` for synthetic chat stress tests. To opt into paid calls, run `npm run test:omp-live -- --omp-model=provider/id --scenario=plan-ui,goal-ui --max-requests=32` or `npm run test:omp-web-live -- --omp-model=provider/id`. The latter needs Electron and a vision model, approves two actions on a local sample page and allows up to 24 requests. Set `PI_UI_EVIDENCE_DIR` to an empty directory to keep screenshots.

Use `npm run test:omp-live -- --omp-model=provider/id --scenario=subagents-ui --max-requests=32` to run four concurrent agents on independent samples, verify their job links and individual transcripts, and check the mobile layout.

Run `npm run test:omp-live -- --omp-model=provider/id --scenario=diagnostics-ui,background-ui --max-requests=20` to check recovery and background work. The first case expects a failed check in a temporary project, observes Thinking and Diagnosing, then verifies the fix on disk and in Review. The second waits over a minute for OMP to move a command to the background and checks navigation to its result.

Build from this checkout with Node.js 22.19+ using the commands above and open `http://127.0.0.1:8787`. In **Settings → Model setup**, select an API. Saving once makes the configured models available in Chat, Wiki, SSH and Playground. The workbench supports Anthropic Messages, OpenAI Chat Completions and OpenAI Responses. Choose a custom endpoint or a preset, verify the model ID and request URL, then enter your key. The ordinary chat profile defaults to `~/.omp/agent`. Each assistant keeps its own history and tool permissions. The CLI downloads a verified target-specific binary on first use. Desktop and Docker builds include it for offline startup. Existing Pi transcripts and credentials stay in their original directories.

Search **Models** by provider or model name. Select a configured model to load its settings without displaying the saved key. To share a Base URL and API key across models, click **Add model**, press Enter for another row or paste IDs separated by commas or line breaks. Saving adds each distinct ID once and preserves existing models and their settings. Leave the key blank to reuse the provider’s current key. If another profile has different connection settings, choose a different provider ID. To switch an existing chat, select a saved model and click **Use in this chat**.

Click **Test** next to a saved or unsaved model ID to send one short request. This may incur a small charge. The result shows latency or an error, with a 15-second timeout. Testing leaves the conversation and saved configuration untouched. Saving never triggers a test. For login, environment or command-based credentials, enter a direct API key to test.

Playground also lists compatible API models with literal keys in Chat’s `models.yml`. A new conversation starts with the current Chat model unless a dedicated Playground profile takes precedence. Switching models in Playground affects only that conversation. Playground and connected SSH assistants refresh their lists when idle and keep unsent drafts and existing selections.

In **Settings → All settings → Appearance**, you can let the composer follow the local season, keep the artwork still or turn it off. Automatic mode respects the system preference for reduced motion.

Wiki prefers models in its own profile. If it has none, Wiki can use the model selected in the Chat window that opens it when the model has a direct API key in Chat’s `models.yml`. Reopen Wiki after switching Chat models. For login-only or command-based credentials, add a model with an API key in Model setup. Reading and editing documents never requires a model.

In Wiki, press `Cmd+K` or `Ctrl+K` to search filenames and text. Press Enter to jump to a match, or `Cmd+Enter` / `Ctrl+Enter` to add a snippet to your question draft. For documents over 512 KiB, select a range of lines to send. If a file changes on disk while you edit, compare versions or copy your draft before choosing which version to keep.

To recover a deleted file or folder, open **Recent changes** and select **Restore**. Choose **Restore a copy** if the original path is taken. Each library keeps up to 100 records within a 128 MiB backup budget. Older records are removed as the library reaches these limits.

Run `npm run test:omp-stability` with the local model fixtures to check switching, reconnection, concurrent tasks, compaction, images and long inputs. Run `npm run test:omp-native` for automatic compaction, fallback, checkpoints, context changes, managed skills, structured subagent results, SSH progress, isolated sign-in, completion and synthetic audio.

[Official OMP repository](https://github.com/can1357/oh-my-pi) · [Runtime lock](runtime/omp-runtime.lock.json) · [License](LICENSE)
