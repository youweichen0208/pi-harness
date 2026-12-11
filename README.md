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
3. 用 **OMP 会话活动** 查看子代理、待办、后台工作、重试和压缩，或发送旁问。用 `/tree` 查看会话树，`/fork` 派生会话。有已保存的对话时，可在空闲后打开 **OMP TUI**，退出后继续同一段 Web 对话。
4. 首次启动 CLI 时会按平台下载并校验官方 OMP。Electron 安装包和 Docker 镜像内置目标平台运行时。Web 服务默认监听回环地址。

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

开发检查使用 `npm run typecheck`、`npm test`、`npm run build` 和 `npm run test:smoke`。独立二进制验收使用 `npm run test:omp-binary -- /absolute/path/to/omp`。服务启动、离线安装、平台要求和配置路径见 [部署指南](docs/deployment.md) 和 [OMP 运行时契约](docs/omp-runtime.md)。

## English

pi-harness is a web and desktop workbench for Oh My Pi. It connects the official OMP executable to a React application over RPC v2. OMP runs the agent, tools, models and native session tree. The workbench manages workspace ownership, file editing, terminals, Git, notes, Wiki and SSH access.

Build from this checkout with Node.js 22.19+ using the commands above and open `http://127.0.0.1:8787`. Open **Settings → Configure an OMP model** to configure the selected profile. The ordinary chat profile defaults to `~/.omp/agent`. Wiki, SSH and Playground have their own profiles. The CLI downloads a verified target-specific binary on first use. Desktop and Docker builds include it for offline startup. Existing Pi transcripts and credentials stay in their original directories.

[Official OMP repository](https://github.com/can1357/oh-my-pi) · [Runtime lock](runtime/omp-runtime.lock.json) · [License](LICENSE)
