# 环境变量

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `PORT` | `8787` | HTTP 端口 |
| `PI_WEB_CWD` | `process.cwd()` | 智能体工作区（读/写/终端都以此为根） |
| `PI_WEB_DATA_DIR` | `~/.pi-web` | 每客户端持久化 UI 状态（client-state.json，最近项目/工作目录）；对话会话放 SDK 默认目录 `<agentDir>/sessions/--<cwd>--/`（与 pi CLI/TUI 共享同一对话列表） |
| `PI_WEB_WORKSPACES_FILE` | `<PI_WEB_DATA_DIR>/project-workspaces.json` | Workspace 列表文件；桌面版默认指向 `~/.pi-web/project-workspaces.json`，与命令行版共用，并一次性并入数据目录里的旧列表 |
| `PI_WEB_INLINE_FILE_MAX` | `12288` (12KB) | inline 附件的内联阈值，超过自动降级为路径引用 |
| `PI_WEB_VISION_TIMEOUT_MS` | `90000` | 视觉桥单次转写（整批图片）超时，防止慢视觉模型拖住 prompt |
| `PI_WEB_STALL_NOTIFY_MS` | `180000` | 模型无进展看门狗：流式运行中 N 毫秒无任何 SDK 事件则发 warning 提示可能失联（不自动 abort——深度思考可合法静默数分钟）；0 = 关闭 |
| `PI_WEB_UPLOAD_RETENTION_DAYS` | `14` | 上传文件保留天数（`<dataDir>/uploads/`，启动时扫一次 + 每 6 小时一次）；0 = 关闭清理 |
| `PI_WEB_SHELL` | 自动探测 | Windows 终端面板（node-pty）的 shell：默认优先 Git Bash（与 SDK bash 工具一致），可用此变量显式指定（如 `powershell.exe` / `cmd.exe`） |
| `PATH`（macOS 自动补全） | 追加 `/opt/homebrew/bin`、`/opt/homebrew/sbin`、`/usr/local/bin`、`/usr/local/sbin` | 桌面版从 Dock / Spotlight / launchd 启动时不经过登录 shell，`~/.zprofile` 的 `brew shellenv` 不执行，PATH 只剩 `/usr/bin:/bin:/usr/sbin:/sbin`，终端里 `npm`/`node`/`git` 全是 command not found。服务启动时**追加**（不前置、不重复、不存在的目录跳过）这几个系统标准目录；用户自己配的目录始终优先。nvm / volta / asdf / fnm 等版本管理器**不猜**，仍需用户在 `~/.zshenv` 里导出。见 `server/shell-path.ts` |
| `PI_MAX_TOKENS` | 未设置 | 默认保留模型声明；显式设置只降低模型输出上限，受已知上下文窗口限制；不覆盖压缩等内部请求的显式额度。设为 `0` 关闭覆盖。 |
| `PI_MAX_TOKENS_FLOOR` | 不再默认启用 | 兼容旧部署的输出下限；仅在显式设置且未设置 `PI_MAX_TOKENS` 时生效。 |
| `PI_WEB_OMP_HOME` | 当前用户主目录 | 普通聊天的 OMP 主目录，其中 `.omp/agent` 保存原生配置 |
| `PI_WEB_OMP_CACHE_DIR` | `<dataDir>/omp/runtime` | 按版本与平台保存已校验的 OMP 二进制 |
| `PI_WEB_HOST` | `127.0.0.1` | 监听地址。**默认只绑 loopback**（本地个人工具，不暴露到网络）；局域网/容器访问需显式 `0.0.0.0`（docker-compose 已内置，并同时设置 `PI_WEB_ALLOW_HOSTS`） |
| `PI_WEB_ALLOW_ORIGINS` | 空 | 逗号分隔的额外 Origin 白名单（如 `http://localhost:5173` dev 代理、反代场景），用于绕过 WS 的 Origin/Host 同权威校验 |
| `PI_WEB_ALLOW_HOSTS` | 空 | 请求 Host 的 hostname 白名单（逗号分隔）。**未设置且绑定 loopback 时默认只放行 `localhost` / `127.0.0.1` / `[::1]`**，防 DNS rebinding；绑定 `0.0.0.0` 或走反代时需自行设置（否则只做 Origin/Host 同权威校验） |
| `PI_WEB_HANDOFF_MAX_TOKENS` | `4096` | 交接摘要输出的 token 硬上限，使用不小于 1024 的整数。实际请求按模型上限及源、目标窗口剩余空间裁剪。 |
| `PI_WEB_TOKEN` | 空 | **可选共享口令鉴权**：设置后所有 HTTP/WS 请求必须携带（`Authorization: Bearer` / `X-PI-Token` 头、`?token=` 参数或 `pi_web_token` cookie 任一匹配；浏览器首次经 `?token=xxx` 进入后存 localStorage 并下发 HttpOnly cookie）；`/api/health` 保持开放供探针。前端 `web/src/auth-token.ts` 统一注入；口令变化（或换端口重启）时服务端会重发 cookie，不会被旧 cookie 挡住；比较用常量时间；`/api/health` 不再返回工作区路径。**桌面版每次启动自动生成随机口令**（`electron/server-auth.mjs`），无需配置；回归：`tests/token-auth-test.mjs`（端口 8975）、`tests/desktop-server-auth-test.mjs` |
| `PI_WEB_PLAYGROUND` | 空 | 设为 `off`（或 `0`/`false`）时**硬关闭 Python 代码运行（Playground）并在设置页锁定为不可修改**，用于 Docker/共享部署；不设置时由 `<PI_WEB_DATA_DIR>/playground.json` 的 `enabled` 决定（首次检测到 Python 默认开启，保留已保存选择）。见 `docs/architecture-playground.md` |
| `PI_SNAPSHOT_TIMINGS` | `summary` | 默认在真实 `ClientSession` 里有界采样快照管线 duration/count，不逐报文扫描字节。设为 `1`/`detail` 时额外统计每条 WS 消息的未压缩 JSON bytes 与分布；`off`/`0`/`false` 关闭。配合 `PI_SNAPSHOT_TIMINGS_OUT` 在 `SIGTERM`/`SIGINT` 时把按 clientId 分离的报告写成 JSON。调试口径见 `docs/architecture-core.md` |
| `PI_SNAPSHOT_TIMINGS_OUT` | 空 | 采样报告的输出路径；未设置时不写文件 |
| `PI_TASK_TIMINGS` | 开启 | 默认通过原生 SDK hooks 记录 Agent Execution Trace（hostRequest/run/request/tool 关联、wall time、gap、宿主快照与 WS span），并以 metadata-only JSONL 持久化到 `<PI_WEB_DATA_DIR>/traces/`；`off`/`0`/`false` 停止新采集。顶栏 Trace 或 `/trace` 查看，`/trace-export` 导出含正文的静态 HTML，`/trace-export json` 只导出非匿名 metadata。不记录提示词、工具参数、响应正文或凭据；见 `docs/architecture-core.md` |
| `PI_TASK_TIMINGS_OUT` | 空 | 额外在优雅停机时输出完整内存 trace 的路径；未设置时不写此报告。无法唯一关联或 provider 缺少 hook 的指标写为 `ambiguous`/`unmeasured`，不写 0 |
| `PI_WEB_CLIENT_IDLE_MINUTES` | `30` | 客户端（浏览器标签页）断开且无运行任务、终端、后台服务后，超过 N 分钟回收其会话（释放运行时与定时器；最近项目等状态已持久化，同一 clientId 回来会重建）；0 = 不回收。`client-state.json` 另外最多保留 200 个客户端条目 |

## Pi Codemode worker 数量

Pi 1.4.0 的 `PI_CODEMODE_MAX_WORKERS` 控制同一服务进程中所有会话共享的 Codemode worker 上限。未设置或不是正整数时使用原生默认值 2；多个服务进程分别计数。超过上限的脚本按到达顺序等待，最长 60 秒，脚本自己的 deadline 更短时以 deadline 为准；等待也计入脚本执行期限，取消等待不会启动脚本。

例如前台启动：`PI_CODEMODE_MAX_WORKERS=4 pi-harness`。使用 systemd、launchd 或 Docker 时配置服务进程的环境并重启服务；终端中设置变量不会修改已经运行的服务。该值由 SDK 读取，WebUI 不提供额外设置项；提高上限会增加并发内存占用。

`PI_WEB_PYTHON`：Playground 的 Python 3.9+ 解释器路径，可指向虚拟环境；不接受 shell 参数。未设置时探测 VIRTUAL_ENV、PATH 和 Windows py -3。Jedi 补全与 Black 格式化也使用该环境。见 `architecture-playground.md`。

`PI_WEB_NODE_RUNTIME`：普通会话由 `engineeringResources` 自动注入宿主 `process.execPath`。CLI／Web 指向启动服务的 Node.js 绝对路径；Desktop 由 `agentRuntimeEnvironment` 指向随包 Electron，并以 `ELECTRON_RUN_AS_NODE=1` 使用内置 Node 运行时。原生 Bash 即使 PATH 没有 `node` 也能运行审批指纹脚本；不需要也不应手动替换为下载的 Node。

`PI_WEB_ENGINEERING_ROUTE`：仅供 `dev/skill-eval/` A/B 评测使用的开关，不是用户功能。`full`（默认）加载随包 Engineering Skills 并向 addendum 注入路由规则；`description` 只加载技能、不注入规则；`off` 完全不加载随包技能（作为无技能参照组；「当前发布版」Baseline 请用上一 tag 的 git worktree 测量）。正式部署不要设置。

`PI_WEB_TOOL_LOOP_GUARD`：重复调用与空结果护栏开关（#220）。默认开启；设为 `0`、`off` 或 `false` 时扩展不注册任何钩子。只影响普通与 Wiki 会话，SSH 节点会话使用自己的 `nodeDiagnosisGuard`。规则见 `architecture-core.md`「上下文预算与 edit 诊断」。
