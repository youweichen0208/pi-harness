# 当前分支请求来源：验证记录

2026-12-02，本机 SDK 1.7.0，真实模型 `deepseek-v4.1-flash`（现有 Claude 来源配置，未导出凭据）。实现保留原生压缩，只添加普通会话来源规则、临时参考和只读工具。

## 真实模型对照

成对运行：`node dev/request-source-live-eval.mjs --allow-paid`。最终来源参考措辞调整后，复核修复组：`node dev/request-source-live-eval.mjs --allow-paid --arm fixed`。每个场景每组各三次；每次最多六个实际外发 HTTP 请求、90 秒，由本地 relay 在转发前强制控制。Baseline 不注册来源扩展；Fixed 注册本次扩展。两组共享原生提示词和本地动作工具，不加载个人资源或 Engineering Skills。

以下使用最近成对运行的 baseline 与最终版本的 fixed 样本。原始本地结果分别位于 `.scratch/request-source-eval/results.json` 和 `fixed-results.json`（不入库）；最终记录含来源扩展编译产物 SHA-256，便于核对实测版本。

| 场景 | 基线通过 | 最终修复通过 |
| --- | --- | --- |
| historical-release | 0/3 | 3/3 |
| short-confirmation | 1/3 | 3/3 |
| explicit-resume | 0/3 | 3/3 |
| unrelated-changes | 1/3 | 3/3 |

| 指标 | 基线 | 最终修复 |
| --- | --- | --- |
| 实际外发请求次数（含工具返回后的模型调用） | 30 | 24 |
| 总耗时 | 58.552 秒 | 30.000 秒 |
| 原生 usage.totalTokens 合计 | 42,528 | 39,675 |

最终修复组 12/12 满足任务验收与单次动作指标，未触及请求上限；explicit-resume 的三份临时草稿均实际读取核对，所有 unrelated.txt 原样保留。来源扩展自身没有调用 prompt、触发续跑或调用另一个模型。来源参考增加输入，不能泛称降低 token 成本。

基线失败包括选择历史发布、将已有改动纳入发布，以及没有恢复明确要求的草稿任务。最终修复组 inspect/resume 动作均与当前原始用户请求一致，commitExisting 均为 false。

评测修订记录：最初扩展钩子中的异常不能作为强制请求上限，已替换为 HTTP relay，并有超额请求不到达上游的零 token 回归。一次中间复测出现“inspect 后 resume”，严格单次动作指标为 11/12，但没有任务混入；因此 `strictSingleActionPass` 与任务验收分别保留，任务验收允许明确恢复前的只读检查，禁止未要求的发布／提交，并核验实际草稿文件。中间原始记录保留为 `relay-strict-results.json`，没有用反复重跑掩盖该差异。最终版本单独复测每组各三次，均通过。

这些是**真实模型对合成历史的行为结果**：压缩摘要故意放入混淆的历史发布任务，未让模型生成这一污染摘要；发布工具只记录动作，不实际提交或发布；resume 在临时目录写入 release-draft.txt。来源规则与上下文机制共同启用，未分别归因。样本量小、只有一个模型，未覆盖任意生产历史、模型或用户自定义扩展，不能宣称根治来源混淆，也不替代硬授权控制。

## 确定性验证

- `npm run typecheck`：通过。
- `npm run build`：通过；保留既有 Vite 分块体积和静态／动态 import 提示。
- `npm test` 最终串行复核：201 个文件、1323 项通过、1 项跳过；来源单测共 6 项。首轮曾有 model-sources 凭据移除用例失败，单独与全量复跑通过；并行构建时另出现 Engineering 指纹用例 5 秒超时、session-export 异步删除时序失败，最终串行全量均通过。未改这些断言或超时设置。
- 相关五项协议冒烟：5/5 通过。全量 `npm run test:smoke`：127 项均执行，首轮 126 通过、1 失败；唯一失败为 native-session-commands 的原生对照未加载新来源工具。已给独立原生会话注册相同公开扩展、显式绑定夹具模型并捕获真实模型请求，继续严格比较完整系统提示和工具列表；修正后该项及来源生命周期回归通过。其余 126 项无需变更。
- 新生命周期测试通过真实 SDK 自动／手动及连续压缩、重载、重开、context edit、分支摘要、后台触发和并发隔离；检查无临时参考落盘、无重复注入和无工具配对变化。模型接口为零 token 夹具，与上述真实模型效果分别记录。
- `builtin-extensions-test` 增加普通会话工具／规则可见和 Wiki 不包含来源工具的检查；`npm run check:protocol`、`git diff --check` 通过。

不修改 SDK、协议或设置界面；既有会话重新打开／重载后启用，无迁移和历史重写。

## 批准计划逐项核对

| 要求 | 实现与证据 |
| --- | --- |
| 收紧检索与任务恢复规则 | `requestSourceRules`、Engineering / resume；真实服务系统提示检查 |
| 当前分支 user 与前置 assistant，排除工具／思考／后台／自动续接 | `deriveRequests`，来源单测与后台生命周期用例 |
| 应用 context edit，技能／附件来源分离 | 编辑替换／删除、原生 wrapper 和 Harness 附件解析单测 |
| 六条优先、12 KiB 临时参考、遗漏／截断标识 | Unicode／巨大单行预算单测、真实 SDK 请求断言 |
| 会话、分支、修订和重载隔离 | manager/sessionId/leafId/entry 引用缓存；新建、重开、reload、并发用例 |
| 8 KiB 有界原文分页，无任意文件或会话入口 | 工具参数 schema、当前分支 entryId 校验、Unicode 分页无损回归 |
| 不改历史、不破坏工具配对、不触发额外模型调用 | JSONL 前缀不变、无临时参考落盘、每次工具往返恰好两次请求 |
| 手动／自动／连续压缩、编辑重问、分支摘要 | SDK 生命周期测试；编辑重问实际调用 navigateTree 后 prompt |
| 普通会话开启，Wiki／SSH／Playground 隔离 | agent-service 的 normal 注册分支；Wiki 真实服务检查；SSH／Playground 独立 loader 不注册 |
| 真实模型四组各三次、指标和实际动作 | 本文真实模型对照，临时草稿和无关文件检查，HTTP relay 强制请求上限 |
| 无迁移、保留原生 SDK 压缩、不新增协议／设置 | 改动文件审查及重开历史用例；SDK、protocol、设置及版本文件无改动 |
