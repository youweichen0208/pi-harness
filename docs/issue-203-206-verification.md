# #203–206 验证记录

2026-12-02 首轮验证：本地 macOS / Node 26，SDK 保持 1.7.0。首轮模型与 SSH 请求使用本地夹具；后续经用户授权的真实模型验证见本文末节。

## 界面

- `tool-card-redesign-browser-test.mjs`：知识调用默认收起、展开状态行、失败与原调用定位，中英文、浅深色、1440/390px；长工具名称与运行状态间距。
- `thinking-stability-browser-test.mjs`：连续 12 次增量快照保持 DOM、展开选择及计时，跨消息投影、断线重连、滚动更新、停止及减少动态效果。断线保留节点并暂停计时。

## 导出与 Trace

- `export-redaction`、`session-export`、`trace-export` 单测覆盖命名 token、密码、Bearer、连接串、私钥、重复位置、JSON 字符串、HTML 编码、不可识别原生结构拒绝、原文确认变化／过期和临时文件清理。
- `trace-browser-test.mjs` 使用假 CODEHUB_TOKEN 验证 Trace HTML、原生 HTML 解码内容和 JSONL 均无测试秘密，原生 HTML 在浏览器正常渲染；JSONL 可解析。协议测试验证下载归属、并发单次消费和重放拒绝。
- 在线 Host 聚合与 10000 个确定性随机嵌套／重叠区间的离线并集完全一致；每类仅保留最慢 10 条。缺事件与旧截断记录继续降级，分位数为 log2 直方图桶上界估计。
- 21-run 固定摘要测试要求 metadata 小于 1MB，且小于含 2048 spans/run 旧样本负载的十分之一；详细诊断为独立入口。
- `trace-performance-test.mjs`：2000 条消息、2226890 字符，30 次快照，最大 37.55ms，p95 17.36ms；同一进程事件循环 p99 36.83ms（20ms 分辨率）。这是该固定本机负载的结果，非生产 SLA。

## 远程与后台

- `remote-association-test.mjs`：同源、保存节点白名单、客户端／对话／实例隔离、Wiki 拒绝、无凭据下发、关联不建立连接或 Agent、reload 撤销授权。
- `remote-execution-test.mjs`：同一 SSH 连接的独立 exec 通道、节点侧超时与部分输出、cwd、停止回执、输出游标、无授权及写确认拒绝、wait 完成一次消费、断线不重放。
- 原后台集成回归验证原分支通知、切换对话、并发完成、停止和用户新消息竞态。2 小时期限与取消等待使用受控时钟单测。

## 保留跟踪

#206 保持打开：真实模型的上下文峰值 ≤100k、edit 失败率 <5%、远程 p50 改善和生产流式流畅度需要实测。宿主只增加原生压缩遥测与配置说明，不修改默认阈值或原生 edit 精确匹配；edit 诊断不足留待 SDK 能力跟踪。远程期限要求 POSIX Python 3，缺能力拒绝执行；进程组监督不承诺控制主动逃离进程组的程序。

## 真实模型补充验收（2026-12-02）

经用户授权，从本机 Claude Code 配置只读发现 `deepseek-v4.1-flash[1m]`，通过隔离 pi-harness HTTP/WS 实例调用真实 Anthropic 兼容接口。API 模型 ID 为 `deepseek-v4.1-flash`，上下文声明为 1,000,000。没有调用 Claude Code CLI，没有修改日常模型设置或重启日常服务。后续生产 SSH 对照仅使用用户明确指定的生产节点。测试会话只包含生成的测试资料。凭据仅写入权限 0600 的临时配置，退出后删除。

复现入口：`dev/issue-206-live-eval.mjs --allow-paid --scenario <context-default|context-tuned|edit|edit-recovery|streaming> --out <本地目录>`。后台主动让出使用既有 `dev/background-yield-eval.mjs --allow-paid --model deepseek-v4.1-flash`。每个场景有独立请求数及执行时限；不得加入零 token smoke。运行必须获得真实模型调用授权。

本次原始报告、会话、Trace、性能数据和截图保存在被 gitignore 的 `.scratch/issue-206-live-20261202/`，汇总为 `audit.json`。六个场景共 45 次真实模型请求；原生会话用量（包括摘要请求）合计 input 523,382、output 13,270、cacheRead 588,160、cacheWrite 0。未将配置中的零单价当成免费或实际费用。

| 验收项 | 实测结果 | 结论范围 |
| --- | --- | --- |
| 默认上下文峰值 ≤100k | 原生 input + cacheRead + cacheWrite 峰值 143,792；SDK 估算峰值 146,649；0 次压缩 | **默认设置未达标**；成功完成测试场景不代表达到 100k 目标 |
| 模型压缩覆盖 | 隔离模型设置 reserveTokens=960000、keepRecentTokens=4000，即估算触发点约 40k；3 次 threshold 压缩；原生峰值 74,417、估算峰值 81,035 | 同一固定语料达标，不是任意单次大输入的硬上限；日常设置未改 |
| 压缩后下一请求 | 最后一次 tokensBefore=74,421，estimatedTokensAfter=37,870；下一请求估算 43,345；仍正确回忆 ORCHID-206 与 alpha | 明确验证了下降及关键决策保留。前两次的下一请求又追加了大段资料，不把它们说成每次都下降 |
| cache 遥测 | 普通请求保存 native_message 用量，实际出现 cacheRead；cacheWrite 为 provider 返回的 0 | 验证字段及实际读取命中，未验证所有 provider 或 cache 写入路径 |
| 原生 edit | 24 个文件、24 次 edit、0 失败；中文、Tab、CRLF、重复行，最终逐字节校验 | 固定语料观测失败率 0%；不能据此推断任意生产负载失败率 <5% |
| edit 失败恢复 | 扩展在首个 edit 前模拟外部改动；一次 exact_match 失败后模型重读，一次 edit 修正成功 | 人为故障独立统计，不混入正常成功率；没有改变原生匹配规则 |
| 后台主动让出 | 约 57 秒空闲等待，等待期 0 模型请求/0 轮询工具；完成通知 1 次、自动续接 1 次、最终文件正确 | 真实模型遵守该场景的等待契约；不是所有未来任务的保证 |
| 真实流式显示 | 3 轮约 87 秒、47,121 字符；浏览器帧间隔 p99 16.8ms，最大 66.7ms；1 个长任务 78ms | 本机 Chromium 短时观察，包含页面初始化；不等于长期生产 SLA |
| 流式服务端性能 | 事件循环 p99 22.71ms（20ms 分辨率），max 63.24ms；55 次快照 max 14.69ms、p95 8.79ms | 此真实模型负载快照 max <500ms；事件循环为进程级 |
| 固定长历史性能复测 | 2000 条/2,226,890 字符，30 次快照 max 41.46ms、p95 16.67ms；事件循环 p99 36.70ms | 固定负载达标；与并行回归同机运行，不做独占机器基准比较 |
| 真实 SSH 生产延迟 | 用户指定的生产节点；各 10 次，新连接 p50 2216.24ms，复用连接 p50 310.50ms，降低 85.99% | 固定只读命令在此网络的对照通过；新连接包含认证和能力探测，不是历史脚本回放 |

### 新发现的 Trace 覆盖缺口

压缩场景 relay 观测到 8 次真实 HTTP 模型请求，Trace 请求列表只有 5 次聊天请求。其余 3 次原生摘要请求的 usage 存在会话 JSONL 的 `compaction` 条目中，未进入 Trace 请求列表/用量字段。Trace 的 coverage=1 明确只覆盖 `identified_requests_only`，不能解释为全部真实模型请求覆盖率 100%。因此“每次模型请求都记录 input/output/cache”仍未完整验收；不能仅凭当前绿测关闭 #206。

同一 compaction ID 会出现在发生压缩的 run 与下一请求所属 run 中，这是跨轮关联；本报告按 ID 去重为 3 次，不把展开后的 6 条记录计成 6 次压缩。

生产 SSH 的复现入口为 `dev/issue-206-ssh-eval.mjs --allow-node <明确授权的已保存节点ID> --out <本地目录>`。使用原生 NodeWorkbench 的认证/指纹校验及 startRemoteExecution，不启动节点 Agent；只执行 `printf pi-206-benchmark`，交替比较各 10 次新连接（含认证及能力探测）与复用连接（预热后）的耗时。节点配置及该节点的凭据复制到私有临时目录，退出时清理，不修改源配置。用户明确选择生产节点后已执行通过，报告位于 `.scratch/issue-206-live-20261202/ssh-sg-prod/report.json`。20 次采样及 1 次预热均校验成功终态和精确输出，结束后已断开连接并清理临时目录。该对照不等同于与历史自定义 SSH 脚本做回放比较。

导出浏览器回归已重新通过三类默认脱敏导出、JSONL 解析和原生 HTML 打开；原文确认及下载归属由单测与协议回归覆盖；本地 SSH 执行/关联回归重新通过。知识工具、思考增量/重连/滚动/停止、活动行中英文/深浅主题/375px/键盘浏览器回归通过。lockfile、协议 v71、测试环境隔离、typecheck、build 通过；195 个单测文件、1294 项通过、1 项既有跳过。完整 smoke 122/122 通过，无失败、超时或跳过。额外 `builtin-extensions-test.mjs --background` 通过自动/手动后台、超时/停止、重启恢复、多任务通知、会话归属、两种新消息竞态和原生 Bash 兼容；两小时期限及取消 wait 由受控时钟单测覆盖。


## #206 后续修复（2026-12-02）

`summary-trace.ts` 通过每会话 ModelRuntime facade 观察原生压缩流，原 Runtime 的认证、模型存储与 SDK streamFunction 保持不变。自动压缩关联当前 run；空闲的手动 `/compact` 建立独立 Trace 活动。每个摘要尝试单独记录 `purpose: compaction`、`observationSource: summary_stream` 及 `usage.source: native_summary`，缺失字段保持未知；失败/取消不会生成成功摘要，重复结束回调不重复写用量。没有 HTTP 响应头观测时不伪造响应状态或 TTFT。摘要 routing ID 不再创建空的 Trace 会话。

- 修复前真实复现：`dev/issue-206-live-eval.mjs` 新增“Trace 请求数等于实际 relay 请求数”的断言，8 次实际请求只有 5 条 Trace，失败报告位于 `.scratch/issue-206-closure/trace-before/`。
- 修复后同一语料真实复测：8 次请求/8 条 Trace，无歧义或缺失；3 次摘要分别记录了 input/output/cacheRead/cacheWrite，其中 cacheRead 为 35,072、34,944、34,816；实际上下文峰值 74,333。原始证据位于 `.scratch/issue-206-closure/trace-after/`。
- `execution-trace-test.mjs` 走实际 SDK 手动压缩，通过 WS 和持久化恢复同时检查 3 次聊天 + 1 次摘要、精确用量、无伪造 HTTP timing、没有空的路由会话。
- `summary-trace.test.ts` 覆盖一次失败后重试、会话隔离、缺失用量不补零、重复结束、取消和手动压缩不占用待处理聊天回执；完整单测结果以最终 CI 为准。
- 远程监督器并发复查发现 macOS 在超时杀停、等待退出后再次清理同一进程组偶发 `EPERM`，导致 `timed_out` 被覆盖为 `failed`。将清理改为幂等，保留首次信号的权限错误。确定性回归先失败后通过；真实 6 路并发共 60 次超时复测全部通过，本地 SSH 超时/停止协议回归通过。
- `trace-browser-test.mjs`、活动行浏览器回归、lockfile/协议/测试隔离/typecheck/build 均通过。最终单测 196 个文件、1299 项通过、1 项既有跳过；完整 smoke 122/122 通过，无失败、超时或跳过。代码提交 `8475ed9` 的 [CI 46834150430](https://github.com/youweichen0208/pi-harness/actions/runs/46834150430) 全部成功，包含 Linux、macOS/Windows SSH 工作台与桌面回归及跨平台字体对比。

用户最终确认上下文部分只增加遥测和配置说明。上下文覆盖仅在隔离实例验证，日常设置保持不变，不再等待配置变更批准，也不以应用覆盖作为本轮完成条件。100k 仍是验收负载下的目标，不是原生压缩对任意巨大单次输入的硬性限制；宿主不改变全局 SDK 默认值。原生 edit 的近似匹配/增强差异诊断仍未实现，本项目保持精确匹配，并保留已验证的重读恢复策略。

### 本轮范围核对

| 交付 | 证据与结论 |
| --- | --- |
| 普通请求与原生摘要的 input/output/cache 用量 | 实际 8 次请求对应 8 条 Trace；摘要用量与原生会话记录一致。缺失用量、失败、取消与重复结束由单测覆盖 |
| 压缩原因、配置、前后 token 和下一请求关联 | 真实语料 3 次唯一 threshold 压缩；保留 SDK 估算与原生用量的来源区别，跨 run 记录按压缩 ID 去重 |
| 手动压缩、归属及持久化 | SDK 集成覆盖手动压缩与 TraceStore 恢复；手动压缩不占用待发送聊天回执，不创建虚假的路由会话 |
| 原生阈值与配置说明 | `architecture-core.md` 说明完整 provider/model-id、优先级、触发公式和隔离实测示例；配置不会由遥测自动写入 |
| 保持原生行为 | SDK 1.7.0、默认阈值、认证与 streamFunction、edit 精确匹配保持不变；未改日常配置或重启服务 |

本轮遥测与配置说明已完成。#206 的原始目标仍保留跟踪：默认设置在固定语料下峰值 143,792，未满足 100k；原生 edit 增强诊断仍属 SDK 能力缺口。它们不作为本轮待批准动作，也不能因本轮完成就宣称原 issue 全部验收通过。
