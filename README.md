# pi-harness

[English](#english) · [架构决策](docs/adr/001-product.md) · [许可协议](LICENSE)

pi-harness 是官方 Pi 的 Web 与 Electron 工作台。你可以在同一窗口使用原生 Pi 处理任务、检查文件改动、运行项目终端、连接 SSH 节点，或在独立的 Wiki 对话中整理文档。普通对话与官方 Pi CLI 共用模型配置和对话格式。

从 2.x 升级前请先看[旧数据与回退](#旧数据与回退)和 [3.0.0 变更说明](.github/release-notes/v3.0.0.md)。桌面安装包自带运行环境、Pi SDK 1.10.0 和 Pi TUI，首次启动无需另装 Node.js 或 Pi。

## 从源码运行

需要 Node.js 22.19 或更高版本。Linux 从源码安装 node-pty 时还需要 Python、make 和 C++ 编译器。

```sh
npm run check:lockfile
npm ci
npm run build
npm start
```

打开 `http://127.0.0.1:8787`。开发模式使用 `npm run dev`，桌面版使用 `npm run start:electron`。如果已经安装 npm 包，可在任意项目运行 `pi-harness --cwd /path/to/project --port 8787`。加 `--no-browser` 可只启动服务。

## 第一次对话

1. 打开 **设置 → 模型配置**，选择协议并填写服务商、Base URL、API 密钥和模型 ID。已有 Pi 配置会由工作台直接读取。需要账号授权时可在普通对话输入 `/login`，按提示登录支持的服务商。
2. 在侧栏新建 Workspace，点 **添加项目文件夹** 打开第一个项目。之后点工作区名称，从下拉菜单添加更多项目。输入框支持附件、编辑器草稿、追加消息及停止。模型、思考档位、工具和可用命令取自当前 Pi 对话。
3. 右栏默认收起。点顶栏的 **插件**、**Skills**、**终端** 或 **文件**，右栏就会切换到对应工具。再点一次即可收起。窄屏下可以从 **更多** 打开工具。
   - 在 **插件** 列表中打开界面插件，点左上角的返回箭头回到列表。点底部的 **重新加载插件** 刷新列表。
   - 在 **Skills** 中按名称或说明搜索技能。选中后，技能命令会插入聊天草稿，原有正文保留，确认后再发送。
   - **终端** 使用左侧选中的项目。点标签栏的 **+** 新建终端，双击标签或按 F2 重命名。收起右栏或切换工具时，命令继续运行。点标签上的 **×** 关闭该终端。
4. 刷新或断线后，工作台先按原请求 ID 查询发送回执。结果未知时保留草稿。先核对对话，再决定是否重发。新建空对话时，Pi 可能要等到发送第一条消息才创建历史文件。

### 添加兼容 Anthropic 或 OpenAI 的模型

按服务商支持的接口选择 **Anthropic Messages**、**OpenAI Chat Completions** 或 **OpenAI Responses**。可以使用 **自定义**、**阿里云百炼** 或 **官方 API**。在 **模型列表** 中按服务商或模型名搜索，点已配置的模型即可载入地址、协议和模型 ID。已保存的密钥不会回填到页面。

以百炼的 Qwen 为例，先选协议，再点 **阿里云百炼**。表单会填入北京地域按量付费的 Base URL 和示例模型 ID。核对账号实际开通的模型和[地域地址](https://help.aliyun.com/zh/model-studio/base-url)，然后填写 API 密钥。可粘贴完整请求地址，检查下方的 POST 路径后保存。

同一服务商的多个模型可共用一个 API 密钥和 Base URL。在 **模型 ID** 旁点 **添加模型** 或按 Enter 新增一行，也可以直接粘贴多个 ID，用换行、英文逗号或中文逗号分隔。保存时自动去重，保留已有模型及其参数。移除输入行只会修改本次填写的列表。

同一服务商标识仅绑定一个协议和地址。切换协议、服务商或地址后，密钥输入框会清空。给已有服务商添加模型时，留空即可沿用原密钥。如果同一服务商标识已绑定不同的连接配置，请换一个服务商标识。保存后，已有对话仍使用原来的模型。要切换模型，选中需要的模型，再点 **在当前对话使用**。

要检查连通性，点已保存模型或正在填写的模型 ID 旁的 **测试**。每次点击会向这个模型发一条简短请求，可能产生少量费用。成功时显示耗时，失败时提示原因，15 秒后超时。测试不会写入对话或保存配置，保存也不会自动发出测试请求。测试走与聊天一致的 `ModelRuntime`：已保存模型或协议、地址未改且密钥留空的配置会直接使用已保存的登录（含 OAuth）、环境变量或命令凭据；修改了地址的草稿需填写直接 API 密钥，且不会沿用已保存的自定义请求头或兼容参数。

### 对话、Wiki、SSH 与 Playground 如何使用模型

各入口可以选择同一个 Pi 模型连接。普通对话使用 Pi 的 `models.json` 与登录信息。Wiki、SSH 和 Playground 各有独立的历史、配置目录和可用工具。调用时由宿主提供选定模型需要的凭据。OAuth 刷新令牌留在主配置中。授权失效时请在普通对话重新登录。

未配置模型仍可查看文件、编辑文档和使用项目终端。切换对话时，终端跟随项目。删除对话不会自动终止先前启动的项目终端。

## 原生 Pi 对话

普通对话使用 Pi 的工具和系统提示词。你可以在 Pi 中配置工具、Skills、MCP 和自己的扩展。工作台不再内置规划审批、问卷、任务清单、后台作业或子代理。需要持续运行命令时，可使用项目终端。

升级后，之前折叠的规划与执行记录会分开显示。每份对话沿用 Pi 保存的工具选择，包括只读配置。旧的待审批计划和后台作业不会自动执行。

Web 聊天手动注册了 Pi 的 codemode、tool-search 和 MCP 内置扩展，但未注册 llama.cpp 扩展：SDK 公共入口未导出该扩展工厂，因此 Web 输入框没有 `/llama` 命令或 llama.cpp 模型来源。内置 Pi TUI 运行官方 CLI，自带 `/llama` 与 llama.cpp 支持。

## 常用命令与 Pi TUI

输入 `/` 查看当前对话可用的命令、技能与模板。常用入口如下。

| 操作 | 命令 |
| --- | --- |
| 新建、恢复或浏览对话分支 | `/new`、`/resume`、`/tree`、`/fork` |
| 打开设置、模型配置或登录 | `/settings`、`/setup`、`/login`、`/logout` |
| 查看改动、刷新扩展或导出 | `/git`、`/reload`、`/export` |

主对话空闲时点顶栏 **Pi TUI**。请先处理未关闭的扩展弹窗。内置终端使用随包的官方 CLI，和 Web 交替接管同一份对话。退出后工作台会重新读取记录。SSH 关联、浏览器访问和桌面授权需要在当前运行实例中重新确认。

如果另一个 Pi CLI 修改了对话，空闲时会自动重载。生成期间发现冲突后，先检查外部改动，再选择重载或另存分支。

### 输入框季节效果

在 **设置 → 所有设置 → 外观** 选择 **自动**、**静态** 或 **关闭**。按设备本地日期切换，3–5 月是春花，6–8 月是夏萤，9–11 月是秋叶，12–2 月是冬雪。开启系统减弱动态效果后，自动模式保留静态装饰。

### 在桌面聊天中查看和操作网页

从源码启动桌面版时，先运行 `npm run build`，再运行 `npm run start:electron`。在普通对话顶栏点 **Web**，打开网页或切换到已有标签页。点 **问此页** 可以在聊天框里起草问题。使用支持图片的模型时，点相机还能把当前可见区域附到草稿。两种操作都要等你发送。

可以让助手列出标签页、读取当前页、看图表、滚动或填写表单。聊天记录会显示工具动作。遇到需要确认的操作，检查 Web 面板提示的网站和目标，再选择确认或取消。

**Web** 控制范围是 pi-harness 桌面应用内的浏览器。外部 Chrome、Safari 和其他网页客户端的标签页不会自动共享。默认只在当前对话的面板可见时授权。即使启用了后台浏览，截图、输入和需要确认的操作也要求面板可见。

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

### 在知识库里查找和恢复文档

- 按 `⌘K` 或 `Ctrl+K` 搜索文件名和正文。按回车跳到命中位置，按 `⌘Enter` 或 `Ctrl+Enter` 把片段加入提问草稿。确认后再发送。文档超过 512 KiB 时，可在「问 pi-harness」中选择要发送的行。
- 点击标题旁的铅笔可修改文档标题，文件路径保持不变。保存时遇到外部修改，可先比较版本、复制草稿，再决定保留哪个版本。
- 误删文件或文件夹后，打开 **最近改动**，点 **恢复**。如原路径已被占用，选 **恢复为副本**。每个库最多保留 100 条记录，备份总量上限为 128 MiB。超出保留范围的记录会被清理。

## 工作台

| 入口 | 可以做什么 |
| --- | --- |
| 普通聊天 | 使用 Pi 原生命令、技能、扩展、MCP 和工具，观察流式回答和工具执行 |
| Wiki | 编辑本地文档、使用双链和文档历史，在文档独立会话中调用已授权的 Wiki 工具 |
| SSH | 通过已保存的节点使用终端、SFTP 和受限节点助手，敏感命令由宿主确认 |
| Playground | 运行 Python 脚本及用例，在隔离的助手会话中生成代码修改建议 |
| 项目工具 | 文件树与预览、工作区终端、Review（Git 改动、提交和 GitHub PR）、独立小记和 Harness 界面插件 |

普通对话以当前系统用户的权限运行。只在可信项目中启用第三方扩展。Wiki、SSH 与 Playground 助手在独立进程中运行，工具请求还要经过宿主校验。

## 旧数据与回退

| 位置 | 内容 |
| --- | --- |
| `~/.pi/agent` | 官方 Pi 模型配置、登录信息与默认项目对话目录。可用 `PI_CODING_AGENT_DIR` 指定 |
| `~/.pi-web`、`~/.pi-web-desktop` | Web 与桌面版各自的工作台数据。可用 `PI_WEB_DATA_DIR` 指定 |
| `<数据目录>/pi/` | 3.x 工作台索引、发送回执、受限助手历史与请求监控 |
| `~/.omp`、`<数据目录>/omp/` | 2.x 数据。3.x 仅检查目录是否存在，不导入、重写或删除其中的文件 |

升级前先停止旧服务并备份工作台数据和模型目录。切换版本后刷新已打开的浏览器页面。当前协议为 v96，旧页面无法操作新服务。若页面提示版本不符，先保留未发送的文字，再点刷新。

要查看旧对话，先退出 3.x 并停止后台服务，再使用原 2.13.2 安装包和原来的数据目录。2.x 看不到新建的 Pi 对话。返回 3.x 时再次停止旧服务，使用相同的 Pi 配置和工作台数据路径即可。不要把新配置路径指向旧目录。

## 部署与验证

服务默认监听回环地址。可用 `pi-harness server install` 安装本机后台服务，`pi-harness server status` 查看状态。容器部署可在仓库运行 `docker compose up -d --build`。在 [Compose 文件](docker-compose.yml) 中挂载要操作的项目到 `/workspace`，保留 `/data` 卷。容器内的 Pi 配置与工作台数据分别位于 `/data/pi/agent` 和 `/data/pi-harness`。需要配置主机名和访问令牌时，使用 `PI_WEB_ALLOW_HOSTS`、`PI_WEB_TOKEN`。不要公开未受保护的终端或文件接口。

在自定义目录部署时，先设置 `PI_WEB_DATA_DIR` 与 `PI_CODING_AGENT_DIR`，再用 `pi-harness server install --print` 检查将要生成的服务配置。保留已有的容器数据卷，旧模型目录 `/data/omp-home` 供 2.x 回退使用。

受管环境可设置 `PI_WEB_PRESERVE_PATH=1`，让工作台沿用启动时的 `PATH`，跳过 macOS 的附加工具目录和 Windows 的备用 Shell 安装。`PI_OFFLINE=1` 跳过桌面启动时的自动更新检查和 Windows 备用 Shell 下载。连接在线模型仍然需要网络，主动发起的请求也可能联网。

开发验收使用临时目录和本地模型夹具。浏览器用例需要 Chromium，Linux 上的 Electron 用例需要图形会话或 Xvfb。安装依赖前先校验锁文件。

```sh
npm run check:lockfile
npm run check:protocol
npm run check:testenv
npm run check:test-integrity
npm run typecheck
npm test
npm run build
npm run test:pi-contract
npm run test:smoke
node tests/prompt-receipts-test.mjs
node tests/terminal-workspace-scope-test.mjs
npm run test:pi-browser
git diff --check
```

### 本机比对与桌面原生验收

构建后运行 `node tests/desktop-parity-test.mjs`，在同一 Chromium 中比对 macOS、Windows 两种桌面布局与字体，并逐像素核对聊天正文和侧栏按钮。设置环境变量 `PI_RENDER_OUTPUT` 可保存每组截图和测量数据。`node tests/composer-seasons-browser-test.mjs` 可检查四季、减弱动态效果和草稿保留。

在 macOS 和 Windows 各运行一次 `node tests/windows-rendering-test.mjs`，也可在命令后指定打包好的应用可执行文件。将两端的输出目录放到同一父目录，再运行 `node scripts/compare-desktop-rendering.mjs <父目录>`。现有的 [Verify desktop rendering](.github/workflows/verify-rendering.yml) 会用两端的安装包目录检查实际字体、换行和控件尺寸，Windows 覆盖 100%、125% 和 150%。

用 `node tests/model-settings-browser-test.mjs` 验证保存、切换和助手配置隔离。用 `node tests/model-protocol-browser-test.mjs` 验证三个接口的鉴权、流式回复和页面呈现。Windows 必须单独运行 `node tests/terminal-smoke-test.mjs` 与 `node tests/restart-handoff-test.mjs`。在实际安装包中验证终端读写失败时停止发布。

## English

pi-harness brings official Pi 1.10.0 to the browser and Electron. It combines a project terminal, files, Git review, SSH, Wiki, Playground and an embedded Pi TUI. The desktop packages include Node.js, the Pi SDK and the matching CLI. The npm package uses your installed Node.js.

### Start and choose a model

Build with Node.js 22.19.0 or later using the [source instructions](#从源码运行). Open `http://127.0.0.1:8787` or run `npm run start:electron` after building. An installed CLI accepts `pi-harness --cwd /path/to/project --port 8787`.

Open **Settings → Model setup** and choose Anthropic Messages, OpenAI Chat Completions or OpenAI Responses. Check the model ID, request URL and provider before saving. Use `/login` for providers that support account sign-in. Chat, Wiki, SSH and Playground can use the same model connection. Each restricted assistant has its own history and tool permissions. Only the main Pi profile manages OAuth refresh tokens.

Search **Models** by provider or model name. Select a configured model to load its settings without displaying the saved key. To share a Base URL and API key across models, click **Add model**, press Enter for another row or paste IDs separated by commas or line breaks. Saving adds each distinct ID once and preserves existing models and their settings. Leave the key blank to reuse the provider’s current key. If that provider ID already uses another endpoint or API, choose a different provider ID. To switch an existing chat, select a saved model and click **Use in this chat**.

Click **Test** next to a saved or unsaved model ID to send one short request. This may incur a small charge. The result shows latency or an error, with a 15-second timeout. Testing leaves the conversation and saved configuration untouched. Saving never triggers a test. Tests run through the same `ModelRuntime` as chat: saved models, or unchanged endpoint and protocol with a blank key, use the saved login (including OAuth), environment or command credential. Drafts with an edited endpoint need a literal API key and do not reuse saved custom headers or compatibility settings.

### Native Pi sessions

Pi manages tool selection, skills, MCP and user extensions. The workbench no longer adds its own plans, questionnaires, task lists, background jobs or subagents. Previously folded planning and execution sessions appear separately. Pi restores each session’s saved tools, including read-only selections.

Web chat registers Pi's codemode, tool-search and MCP built-in extensions, but not llama.cpp: the SDK public entry point does not export that extension factory, so Web has no `/llama` command or llama.cpp model source. The built-in Pi TUI runs the official CLI, which includes `/llama` and llama.cpp support.

Project terminals keep running when you switch chats. To continue in **Pi TUI**, wait for the current turn to finish and dismiss open dialogs. The web interface rereads the transcript on return. Reconnect any SSH node and review desktop permissions for the new runtime.

In **Settings → All settings → Appearance**, you can let the composer follow the local season, keep the artwork still or turn it off. Automatic mode respects the system preference for reduced motion.

In Wiki, press `Cmd+K` or `Ctrl+K` to search filenames and text. Press Enter to jump to a match, or `Cmd+Enter` / `Ctrl+Enter` to add a snippet to your question draft. For documents over 512 KiB, select a range of lines to send. If a file changes on disk while you edit, compare versions or copy your draft before choosing which version to keep.

To recover a deleted file or folder, open **Recent changes** and select **Restore**. Choose **Restore a copy** if the original path is taken. Each library keeps up to 100 records within a 128 MiB backup budget. Older records are removed as the library reaches these limits.

### Deploying a service

Set `PI_WEB_DATA_DIR` for workbench state and `PI_CODING_AGENT_DIR` for Pi. Review the generated service with `pi-harness server install --print` before installing it. A Compose deployment uses `/data/pi-harness` and `/data/pi/agent` on the same persistent volume. Keep the previous `/data/omp-home` for rollback.

Set `PI_WEB_PRESERVE_PATH=1` to keep the supplied `PATH` and skip platform-specific shell setup. `PI_OFFLINE=1` suppresses automatic desktop update checks and the Windows shell download. Online providers and explicitly requested network operations still require connectivity.

### Upgrading from 2.x

Read the [3.0.0 breaking changes](.github/release-notes/v3.0.0.md). Stop the running service and back up your profiles before switching. The browser now uses protocol v96. Keep any unsent text and refresh open tabs. Pi reads `~/.pi/agent` by default. Web and desktop use `~/.pi-web` and `~/.pi-web-desktop` respectively. Set `PI_CODING_AGENT_DIR` and `PI_WEB_DATA_DIR` to choose other locations. Workbench records for 3.x live under `<dataDir>/pi/`.

The app checks only whether `~/.omp` or `<dataDir>/omp/` exists. To read your original conversations, stop 3.x and reopen 2.13.2 with its original data directory. Keep the new Pi profile separate. Reopen 3.x with the same Pi and workbench paths to resume your new conversations.

Only load trusted third-party extensions. Ordinary Pi sessions run with your system account's permissions. Keep the default loopback binding unless you have configured appropriate access controls.

[Architecture decisions](docs/adr/001-product.md) · [License](LICENSE)
