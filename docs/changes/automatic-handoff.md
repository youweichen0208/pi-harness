# 普通对话的上下文交接

普通对话默认在上下文使用率达到 50% 后安排交接。「模型 → 运行与缓存设置」可以关闭自动交接，或选择 40%–70% 的整数阈值。设置保存在服务数据目录，显式关闭在重启后继续生效。每次交接调用当前模型生成摘要，可能产生 Token 费用。

`/skill:handoff [关注事项]` 显式请求生成摘要并切换，即使自动开关关闭也可使用。两种入口都等待当前工作结束。交接成功后保持打开的对话，下一条真实输入启动新一轮。Wiki、SSH 工作台与 Playground 使用各自的运行时；已关联 SSH 节点的普通对话等待解除关联。

## 生命周期与存储

- SDK 提供窗口使用率。Runtime 在正常 `agent_settled` 后评估，并等待宿主续接判定、原生队列、压缩、重试、扩展对话和后台命令。用户 Stop 取消当前交接。ACP 委派按工具调用与 runId 匹配；异步结果通知经后续助手消费后解除等待，无法识别的结果继续等待。
- 摘要请求使用当前分支及实际加载的 Handoff Skill，在源 Session 建立独立的 handoff Trace run，保存模型用量和耗时供 HTML／JSON 导出。超时 120 秒；摘要输出上限由 PI_WEB_HANDOFF_MAX_TOKENS 配置，默认 4,096 tokens。提交目标前以实际系统提示、工具定义和摘要检查回答空间，并确认 `read_handoff` 工具可用。宿主负责章节校验、敏感字段处理、文件路径和写入。历史审批只作为引用。新 Session 使用隐藏 custom 消息指示 agent 调用 `read_handoff`；工具读取并返回摘要后删除事务内 `handoff.md`，消费后的指令不再进入模型上下文。Todo 作为可续用清单独立恢复。
- `<dataDir>/handoffs/manifest.json` 以原子替换提交源文件、结束 leaf、目标文件和事务 ID；根文件标识逻辑会话。每个事务目录含原生目标 JSONL、供 agent 读取后删除的 `handoff.md`，以及带 SHA-256 校验、供历史与 ZIP 导出的持久 `archive.md`。若进程在删除后、工具结果落盘前停止，恢复时从归档副本重试读取，摘要不丢失。冷启动清理未提交的事务目录。此机制保障进程重启恢复，断电耐久取决于操作系统及文件系统。
- 交接期间提交的输入先写入持久收件箱。提交前失败回到源段，提交后恢复目标段。队首投递结果不明时暂停后续消息；用户核对后可重试队首，或将其撤回到草稿并继续队列。收件箱清空前拒绝删除会话。源文件的后续写入请求会检查活动指针。清理持久对话时同时清理所属段与交接文件。
- 消息流按段加载较早历史，打开搜索会继续加载。交接分隔行可展开摘要。普通原生导出保留单段语义。`/export conversation` 下载 ZIP，内含顺序索引、每段的完整树 HTML、当前分支 JSONL 和交接记录。`--original` 使用原文确认流程。

## 验收入口

`tests/handoff-session-test.mjs` 捕获真实 SDK 物理请求，验证 successor 通过 `read_handoff` 获取摘要、删除消费文件并保留归档。`tests/handoff-runtime-test.mjs` 经过 WebSocket、发送回执、真实服务进程和回环模型验证手动和自动切换、含工具 run 的阈值边界、排队、跨段读取、ZIP 导出、conversation ID 变化后的完整 Trace、过期导出反馈、重启和失败回退。macOS 与 Windows CI 运行两个脚本。

`node dev/handoff-live-eval.mjs --allow-paid` 用配置的真实模型对照原生压缩与交接，使用合成工程对话，结果写入 `.scratch/handoff-eval/results.json`。记录逐任务的标记保留、请求数、耗时及 SDK 可观测用量。该小样本验证约束保留；生产工程任务完成率与长期成本仍需实际使用数据。

本次用同一 `deepseek-v4.1-flash` 模型比较五个合成工程场景，每个场景每组一次。原生压缩与 Handoff 各保留了 5/5 个指定约束。两组整理耗时中位数分别为 7.59 秒和 4.01 秒；下一次回答的 SDK input 中位数为 878 和 442 tokens。测试直接调用两种整理策略，50% 触发边界另由 WebSocket 测试验证。用量记录包含回答和可观测的摘要调用，未量得完整账单费用。

另用同一模型修复一个有已知缺陷的 Buffer 行数统计函数。两组生成的 ES module 均在禁网 Docker 容器中通过空输入、末尾换行、CRLF 与二进制等七个用例。该场景可单独运行 `node dev/handoff-live-eval.mjs --allow-paid --case line-count`，需要本机已缓存 `node:22-bookworm-slim` 镜像。
