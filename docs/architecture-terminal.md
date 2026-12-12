# 终端架构

终端侧栏复用 Workspace 项目分组与目录浏览协议：创建分组后引导加入项目目录；点击分组中的项目走 `set_cwd`，新终端沿当前项目 cwd 创建。**终端属于项目工作区，不属于对话**：同一项目的不同对话共享同一份终端列表（切换对话不重建、不闪烁），切项目时才换成该项目自己的列表（先发目标快照，再发其 `terminal_list` 和回放）。前端以快照里的 `workspaceId`（规范化项目根）为键清空/替换，不从 `cwd` 自行推导。所选分组不含当前 cwd 时，终端创建与运行命令入口暂停，直到选择该分组中的项目。终端与左栏的分组选择通过浏览器本地选择事件同步；该事件只影响界面过滤，不自行切换 cwd。删除对话、删除分组、从分组移除项目都不影响终端进程。

普通终端的 xterm 实例在页面热更新后可能重建，而服务端 PTY 继续运行。实例重新挂载时先请求 `terminal_replay` 回放服务端保留的输出，再发送幂等的 `terminal_create`；回放携带 `reset`，替换当前 xterm 画面，避免与连接恢复时的自动回放重复。这样静止的 shell 提示符也会恢复显示。

> 覆盖 PTY 管理、按键编码、输出合并、SCM git 查询、活力检测、终端接管 bash 等。

## 终端管理

- 终端视图延迟加载有独立错误边界。旧页面引用的构建脚本失效或网络加载失败时，仅显示终端加载失败提示，不卸载主界面或聊天草稿；提供返回对话和手动刷新，禁止自动刷新丢失未发送内容。加载期间显示状态。回归：`node tests/terminal-startup-ui-test.mjs --fresh --missing-chunk`，覆盖脚本 404、草稿保留、刷新恢复及终端输入／重连。
- `server/terminal-registry.ts` 为每个**规范化项目根**（`ProjectRootKey`，`resolve` + `realpathSync.native`，统一处理符号链接与 Windows 盘符大小写）持有一个 `TerminalManager`。键就是 `TerminalManager.safeCwd()` 已强制的 PTY 边界，因此「所有权」与「目录围墙」是同一个事实。**刻意不用 Workspace 分组 id 作 owner**：`ProjectWorkspaceStore` 是纯 UI 目录（一个路径可属于 0 个或多个分组，删分组没有资源语义），无法拥有进程。终端消息按 `workspaceId` + `terminalId` 路由（id 只需在工作区内唯一），不再按 `conversationId`。
- PTY 工作目录限制在该工作区内，每工作区最多 16 个 live PTY；另有服务级上限（`MAX_LIVE_TERMINALS_TOTAL = 48`）——满额时**拒绝新建**并提示用户关闭终端，绝不驱逐别人正在跑的 shell。空闲槽（零 live PTY）按 LRU 保留最近 8 个工作区的已退出终端滚动历史，多出的丢弃。
- 客户端传入的 `workspaceId` 只是提示：服务端必须把它规范化成自己已知的工作区（活动对话、已打开对话的项目、最近项目，或已拥有终端的工作区），否则拒绝，避免伪造/笔误的 id 在用户没打开过的目录里拉起 shell。
- 顶栏首次打开终端、或切到一个还没有终端标签的项目时，默认 shell 用快照里的 `workspaceId` 定位创建目标。**同项目切换历史会话不应重建终端**：工作区键不变，列表与 xterm 实例原地保留（回归：`tests/terminal-workspace-scope-test.mjs` 断言切换前后是同一个 PTY id）。只有切项目才换列表。
- **所有 spawn 路径统一准入**：`terminal_create`（浏览器）与 `run_command`（命令列表）共用 `validateId`（字母/数字/.-_:/≤80 字符）+ `ensureSpawnAllowed`（新 live PTY 需低于每工作区 `MAX_TERMINALS` 与服务级 `MAX_LIVE_TERMINALS_TOTAL`；已在运行的同名终端原地重启不占新名额；**history 里的已退出终端不保留名额**——满员时重跑已退出终端同样拒绝，堵住"唯一 ID 无限生成 PTY"的洞）；失败统一走 `fail()`（notice + 终端内红色报错 + terminal_exit）。

## terminal_key 按键编码

`encodeTerminalKey(key, modifiers)` 是纯函数（导出，字节级断言在 terminal-smoke-test.mjs）：命名键按名称路由，Ctrl/Alt 组合绝不回退成"Ctrl+首字母"——Ctrl+ArrowUp=`ESC[1;5A`（非 Ctrl+A）、Ctrl+Enter=`ESC[13;5u`（非 Ctrl+E）；方向键/F1–F4/Home/End 带修饰符时用 xterm 修饰序列 `ESC[1;<m>X`，其余命名键用 CSI-u `ESC[<code>;<m>u`，普通字符 Ctrl 映射 A–Z→0x01–0x1A、Shift 大写、Alt 前缀 ESC。

## 粘贴与图片

文本粘贴走 xterm 原生路径：`attachCustomKeyEventHandler` 对 `Ctrl/Cmd+V` 返回 `false`，按键交给浏览器，paste 事件落在 xterm 的 helper textarea，再按 bracketed paste 包装后经 `terminal_input` 进 PTY。`Ctrl+C` 有选区时同理走「先把选区塞进 textarea 再让浏览器复制」，不依赖 clipboard API（纯 http 也能用）。

图片粘贴需要额外一条通路：xterm 的原生 paste 只搬纯文本，剪贴板里只有图片时它送出空串，表现为「按了没反应」；而 codex / Claude Code 这类 TUI 的贴图是「收到 `Ctrl+V` 按键后自己读系统剪贴板」，按键在浏览器侧已经被换成原生 paste，TUI 永远等不到。`TermXterm` 因此在 container 的捕获阶段监听 `paste`，用 `classifyTerminalPaste`（`web/src/terminal-paste.ts`，纯函数、有单测）分三类：**text** 交回 xterm 原生粘贴；**image**（存在 `image/*` 且没有 `text/plain`）`preventDefault` 后转发 `\x16` 给前台程序；**none** 忽略。文本优先，剪贴板里同时有文本和图片时按文本处理，避免破坏 `echo $PATH` 之类的普通粘贴。

已知限制：`^V` 让 TUI 读的是**服务端机器**的剪贴板，因此只有浏览器与服务端同机（默认本地 / 桌面版）时才能真正贴到刚复制的那张图；远程访问时 TUI 会自己报 `Failed to paste image:`——可见但不可用，属于有意取舍。不要再用 `navigator.clipboard.read()` 兜底：需要用户手势与权限，http 下不可用，且与上面 `Ctrl+C` 的取舍冲突。zsh 里孤立的 `^V` 是 quoted-insert（等待下一个字符），所以只在图片型剪贴板时转发。回归：`tests/unit/terminal-paste.test.ts` 覆盖分类；`tests/terminal-paste-test.mjs` 用合成 paste 事件断言客户端发出的 `terminal_input` 与 PTY 实际收到的字节（`stty raw` + `od -tx1`），并确认文本粘贴行为不变。

## 输出合并

输出经带 `workspaceId` 的 `terminal_output` 推给浏览器；未挂载终端保留 200KB 输出窗口，切回该项目时回放。服务端只把 `terminal_output` / `terminal_exit` / `terminal_list` 推给**活动工作区**，后台工作区继续在自己的 PTY 缓冲里累积，因此切项目不会串流别的项目的输出，也不会被后台的 spawn/exit 覆盖标签页（notice 不受此限）。socket 断开不杀 PTY。释放时机只有三个：用户关闭标签、服务关闭、空闲槽被 LRU 丢弃（前提是零 live PTY）。**删除对话不再是释放时机**——历史列表 ✕ 只删会话文件与 runtime。

**终端输出微批合并**（`terminals.ts` 的 `queueOut`/`flushPending`，窗口 `OUTPUT_FLUSH_MS=16ms`）：`pty.onData` 每 chunk 先入 `pendingOut` 缓冲再统一 flush 一条 `terminal_output`——构建等场景每秒数百上千个小 chunk 的 WS 帧风暴降 10~50 倍；exit/kill/原地重启先 flush 再发退出事件保证顺序。

## node-pty 兼容补丁与 Windows 验证

`server/patch-node-pty.ts`（必须排在 node-pty 之前 import）：dev 脚本用 `node --watch`，watch 模式会向 node-pty 的 ConPTY worker / console-list agent 的 IPC 通道推 `watch:require`/`watch:import` 消息——node-pty 1.1.0 不识别，导致①每条都 `console.warn('Unexpected ConoutWorkerMessage')` 刷屏；②kill 路径把 watch 消息当 agent 回复，`message.consoleProcessList` 为 undefined 直接 `.forEach` 崩溃。补丁模块在启动时幂等地改写安装副本（仿 spawn-helper chmod 先例）；`terminals.ts` 里另有一层 console.warn 过滤兜底。生产（无 `--watch`）不受影响。

Windows ConPTY 关闭终端时还有一个 node-pty 1.1.0 竞态：console-list helper 可能在伪终端销毁后才调用 `AttachConsole`，抛出未捕获异常并让父进程等待五秒超时。补丁让 helper 在这个特定错误下立即回传空列表；其他错误仍抛出。`tests/terminal-smoke-test.mjs` 在真机 Windows runner 上以终端输出/退出事件为准等待，失败会阻断桌面版发布，不能再用 `continue-on-error` 掩盖读写问题。

Windows 自带的 ConPTY 自然退出时，node-pty 1.1.0 读取最后一批输出后还会留下输入句柄和监听命名管道的 worker。服务在这个排空回调结束时释放两者。补丁作用于内存中的类，桌面程序安装到只读目录时同样生效。

## SCM 源代码管理

`SCMPanel`（视图 `git`）的只读 git 查询走服务端 `server/scm.ts`，用 `spawn("git", …)` 直跑（不经过 shell——无提示符/回显/ANSI/zsh 差异），解析成结构化 JSON。

### 协议

客户端发 `scm_status`（status+branches(含远程,for-each-ref)+numstat）/ `scm_history`（提交图，懒加载——切到「提交树」tab 才查）/ `scm_filediff`（单文件 staged+worktree diff；未跟踪文本返回最多 512KB 的内容，二进制与目录返回类型提示）/ `scm_commit`（hash 白名单校验后 git show），服务端必回一条 `scm_data`（echo reqId + kind，ok/error/notRepo），SCM 面板的正数请求结果按 kind 保留，避免顶栏负数请求或其他查询在 React 批处理时覆盖；前端按 reqId 匹配 pending 槽位——每个请求必有且仅有一个响应，UI 不会卡在 loading；sendScm 在 socket 断开时不占槽位不置 busy。路径校验：filediff 的 path 必须 resolve 后仍在工作区内；未跟踪文件预览还校验真实路径，防止符号链接越界；非 git 仓库返回 ok:true + notRepo:true。15s 超时/maxBuffer 16MB。

### 对话改动面板（35a，协议 v41）

`scm_diff` 接收 `scope: branch | work` 与可选 `base`，返回 `scm_data(kind: diff)` 的统一 patch、实际 base、cwd 和 reqId。分支采用 `base...HEAD`，未提交采用 `git diff HEAD`，同时附加经过路径/符号链接校验的未跟踪文件预览。基准先通过 `rev-parse --verify --end-of-options` 解析成 commit hash，禁用外部 diff/textconv，不执行 shell。无 HEAD 仓库显示 index 与工作区；非仓库返回 notRepo。前端只接收当前请求与 cwd 的结果，关闭面板停止轮询。本轮直接复用成功工具输出，不查询工作区 diff。

### git 目录 watcher

首次 scm_status 时 `git rev-parse --absolute-git-dir` 定位 .git 并 fs.watch（非递归——HEAD/index/packed-refs 都在顶层，覆盖 commit/stage/checkout），事件去抖 600ms 推 `scm_changed` → 前端静默 refresh（外部 CLI/IDE 改仓库实时反映）；setCwd/dispose/notRepo 时 unwatch；watch 失败静默降级为 30s 可见轮询兜底。

### 自动刷新触发器

全部走 silent refresh 不闪 spinner：scm_changed / 终端 tab 里 SCM 生成的 git 写命令 running→exit（标题 `/^git /`）/ 视图激活 / cwd 切换 / 30s 轮询。

### 写操作

切换分支、推送、拉取通过同源鉴权的 `/api/scm-operation` 执行固定 Git 参数，不经 shell；绑定 clientId、cwd、conversationId，共享 Git common-dir 写锁，执行前复核工作区，拒绝 quiesce。禁止终端凭证提示、编辑器与交互 SSH，120 秒与 1 MiB 输出限额，失败不自动重跑。前端保留结果，用户可打开普通终端自行处理；断连结果不明时提示检查状态。工作树通过 `git worktree list --porcelain -z` 与当前 toplevel 查询，路径按 NUL 解析，包含 locked/prunable/bare/detached。

仍走可见终端 tab（TerminalPanel 同款 tab 复用逻辑）并切到终端视图：提交 / 单文件暂存（`git add -- <path>`，行 hover 显示 + 按钮）/ 取消暂存（`git reset HEAD -- <path>`，− 按钮），路径经单引号转义。分支下拉本地/远程分组（optgroup，i18n scmRemoteBranches）。

### 历史教训（已废弃的旧实现）

曾用隐藏 PTY + shell 变量拼接 sentinel 切分文本，踩过 xterm writer 覆盖解析器、zsh 提示符无尾换行粘行吞掉 `## main` 状态头、全局队列被流式期间的慢查询阻塞等三个坑。

## macOS launchd / TCC 问题

macOS 下若服务由 launchd 拉起（`process.ppid === 1`，LaunchAgent/孤儿进程），TCC 会把相机/麦克风权限归因到 node 本身（无 App Bundle、无 Info.plist）而静默拒绝——ffmpeg 取流会卡死在取帧。`terminals.ts` 检测该场景，在客户端首次创建终端时输出提示（改 url/文件源，或在自己已授权的终端里前台运行）。

## Windows shell 解析

`terminals.ts` 的 `resolveShell()` 每次创建终端时解析，优先 bash——`PI_WEB_SHELL` 显式 → `$SHELL` → Git Bash（ProgramFiles）→ busybox 兜底（`~/.pi-web/bin/bash.exe`，`ensure-bash.ts` 无 Git Bash 时自动下载 busybox-w32）→ `$COMSPEC` → powershell。与 SDK bash 工具（Git Bash / PATH 上的 bash）保持一致，避免 PowerShell/bash 混用挂死。

底栏通过 `get_git_branch` / `git_branch` 显示当前工作区分支，替代费用显示。查询仅执行 `symbolic-ref`（分离 HEAD 时回退短提交号），不扫描文件状态；复用 Git 目录 watcher，在切换工作区、Git 变化或窗口重新聚焦时刷新。结果携带 cwd 防止串项目，非仓库显示 `—`。回归：`tests/footer-branch-test.mjs`。

### SSH 后台命令与输出管道

一次性 bash 在所有平台注入显式超时和后台执行指导。POSIX/SSH 启动服务时使用 `cd /path || exit; nohup command </dev/null > /tmp/service.log 2>&1 &`，再执行有超时的健康检查。不要将 `cd … && nohup …` 整个 AND 列表放到后台：外层 shell 可能持续持有 SSH 输出管道，导致服务已启动、探测已完成，但 SSH 和工具一直不结束。`nohup` 本身不能解决继承的管道；使用命令组时需重定向整个后台组。该约束是模型执行指导，不会自动改写用户命令。

普通会话的「后台命令」扩展使用原生 Bash 执行器。前台等待 30 秒后返回任务 ID，显式 timeout 从进程启动时计算。bash_task 支持查询输出与停止。

### 大仓库状态刷新（#132）

同一规范化 cwd 的进行中 `scmStatus` 在服务进程内共用，覆盖多个面板、对话和客户端；成功或失败后清除，不缓存已完成结果。并行子查询全部退出后才释放请求，避免其中一个失败时其他扫描仍在运行却启动下一组。只读 Git 查询设置 `GIT_OPTIONAL_LOCKS=0`，避免刷新 index 触发 watcher 再次查询。15 秒超时或 16 MiB 输出限额通过进程树清理结束：POSIX 使用独立进程组，Windows 使用 `taskkill /F /T`；待管道关闭后返回错误。保留未跟踪文件和重命名检测。

回归：`tests/unit/scm-status.test.ts`、`tests/scm-features-test.mjs`。

SCM 工作树与操作回归：`tests/unit/scm-operations.test.ts` 使用本地仓库及 bare 远端验证切换、推拉、脏文件拒绝、固定参数与工作树解析；`tests/scm-operations-browser-test.mjs` 覆盖中英文、顶栏状态响应交错、原地结果、终端恢复不重跑及工作区／会话拒绝。Windows 工作区外路径继续由 `tests/external-file-preview-browser-test.mjs` 验证，不把另一个工作树路径拼到当前工作区名称后。

SCM 更改列表（2026-11-12）：界面不再展示工作树清单；仓库工作树本身与服务端协议保留。更改列表顶部提供文件名／相对路径搜索，不区分大小写，显示匹配数／总数，支持清空和 Escape；无匹配有独立提示。过滤保留当前 diff，切换工作区清空搜索。搜索不改变提交与暂存的操作范围。

终端尺寸恢复：TermXterm 必须在注册输出桥和接收回放之前用 TerminalInfo.cols/rows 初始化。隐藏面板无法通过 FitAddon 测量，不能用默认 80×24 解析原尺寸下的 TUI 光标序列；显示时才按实际容器调整尺寸。
