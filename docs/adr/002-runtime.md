# ADR 002 · Worker 生命周期与权限

已接受，适用于 3.x。

## 活跃对话

[会话管理器](../../server/pi/managed-session.ts) 为普通对话和受限助手各启动独立 Node 子进程，使用 `process.execPath`。Electron 子进程带 `ELECTRON_RUN_AS_NODE=1`。Worker 用 `createAgentSessionRuntime()` 创建运行时，首次绑定与重新绑定时都要等待 `session.bindExtensions()`。正常退出前等待 `runtime.dispose()`，让在途凭据写入完成。

[进程池](../../server/pi/pool.ts) 默认容纳四个 Worker，启动和关闭中也计入。空闲五分钟回收。满额时优先回收最久未使用的空闲 Worker。全部忙碌时拒绝新请求，只向请求方列出其自身可见的忙碌对话。只读浏览不分配 Worker。

`agent_settled` 与 `isIdle` 共同确认主对话空闲。未决请求、弹窗、规划审批、子代理及后台作业还会阻止交接或回收。内置 TUI 使用随包的 Pi CLI、单独的 PTY 和交接期间有效的[宿主通道](../../server/pi/tui-wire.ts)。交接期间保留独占锁。SSH 关联、内嵌浏览器和桌面控制授权随原运行实例失效。

## 信任边界

[宿主](../../server/pi/identity.ts) 按连接绑定客户端、对话、运行实例、入口、项目、工具和模型。请求自报的身份不能改变绑定。拒绝重复请求 ID、过期连接、冲突身份和未授权操作。宿主执行敏感操作时还要复查项目、请求和当前授权。断开时撤销尚未完成的调用。

- [受限助手](../../server/pi/assistant-runtime.ts) 使用独立目录与环境。禁用用户资源、MCP、Codemode 和工具搜索。用 `tools` 与 `customTools` 显式授权，启动时同时核对已激活和已注册的工具。主进程用公开 `ModelRuntime` 处理 OAuth 刷新与文件锁。助手用内存 `CredentialStore` 按需取得选定模型的请求凭据。刷新令牌只留在主配置一侧。受限助手的请求监控通过 `registerNativeProvider` 包装流式回调实现，不注册任何扩展，保持 `extensions.length === 0` 启动断言不变。
- [请求监控](../../server/pi/request-collector.ts) 在普通聊天 Worker 中以隐藏、零工具扩展（`harness-monitor`, `hidden: true`）注册，且必须排在 `harness-plan` 与 `FirstRequestGate` 之后，以便观测规划过滤后的逻辑载荷并跳过被首请求闸门中止的调用。它不代理流量、不改写请求，响应头仅采白名单字段。宿主在[遥测存储](../../server/pi/request-telemetry-store.ts)中按 `fork()` 连接身份覆写 `runtimeId`、`sessionId` 与权威 `actor`（含规划态与受限入口），并施加单条 16 KiB 体积上限与速率限制。监控告警只用于事后可观测性与回归守卫，不替代上述运行时安全边界。
- [规划](../../server/pi/extensions/plan.ts) 同时约束激活工具、模型请求及实际调用，只允许 `read`、`grep`、`find`、`ls`、`submit_plan`、`ask`。同名第三方工具不能借用这份授权。
- 模型可调用 `request_plan_mode` 提议进入规划，由用户点一下确认。弹窗的标题和选项由宿主固定（前端按界面语言本地化展示，不改协议），模型只提供一句理由。只有精确选中“Enter Plan mode”才切换，备注、自由文本、取消、中止都不会进入。有后台命令或子代理运行时不弹窗。拒绝或关闭后，当前会话实例内不再接受提议；运行中止不计为拒绝。该工具顺序执行：同一条消息里排在它前面的调用按普通模式执行，排在后面的调用在用户批准后由上述三层约束拦下。它不在规划工具集内，规划期间不可用。Web 与终端走同一流程，终端用原生选择。没有新增协议字段，版本仍为 v94。
- [子代理](../../server/pi/extensions/subagents.ts) 在同一 Worker 内各建独立运行时，最多四路并行。禁用递归 `task`、`ask` 和 SSH、内嵌浏览器、桌面控制。普通对话可加载与当前系统用户同权限的本地扩展。以上工具隔离用于防止模型越权，无法阻止恶意本地代码读写磁盘。子代理触达回合或时间上限时，父会话收到上限原因和子代理最后一段文本。
- 子代理默认只获得 `read`、`grep`、`find`、`ls`。`write`、`edit`、`bash` 须由父会话在 `tools` 中显式授予。回合上限 `maxTurns` 默认 40、最多 100，时间上限 `timeoutMs` 默认 10 分钟、最多 30 分钟。取消会同时中止重试、压缩、子会话中的 `bash` 和进行中的请求。同一批次内某个子代理的收尾失败只标记该子代理失败，不丢弃其余子代理已完成的结果。
- 子代理默认沿用父会话启动该任务时的模型与思考级别。`task` 可按任务或整批指定 `model`（`provider/id`，也接受不产生歧义的裸模型 id；必须是模型运行时已配置且可用的模型）和 `thinking`。优先级为任务参数、批次参数、角色默认、父会话；模型不存在或不可用时，整批在启动任何子代理之前报错，不静默回退。模型只影响该子代理，用量按实际运行的模型记账；所用模型写入返回给父会话的结果，没有新增协议字段，版本仍为 v94。只读探索可以选轻量模型以降低耗时和成本。
- 子代理角色是可选的 Markdown 文件：用户级 `<agentDir>/agents/*.md` 与项目级 `<cwd>/.pi/agents/*.md`，同名时用户级优先于项目级（避免未审查仓库静默覆盖或破坏用户个人配置，如轻量 `scout`），只读顶层文件，最多扫描 50 个，单个文件不超过 32 KiB。frontmatter 必填 `description`（不超过 200 字符），可选 `name`、`model`、`thinking`、`tools`；正文（不超过 16000 字符）追加到该子代理的系统提示，空正文的角色只改模型与工具。`task` 的任务把 `agent` 设为角色名即套用该角色；`agent` 不是角色名时仍只是显示名，行为不变。可用角色在会话启动或重载时列入 `task` 的工具说明，每次使用时重新读盘，改文件无需重启。角色只能收窄工具：实际工具是父会话授予的工具与角色 `tools` 的交集，角色不能授予 `write`、`edit`、`bash`，交集为空时整批报错。被使用的角色无效（缺 `description`、模型不可用等）时，在启动任何子代理之前报错并给出原因，不影响其他角色。“全局轻量探索模型”就是一个用户级角色，例如 `~/.pi/agent/agents/scout.md`：

  ```markdown
  ---
  description: Fast read-only explorer
  model: provider/lightweight-model
  thinking: low
  tools: [read, grep, find, ls]
  ---
  Explore the code and report facts with file paths. Do not speculate.
  ```

- 项目级角色文件来自仓库，按不可信输入处理。项目信任状态（`ExtensionContext.isProjectTrusted()`）为否时一律不加载；pi-harness 目前没有额外的信任弹窗，与加载 `.pi/extensions` 的信任等级一致。`.pi/agents` 的真实路径必须仍在项目目录内，项目级符号链接一律拒绝，文件以 `O_NOFOLLOW` 打开并按已打开的句柄校验类型与大小，列目录之后被替换也不会读到别处。无效原因只含文件名与固定说明，不回显文件内容。正文只进入该子代理的系统提示，不会进入父会话，也不授予任何工具；进入父会话的只有一行不超过 200 字符的描述，最多列出 16 个角色。
- 子代理以 `noExtensions` 运行，用户的权限类扩展不会加载进子会话，只能在父会话看到 `task` 调用及其 `tools` 时拦截，拦不到子会话内部的 `bash`、`write`、`edit`。子代理的系统权限不超过父会话，但这类扩展的逐次确认不会作用于它。并行子代理默认共用同一工作目录，互不改动同一文件只靠提示词约定，宿主不检测冲突。需要隔离时见下面的 worktree 隔离。
- 并行写入可显式要求 worktree 隔离。`task` 可按任务或整批传 `isolation: "worktree"`，让获得 `write`、`edit`、`bash` 之一的子代理各在一个临时 `git worktree` 里运行；只读子代理从不隔离，也不要求在仓库内。worktree 从父会话工作目录所在仓库的当前 HEAD 提交建立（分离 HEAD），位于 `<dataDir>/pi/subagents/<父对话 ID>/worktrees/<子代理 ID>/`；父会话在仓库子目录时，子代理落在相同的子目录（该目录在基准提交中存在才如此，否则落在 worktree 根）。任务提示开头会加一段说明并要求使用相对路径。子代理因此看不到父会话未提交与未跟踪的改动，也没有 `node_modules` 等被忽略的文件和子模块；这种情况下子代理若有改动，结果带 `parentDirty: true`。目录不在 git 仓库、仓库没有提交，或任一 worktree 创建失败时，整批在启动任何子代理之前报错，并回收已建的 worktree。
- 子代理结束（含失败、取消、超时、关闭对话）时收尾：没有改动则删除 worktree，不留分支；有改动则以 `Pi Subagent` 为作者提交快照到分支 `pi-subagent/<子代理 ID 前 8 位>`（子代理自己切出了分支则沿用）并保留 worktree。返回给父会话的结果多一个 `worktree`，含 `branch`、`path`、`files`（最多 30 个）、`fileCount`、`insertions`、`deletions`，父会话用 `git merge <branch>` 合并，分支与父仓库共享。保留的 worktree 不会自动删除，也不随删除对话清理，不需要时由用户执行 `git worktree remove`；它们会出现在 Review 面板已有的只读“工作树”列表中。没有新增协议字段，版本仍为 v94。
- 每个 worktree 创建之前先写登记文件 `worktrees/<子代理 ID>.json`（权限 0600，含 Worker 进程 ID、仓库与基准提交）。同一仓库的 worktree 创建、移除、prune 与分支创建按仓库串行执行，避免并行子代理争抢 `.git` 锁。Worker 崩溃留下的孤儿，在该对话下次作为活动会话启动（`session_start`）时于后台回收：本进程仍在使用的、所属进程仍存活的一律不碰，其余按上一条收尾，并在对应子代理的活动里写明提交到了哪个分支。只读重开历史不会触发回收。进程 ID 被无关进程复用时该孤儿暂不回收，属于安全失败。宿主自己调用的 git 不经 shell，清除继承的 `GIT_DIR` 等位置变量，禁用仓库 hooks、GPG 签名、fsmonitor 和自动 gc，并设有超时。收尾前确认 worktree 的 `.git` 仍是文件且两端 `realpath` 一致，否则原样保留并提示，避免把快照提交进外层仓库或子代理自建的仓库。
- worktree 隔离不是安全沙箱，只用于避免并行写冲突。`bash` 不受限，仍能用绝对路径读写任何位置。隔离子代理的 `write`、`edit` 换成只接受 worktree 内路径（含符号链接逃逸检查）的版本，只挡误用父仓库绝对路径的写入，检查与写入之间存在竞态窗口。`bash` 里启动并比子代理活得更久的进程不被追踪。每个子代理占用一份完整检出的磁盘，Windows 上过长的路径可能失败（已设置 `core.longpaths=true`）。

## 验证

通过 [SDK 契约](../../tests/pi-contract-test.mjs)、[审批与工具策略](../../tests/pi-plan-extension-test.mjs) 和 [作业安全](../../tests/pi-job-safety-test.mjs) 验证生命周期、注入防护与跨进程清理。子代理的 worktree 隔离由 [模块测试](../../tests/unit/agent-worktree.test.ts) 与 [子代理端到端](../../tests/pi-subagent-test.mjs) 验证，后者包含 Worker 崩溃后的回收。
