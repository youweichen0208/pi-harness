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
| `subagents/<父对话 ID>/<子代理 ID>.jsonl` | 子代理对话详情。父对话只保存轻量索引和有界摘要 |
| `jobs/` | 按所属对话校验的后台输出，每个作业文件上限 16 MiB，尾部缓冲 64 KiB |

进程锁无法约束外部官方 CLI。[会话文件监视器](../../server/pi/session-file.ts) 记录文件标识、大小、纳秒修改时间与末尾 4 KiB 的摘要。目录监听与发送前复查配合，Windows 和缺少监听的环境增加轮询。空闲时自动重载并提示。生成期间冲突会阻止继续自动写入，用户可重载或另存分支。

## 审批事务

三个内置扩展以 `appendEntry()` 记录分支状态，恢复只读取当前 `getBranch()`。审批绑定对话、运行实例、计划 ID 和修订号。[意图日志](../../server/pi/plan-journal.ts) 用唯一键拒绝重复审批。

1. 选择 **仅使用计划** 时先写入 `creating` 意图，记录获批内容摘要及执行模型。
2. 通过 `runtime.newSession({ parentSession })` 创建候选对话，取得新锁并记录候选 ID 和路径。此时文件可能尚不存在。
3. 在首个模型请求放行前读取磁盘，核对项目、候选身份、父文件和第一条用户消息摘要。公开 `message_end` 事件可能早于写盘。
4. 同一 SQLite 事务内切换索引并将意图标为 `committed`，然后释放旧锁。崩溃恢复只核查登记过的候选文件。已写入且匹配时完成切换，否则保留原规划。两种情况都提示中断，禁止自动再执行。

[后台作业](../../server/pi/job-registry.ts) 在执行前注册 Worker、进程、进程组、启动时间与系统启动标识。Worker 退出或宿主重启时先确认身份，随后清理进程组或 Windows 进程树。身份不可核实时只标记中断，避免误杀复用 PID 的进程。重启不自动重跑。

验收见 [中断点测试](../../tests/pi-plan-journal-test.mjs)、[发送回执](../../tests/prompt-receipts-test.mjs)、[会话生命周期](../../tests/pi-lifecycle-test.mjs) 和 [后台作业](../../tests/pi-job-safety-test.mjs)。
