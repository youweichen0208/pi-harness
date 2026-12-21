# Native Pi 与 pi-harness · v95

当前构建只运行 N（官方 Pi CLI）和 C（原生工作台）。默认使用离线夹具。运行 `npm run eval:harness -- --plan` 查看矩阵，运行 `node --test tests/harness-bench-parity-test.mjs` 在本地对比官方 CLI、带观测的工作台和产品构建。先用 `npm run build` 构建当前版本。此检查不需要 Docker，也不测试容器隔离。

容器评测的 `--prepare` 使用独立目录 `.scratch/native-pi/v95/` 和镜像标签 `pi-bench:native-v95`、`pi-bench:product-v95`。旧版实验请在冻结的 v94 源码和构建中运行或续跑，避免混用协议和镜像。当前版本仍可读取历史报告。

## 以下为 v94 的 Wave 1 实验说明

在同一台主机、相同离线镜像和项目基线上运行两种客户端。N 使用项目锁定的 Pi 1.10.0 官方 CLI 和 RPC。C 及 H 组走当前检出目录构建的 Server、独立会话 Worker 和真实 WebSocket v94。每个阶段使用同一款模型及 high 思考档位。换执行模型和子代理也沿用本次分配。

默认运行离线夹具。只有显式使用 `--live` 或恢复一份已封存的真实实验才会访问模型网关。`--prepare` 单独联网取得公开源码、依赖和容器基础镜像。主机不需要安装全局 Pi。

每版的本地全量评测、跨版本对照、C3 四组诊断和候选版验收见[发版前评测](RELEASE.md)。C3-D 与 VERIFY 有独立的样本、配额和结论，不计入 Wave 1。

## 首次运行

在仓库根目录执行。需要 Node.js ≥ 22.19、npm、Git、curl、tar 和本机 Docker Linux 容器。macOS 用 Docker Desktop，容器内使用 Linux。两路 Agent 加一台独立评分器按配额合计需要 6 个 CPU 和 6 GiB 容器内存。为 Docker 和宿主进程另留余量。

```sh
npm run check:lockfile
# 仅在尚未安装项目依赖时执行
npm ci

bench=evals/harness-bench/run.mjs
node "$bench" --plan --suite all
node "$bench" --prepare
r=.scratch/extension-benchmark/wave1-local
mkdir -p "$r"
node "$bench" --dry-run --tasks K1,K2,K3 --matrix N,H111 --repeats 2 --out "$r/smoke"
node "$bench" --rescore "$r/smoke" --out "$r/smoke-replay"
```

`--plan` 只列出设计与上限。`--prepare` 检查锁文件、执行 `npm run build`、核对 [上游归档摘要](tasks/upstream.json)、构建产品镜像、评测镜像、离线依赖镜像和 R 分析镜像。`.scratch/extension-benchmark/images.json` 保存 Git HEAD、包含未提交变更的源码与产物 SHA-256、平台、依赖和镜像摘要。构建和复跑使用冻结的镜像 ID。避免在测量期间重建镜像或改动受测源码。

每个 `--out` 需要新的空目录。每次尝试的清单还记录题库、Runner、评分器、题面、模型与配额。恢复时会核验版本和账本指纹。指纹用于检查输入是否变化，不能代替人工签署。

## 对照设计

| 组别 | 客户端 | Plan | Subagent | Background | Ask 和 Todo |
|---|---|---|---|---|---|
| N | 官方 Pi RPC | 关 | 关 | 关 | 关 |
| C | Harness | 关 | 关 | 关 | 关 |
| H000 至 H111 | Harness | 第一位 | 第二位 | 第三位 | 开 |

三位数字的 1 表示开启。仅隔离评测构建注入组件开关与不裁剪的监控镜像，产品继续使用默认配置。`--parity` 在四种依赖环境下核对三款模型、十组及产品的首请求。H111 与产品的工具声明、系统提示一致，N 与 C 的工具声明一致，并保存系统提示逐行差异。

| 实验 | 运行 | 阶段 | 首轮请求上限 | 用途 |
|---|---:|---:|---:|---|
| P0 | 6 | 24 | 7,200 | C3 同会话连续浸泡及计量 |
| P1 | 108 | 162 | 56,160 | A1、A4、B1、B3、C2、C3，N/H111 各三次 |
| P3-W1 | 972 | 1,296 | 466,560 | 九项目十组各三次，N、C、H111 另两次 |
| P3-R | 54 | 54 | 16,200 | 从上一阶段的参考实现与新会话开始 S2 至 S4 |
| K | 162 | 162 | 33,480 | K1 至 K6，N、H000、H111 |
| P4 | 204 | 231 | 74,280 | 规划策略、子代理隔离、后台命令、64K、强制规划 |
| 合计 | 1,506 | 1,929 | 653,880 | 未计额外探测、重跑和校准 |

映射 60 次和污染探针 9 次另计。P1 的并发校准单独发送 312 次短请求。已发的失败尝试也占用上限。实际结算依网关计费规则和用量回执。

```sh
node "$bench" --help
node "$bench" --plan --suite P3-W1 --seed 20261219 --out "$r/design"
node "$bench" --dry-run --tasks K1 --matrix full --out "$r/matrix"
node "$bench" --dry-run --tasks K1 --matrix H111 --plan-trigger slash --out "$r/plan"
node "$bench" --dry-run --tasks C3 --matrix N --global-request-budget 2 --out "$r/cutoff"
```

最后一条演示额度刚好在第一阶段用尽，预期返回 2 并保留第一阶段成绩。自定义实验可指定 `--tasks`、`--matrix`、`--models`、`--repeats`、`--max-requests`、`--timeout-sec`、`--context-window`、`--reserve-tokens` 和 `--keep-recent-tokens`。`--suite` 正式设计禁止覆盖试验分配。P4 的 H111-F 只在本次运行的第一条消息前加 `/plan`。K3 的 compact 演练使用足够长的夹具历史，让 SDK 真正执行压缩。真实模型历史太短时保留产品返回的错误。

## P0 与正式运行准备

以下使用相同的 `r`。按默认目录名存放时，除综合分析外无需索引。所有启动的服务和子进程都使用隔离的临时配置。离线检查可先行完成。

```sh
node "$bench" --calibrate --out "$r/calibrated"
node "$bench" --parity --out "$r/parity"
node "$bench" --gates --out "$r/gates"
node "$bench" --dry-run --suite P0 --evidence "$r" --out "$r/dry-soak"
node "$bench" --rescore "$r/dry-soak" --out "$r/dry-soak-replay"
```

校准涵盖 18 份阶段规格，每份均验证基线、参考实现、另一种合法实现与三个定向缺陷。C3-v2 的 S2、B1、B3、B4 各有第四个定向缺陷，分别检查提前领取、省略敏感参数、错误复用带 Cookie 的响应和关闭失败，共 112 次验证。`--gates` 逐条执行仓库的九项门禁、评测专项测试、Docker 联调与 `git diff --check`，保存退出状态和日志摘要。门禁前后输入变化时结果失效。缩小范围的 `--calibrate --tasks C2,C3` 仅供排查。

经授权的真实实验从宿主机 `ANTHROPIC_BASE_URL` 读取 HTTPS 网关地址。凭据可通过 `--auth-stdin` 隐藏输入一行，或由仅对本次进程可见的 `ANTHROPIC_AUTH_TOKEN` 提供。不要把令牌放入命令参数、仓库文件、分析索引、审批文件或日志。正式运行前轮换已经在聊天中出现过的旧令牌。默认使用 Bearer，网关需要时支持 `--auth-style x-api-key`。

```sh
node "$bench" --live --mapping-probe --auth-stdin --out "$r/mapping"
node "$bench" --live --recall-probe --auth-stdin --evidence "$r" --out "$r/recall"
node "$bench" --live --suite P0 --auth-stdin --evidence "$r" --out "$r/soak"
node "$bench" --p0 --evidence "$r" --out "$r/review"
```

三个请求模型 ID 分别为 `qwen4-max`、`volcengine/deepseek-v4.1-flash`、`moonshot/kimi-k3.1-pro`。每款模型先做 20 次映射探测，只记录实际返回名。污染探针对 A1、A4、A5 禁用工具，命中题面没有给出的标识符仅作敏感性标记。截断回答可指定 `--tasks A5 --model moonshot/kimi-k3.1-pro --recall-max-tokens 49152` 在新目录重新探测。默认输出上限 24,576。按索引中的目录顺序使用第一份符合当前题面且完整的回答，保留全部排除记录。

网关使用无厂商前缀的模型名时，在映射、污染、真实运行和恢复命令中都加 `--gateway-models plain`。中继在核验允许列表后才转换名称，发出的三个模型名为 `qwen4-max`、`deepseek-v4.1-flash`、`kimi-k3.1-pro`。调度、评分种子和 Pi 会话仍使用原编号。回执分别记录原编号、上游请求名和实际返回名。更换地址或命名方式会改变网关指纹，需要独立归档、重新做 60 次探测并确认映射。旧实验保留原网关和原始回执。

首次 `--p0` 自动生成 `p0.md`、`p0.json` 和不含凭据的 `approval.template.json`。未完成人工确认时返回 2。把模板复制到 `$r/approval.json`，仅填写已核实的内容，再在新输出目录复验。模型表须与网关指纹、60 份回执一致。正式实验还需下列资料。

- 另一位评审者按 [B 类复核表](review.md) 检查 B1、B3、B4 的 26 条隐藏测试。题库变化后重新校准和复核。
- 确认旧令牌已轮换。审批文件只存布尔状态。
- 冻结每百万 Token 的美元价格，分别填入非缓存输入、输出、缓存读取和缓存写入。`standard` 表示 input 已排除缓存，`inclusive-input` 表示原始 input 包含缓存。未定价时费用留空。缓存归一化费用把缓存读取按非缓存输入计价。

## 本机全量评测

经授权在已确认的网关上执行本机探索性全量，支持在未取得价格表时保留 Token 用量。这个入口独立于下方正式实验。先完成构建、工具一致性、模型映射、污染探针、B 组复核和仓库门禁。在新目录下准备本机配额的校准结果。确认 `evidence.json` 指向这些证据，并在 `approval.json` 中记录实际确认的模型映射与当前题库的独立审阅结论。

```sh
node "$bench" --calibrate-local --out "$r/calibrated"
node "$bench" --local-full --live --auth-stdin --evidence "$r" --out "$r/runs" --report-dir "$report"
node "$bench" --progress "$r/runs"
# 仅在中断后执行，使用同一网关与归档根目录
node "$bench" --resume "$r/runs" --auth-stdin
```

- 一次启动 P0、P1、P3-W1、P3-R、K、P4。P0 重新跑完整浸泡并复核，任何技术门禁未通过都不得进入 P1。原始 P0、C3-D 和条件验收不并入本次样本。
- 固定种子 20261219，采用 6 个受测容器和 1 个独立评分器，各为 2 CPU、1 GiB。独立区组可重叠，十组区组内部仍按 Williams 顺序分批。P3 每轮在全部补齐后检查预定停止条件，保留五轮 N、C、H111。技术重试、整组作废和运行安全阈值不变。
- P1 结束后测量 312 次短请求，取合格的最大并发档位。没有档位满足要求时仅在本机探索模式保留并发 8 并注明时延风险。用 1,000 次模拟和六项目预试冻结预算检查点。保留全部题目和专题重复，过难或过易的题目单列剔除后的敏感性结果。
- 每个套件独立复评最终补丁和已到达的预算检查点。归档中保留原始成绩及复评分歧。打开报告目录的 `index.html` 查看进度和已核验结果，`深度分析.html`、`深度分析.md`、`summary/dashboard.html` 与 `配对明细.csv` 随套件完成更新。案例链接指向原始本机归档。
- 此模式下 H1–H4 仅作探索性估计，保留五项 Holm 的位置，美元和 H5 不估计。未轮换的网关和本机冻结文件不能满足正式实验的审批要求。

## P1、冻结和后续运行

```sh
node "$bench" --p0 --evidence "$r" --out "$r/approved"
node "$bench" --live --suite P1 --evidence "$r" --auth-stdin --out "$r/pilot"
node "$bench" --live --capacity --evidence "$r" --auth-stdin --out "$r/capacity"
node "$bench" --freeze --evidence "$r" --pilot "$r/pilot" --out "$r/freeze"
```

`--capacity` 先在本机验证容器重叠运行并预留一个评分器。再轮换模型次序，穿插串行基准与 8、12、16 路请求。三款模型的首 Token 延迟 P95 相对串行均不超过 120% 时，取最大的合格并发。`--freeze` 只接受 108 次有效、已对账的真实预试。某题的六个组合均分全部低于 5% 或全部高于 95% 时先修题和重校准。

按难度冻结 Token 用量 P75。K1 以 L4、K2 至 K6 以 L5 作为估算代理。Token 只触发预算曲线采样。按实测 Agent 时间中位数及 P90 估算工期。P90 超过 21 天时优先缩减 P4、K、P3-R 的重复，保留完整确证性设计。H1 根据预试估计方差，H2 至 H4 使用预试残差与保守情景。运行 1,000 次功效模拟，报告最小可检出效应和追加第二波的估计，追加试验另行决定。

```sh
slots=$(node -p 'require(process.argv[1]).concurrency' "$PWD/$r/freeze/freeze.json")
upstream=$(node -p 'require(process.argv[1]).upstreamConcurrency' "$PWD/$r/freeze/freeze.json")
node "$bench" --live --suite P3-W1 --evidence "$r" --auth-stdin --concurrency "$slots" --upstream-concurrency "$upstream" --out "$r/primary"
```

后续对 `P3-R`、`K`、`P4` 分别执行同一命令，替换套件和输出路径。P3 先执行三个平衡轮次，再补 N、C、H111 第四、五次。只有三个组件的 99% 区间同时完全落入正负 3 个百分点内，才省去后续非 H111 的 H 组，之前的完整平衡轮次仍用于估计。

## 隔离、预算与恢复

- 宿主机保留 Runner、模拟器、SQLite 账本、快照和归档。每个 Agent 容器只有本次可写项目、独立 HOME、临时租约和本地转发器。默认禁网、只读根文件系统、2 CPU、2 GiB 内存、256 个进程。macOS 经 `docker exec -i` 的双向流接入宿主 Unix socket。容器不挂载 Docker 控制端、评分器、参考实现和另一组产物。
- N 使用 RPC，Harness 经宿主私有 Unix socket 驱动 WebSocket 和 HTTP。两者以 `agent_settled` 收尾，提问和续写每阶段共四次。第五次 Ask 立即取消并中止。规划审批不占互动次数。Agent 时间扣除审批和有效排队的并集，上游正在工作时不扣排队。
- Agent 时钟在客户端就绪、开始本阶段提示时启动，阶段结束即停止。CLI 冷启动、独立评分排队、复评及归档耗时不计入限额。即使超时，也保留当前补丁并给出独立的代码分数。
- 每批最多四个 Agent。全十组使用固定种子的 Williams 设计。调度器逐个记录实际启动顺序、时间和重跑。只有环境、网关和模型漂移可重跑，每次运行至多两次。耗尽重跑或超过三个组需重跑时作废整个区组，沿用 Williams 行、更换种子。网关错误超过 5%、模型漂移超过 1% 或任一项目 OOM 超过 2% 时暂停排查。
- 转发前持久化唯一请求 ID，收到响应再补回执。原始 ID 单列。Harness 联合核对追加监控、重试、缓存预热、分支摘要及拆分压缩。N 核对 RPC、会话记录与 relay。缺少回执的已发请求不自动退款。作废尝试计入总账，H5 只使用最终有效尝试。
- 请求与 Agent 时间按阶段止损。达到时间和 Token 的 25%、50%、75%、100% 后，在首个 `turn_end` 或 `agent_settled` 冻结主工作区。包含未跟踪的非忽略文件和二进制差异，不含未合入的子代理工作树。未达到的检查点留空。停止时仍保留并评分最终代码。

```sh
node "$bench" --resume "$r/smoke"
node "$bench" --progress "$r/pilot"
node "$bench" --resume "$r/pilot" --auth-stdin
node "$bench" --reanalyze "$r/soak" --out "$r/reanalysis"
node "$bench" --rescore "$r/soak" --out "$r/replay"
node "$bench" --rescore "$r/soak" --allow-updated-verifier --evidence "$r" --out "$r/sensitivity"
```

`--resume` 读取原有模式，真实恢复仍需同一网关的有效凭据。不能覆盖设计、额度或构建。中断和旧尝试保留，完成的单元不会再次发请求。全局额度耗尽并留有未执行阶段时返回 2。收到终止信号时返回 130。单个模型正常失败属于实验观察，不触发环境重试。相同评分器复评出现变化时返回 2 并保留差异。更新评分器须显式指定，`--evidence` 用于加载新的性能阈值。

## 评分、分析和证据

C 类单独计时固定公开 API 工作负载。先预热一次，再测三个独立样本，每个样本在新目录内执行四批 C1/C2 或两批 C3 操作。取样本中位数。参考实现独立测三次，及格线为三次中位数的三倍。仓库测试耗时不进入性能判定。性能和回归都影响严格交付，功能分仅按公开需求组等权计算。C3 四阶段等权平均并累计阶段成本。旧成绩保留原始逐项判定，报告从同一组检查重算公开需求的功能分。

发版时另报每阶段的 `qualityPass`，即功能＋回归。计时单独列出。P3 在同一批配对数据上报告预登记的敏感性分析，H1–H4 给出按项目计算的差值和精确符号翻转检验，H5 把分子换为阶段质量。正式假设、Holm 校正、筛题、功效分析和提前停止仍按 r3 的功能分执行。

在 `$r/evidence.json` 登记要汇总的实验，路径相对 `r`。可以按实际目录重命名任一项。`rescores` 可省略。每份重评必须与实验、阶段、最终补丁和预算快照校验值匹配。预算曲线使用第一份相同评分器的重评，更新后评分只列作敏感性分析。

```json
{
  "mapping": "mapping",
  "recall": ["recall"],
  "calibrated": "calibrated",
  "parity": "parity",
  "soak": "soak",
  "gates": "gates",
  "approval": "approval.json",
  "capacity": "capacity",
  "freeze": "freeze",
  "experiments": ["soak", "pilot", "primary"],
  "rescores": ["replay"]
}
```

```sh
node "$bench" --analyze --evidence "$r" --out "$r/summary"
```

仅列入已存在的目录。综合分析只接受一份冻结的 P3-W1 用于 H1 至 H5。H1 比较 N 与 H111 五次重复，H2 至 H4 比较平衡 H 组。线性混合模型采用项目及项目与模型的随机截距，Kenward–Roger 自由度修正失败时改用 Satterthwaite。另报项目级置换和重跑与顺序敏感性。H5 在项目内交换组别，枚举 512 种排列，非有限排列保守计入分子。报告 10,000 次项目聚类 BCa 区间和无法估计的比例。五项检验统一做 Holm 校正。

| 文件 | 用途 |
|---|---|
| `dashboard.html` | 直接在本机打开。可按阶段、波次、模型、项目、组别、预算检查点和污染标记筛选 |
| `report.md`、`components.md`、`decisions.md` | 中文主报告、组件贡献与行为、按七种任务场景和三类项目整理的决策表。证据不足时保留待定 |
| `cases.md`、`cases.json` | 案例及原始证据链接。移动报告时保留与原归档的相对路径 |
| `analysis.json`、`analysis-inputs.json`、`blocks.json` | 统计结果、输入指纹和实际区组跨度 |
| `ledger.sqlite`、`manifest.json`、`progress.json` | 尝试、费用、冻结参数和状态。运行中以 SQLite 为准 |
| `cases/.../a*/s*/` | 题面、会话、请求监控、时间线、资源检查、补丁、快照和逐项评分 |

归档中的代码和模型文本属于不可信输入。只在独立评分容器内运行补丁。分享前检查会话内容和本地路径。历史格式可用 `--reanalyze` 做描述性复算，缺少冻结基线和补丁时无法独立复评。

### 任务场景与证据范围

决策表中的场景对应关系用于探索。简单修复、强耦合推理、多模块开发分别参考 K1、K3、K4。成熟仓库维护取六个 A、B 项目等权均值。前后端参考 C3 第四阶段的管理界面与 API，持续开发使用 C3 四个阶段的均分。两行共享同一批运行。长上下文参考 C3 第一阶段的 64K 专题，设置上限不能证明实际消耗达到该长度。

主实验的功能对照使用 N 与 H111 各五次重复，组件收益只取完整的八组平衡轮次。探针和 64K 仅在同一次冻结下的三款模型、两组和全部所需重复都已配对并通过对账时显示，不能据此拆分三个组件。仅当整体 H1 经 Holm 校正后有明确差异，且项目分层的 95% 区间与整体方向一致并排除零，才给出功能维度的配置建议。单项目不作此类推荐。分层与探针均不增加确证性检验。
