# ADR 003 · 持久化、并发写入与崩溃恢复

已接受，适用于 3.x。

## 文件与归属

普通对话沿用 Pi 的项目 JSONL 目录、模型配置与登录信息。只读浏览用公开 `parseSessionEntries()`，避免打开时迁移或修复文件。第一次进入项目新建对话，以后按客户端和项目恢复上次选择。旧 `~/.omp`、`<dataDir>/omp` 和 Compose 的 `/data/omp-home` 只检测是否存在。启动工作台、载入 Pi 配置或交接 TUI 前，检查路径及其符号链接目标，拒绝旧目录、失效链接和多重硬链接配置文件。

`dataDir` 默认为 Web 的 `~/.pi-web` 或桌面版的 `~/.pi-web-desktop`。新增数据统一放在 `<dataDir>/pi/` 下。

| 路径 | 含义 |
| --- | --- |
| `workbench.sqlite` | 对话归属、项目选择、审批意图、后台作业和旧目录提示记录 |
| `ownership/` | 按对话持有的进程级独占锁，跨 Web 与内置 TUI 交接保持 |
| `prompt-receipts.json` | 发送接收事实。重连查询原请求 ID，未知结果保留草稿 |
| `assistants/<入口>/<标识摘要>/` | 受限助手各自的 HOME、工作目录、配置和历史 |
| `subagents/<父对话 ID>/<子代理 ID>.jsonl` | 子代理对话详情。父对话只保存轻量索引和有界摘要；删除对话时一并清理 |
| `subagents/<父对话 ID>/worktrees/<子代理 ID>/` 与同级 `<子代理 ID>.json` | 开启 `isolation: "worktree"` 的子代理的临时 git worktree 及其登记（Worker 进程 ID、仓库、基准提交）。无改动自动删除，有改动保留并提交到分支，Worker 崩溃留下的在对话下次上线时回收。删除对话不会清理 |
| `telemetry/<对话 ID>.jsonl` | 请求监控结构化遥测（权限 0600，单对话上限 500 条 / 4 MiB，仅存哈希骨架与指标，不落盘原始 prompt 或凭据）。由宿主分配单调序号并维护跨 Worker 回收的 diff 基线；启动时按 14 天 / 100 MiB 上限清理，删除对话时与子代理 `.jsonl` 一并清理 |
| `jobs/` | 按所属对话校验的后台输出，每个作业文件上限 16 MiB，尾部缓冲 64 KiB |

进程锁无法约束外部官方 CLI。[会话文件监视器](../../server/pi/session-file.ts) 记录文件标识、大小、纳秒修改时间与末尾 4 KiB 的摘要。目录监听与发送前复查配合，Windows 和缺少监听的环境增加轮询。空闲时自动重载并提示。生成期间冲突会阻止继续自动写入，用户可重载或另存分支。

## 审批事务

三个内置扩展以 `appendEntry()` 记录分支状态，恢复只读取当前 `getBranch()`。审批绑定对话、运行实例、计划 ID 和修订号。[意图日志](../../server/pi/plan-journal.ts) 用唯一键拒绝重复审批。

1. 选择 **仅使用计划** 时先写入 `creating` 意图，记录获批内容摘要及执行模型。
2. 通过 `runtime.newSession({ parentSession })` 创建候选对话，取得新锁并记录候选 ID 和路径。此时文件可能尚不存在。
3. 在首个模型请求放行前读取磁盘，核对项目、候选身份、父文件和第一条用户消息摘要。公开 `message_end` 事件可能早于写盘。
4. 同一 SQLite 事务内切换索引并将意图标为 `committed`，然后释放旧锁。崩溃恢复只核查登记过的候选文件。已写入且匹配时完成切换，否则保留原规划。两种情况都提示中断，禁止自动再执行。

审批失败按是否已有不可撤回的写入分两段处理：

- 候选对话尚未创建、执行提示词尚未发出：Worker 调用 `plan.abort`，意图标为 `interrupted` 而不再可提交，审批回滚或修订号加一，Worker 保持运行，审批卡保留，可原样重试。
- 候选对话已创建，或提示词已发出而 `plan.commit` 尚未成功：JSONL 只追加，已写入的用户消息无法撤回，自动重试会让同一计划执行两次。宿主关闭 Worker，按第 4 步的崩溃恢复收尾并标记中断，不自动再执行。保留原规划时，重新进入规划会递增修订号，旧审批不能重放，用户确认后可再次审批。
- 压缩上下文：在暂存审批前先调用 `compact()`，压缩一旦写入不可回滚。此后任何失败只回滚审批，重试在已压缩的上下文上进行。

[后台作业](../../server/pi/job-registry.ts) 在执行前注册 Worker、进程、进程组、启动时间与系统启动标识。Worker 退出或宿主重启时先确认身份，随后清理进程组或 Windows 进程树。身份不可核实时只标记中断，避免误杀复用 PID 的进程。重启不自动重跑。取消与作业超时先向进程组发送 SIGTERM。组长在宽限期内退出后，宿主继续观察该进程组，宽限期满仍有成员时发送 SIGKILL（仅 POSIX；Windows 只在 runner 存活时清理进程树）。

作业超时默认 60 分钟，最长 4 小时，每个对话最多同时运行 8 个。超时的作业走与取消相同的终止流程，仍记为 `interrupted`，不增加状态与协议字段：输出末尾追加 `[Stopped: reached the … time limit]`，当前 Worker 内的 `task_status`、`task_output`、`task_wait` 另带 `note`。`note` 不跨重启保留，输出文件中的标记行保留。

取消的等待由宽限期（3 秒）和输出收尾（最多 3 秒）两段组成。Windows 的优雅终止是尽力而为的 `taskkill /T`（不带 `/F`），可能被系统拒绝。优雅信号未送达时不再等待宽限期，核实进程身份后立即强制终止进程树，身份已变化（PID 被复用）则只标记中断，不终止。runner 在收到命令前遇到 SIGTERM 会直接退出。Windows 路径只由 `windows-latest` 的 CI 验证。

验收见 [中断点测试](../../tests/pi-plan-journal-test.mjs)、[发送回执](../../tests/prompt-receipts-test.mjs)、[会话生命周期](../../tests/pi-lifecycle-test.mjs)、[后台作业](../../tests/pi-job-safety-test.mjs) 和 [请求监控](../../tests/pi-request-monitor-test.mjs)。
