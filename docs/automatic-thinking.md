# 请求级思考档位

Playground 已切换到 OMP 的原生思考档位。普通聊天、Wiki 和 SSH 工作台在各自的 pi 会话上安装 `agent.prepareRequest` 包装器。包装器先等待 SDK 完成分支投影、路由和必要的压缩，再对返回的物理模型作决定。服务级固定档位保存在数据目录的 `thinking.json`，在消费下一批用户输入时读取。每条路径的默认启用由物理供应商、模型 ID、适配器和策略路径共同决定。目前放行表为空。

## 请求与档位

- `consumed-request.ts` 和 Engineering Todo 共用有效用户条目的识别规则。控制器对同一次消费中的全部用户条目产生一个键，使用原生条目 ID 和当前分支上的编辑版本。排队、撤回和后台工具结果不会开始分类。
- `pi-harness:request-thinking` custom entry 存储策略版本、请求键、所属用户条目、物理模型、适配器、路径、选定档位、出站档位和升档状态。它不添加聊天消息。凭据轮换、工具循环、压缩和重启复用当前分支上的决策。原生重试换模时重新核对能力。Anthropic 工具结果回传沿用前一条物理模型工具调用的实际档位，即使两次调用之间消费了新的 steering。
- L1 检查原始 reasoning 声明及 Anthropic 适配器的 `forceAdaptiveThinking`。L2 使用模型唯一支持的档位，或识别具有完整操作数的逐字复述，例如 `原样复述："交付单 7"`。Playground 还支持明确要求逐字返回完整运行输出，须有运行 ID、冻结输入逐字匹配，且结果完整、未截断、未过期。有文件清单的兼容性分析仍需要 L3。来源导入、独立副本和原生能力包装器分别保留原始声明，兼容默认值不能证明支持调档。
- L3 使用相同物理模型和会话的 ModelRuntime，单次调用无工具，响应上限 1,024 token，传输重试为零。五秒超时、格式错误或不支持的档位回退到按模型收敛的 medium。停止会取消分类传输并结束原请求。Trace 记录 `thinking-classification`、耗时、原生用量及有限集合中的分类原因。原生助手消息记录正式请求的档位。
- 已验证的 OpenAI Completions 调档路径可以在本次请求中提供 `request_thinking_upgrade`。宿主验证当前分支、助手工具调用、请求归属、可用的更高档位及是否已经升级。成功后下一次兼容调用采用新档位。该工具只写决策记录。
- 协议 v72 的 `thinkingStatus` 为四个入口提供只读状态，`set_thinking_mode` 更新服务级偏好。未知或不能调档的模型隐藏标签。普通窗口、Wiki、节点和 Playground 保留各自的模型、消息与业务工具权限。固定设置变更通过同一服务分发，进行中的请求继续显示已经发送的档位。

方舟 Agent Plan 的 MiniMax-M4 通过 Anthropic Messages 调用时，关闭思考省略顶层 `thinking`。该端点拒绝显式 `disabled`，开启时保留 SDK 的 `enabled` 参数。省略字段后由网关决定默认行为。

## 本地验收

在 `npm run build` 后运行以下三个脚本，它们也已加入默认 smoke。

| 脚本 | 观测 |
| --- | --- |
| `node tests/automatic-thinking-test.mjs` | 真实 SDK 与回环 Anthropic HTTP。分类时停止得到一次分类、零正式请求。排队撤回、合并消费、原生重试、凭据轮换、物理换模、签名工具结果回传、迟到交付、真实压缩、切换分支、独立进程重开均检查请求体或原生记录。自动策略新增的 thinking_level_change 为零。 |
| `node tests/automatic-thinking-policy-test.mjs` | 完整复述和分析任务分流、分类调用隔离、原生 Usage、无效与超时回退、实际工具升档一次、服务级固定设置。 |
| `node tests/automatic-thinking-entries-test.mjs` | 同一隔离服务中同时阻塞四条正式 HTTP 请求，其中一条经过真实 SSH 工作台。运行中变更全局偏好，检查两批请求、权限、历史元数据和 WS 状态。浏览器覆盖中文 390px、英文桌面和高级设置保存。 |

## 2026-12-03 真实模型筛查

模型为本机配置的 DeepSeek V4.1 Flash，使用 Anthropic Messages 适配器。每组八个简单请求和四个配置编辑任务。每次从同一 Git 工作树和空会话开始，按题轮换 A/B/C 顺序。A 使用 medium，B 每题预判，C 按能力分流。该连接缺少原始 reasoning 声明，因此这次 C 的实际路径为 native。

| 组 | 通过 | 关键约束遗漏 | 简单任务首个可见正文 P50 / P95 | 十二题总耗时 | 总 token（含预判） |
| --- | ---: | ---: | ---: | ---: | ---: |
| A 固定 | 12/12 | 0 | 720 / 1,525 ms | 14.67 s | 11,846 |
| B 每题预判 | 11/12 | 1 | 1,270 / 1,567 ms | 21.42 s | 13,139 |
| C 能力分流 | 12/12 | 0 | 696 / 1,092 ms | 14.31 s | 12,003 |

B 有一题完成了配置修改，但最后一条回复偏离指定格式。60 次 HTTP 请求中包含 12 次分类。36 个任务运行都观察到缓存读取，冷缓存样本、推理 token 和可靠价格均未测。C 与 A 在这条路径使用相同的原生档位，表中的延迟差不能用来证明调档收益。本次没有进入每组至少 100 个简单请求的扩测，也没有默认启用任何模型路径。筛查前的夹具校准另使用了 60 次真实 HTTP 请求，两轮合计 120 次。校准数据单列。

本地逐题记录为 `.scratch/automatic-thinking/screen.json`，校准记录为同目录下的 `deepseek-screen.json`。该次筛查的三组隔离会话统一使用 64,000 token 上下文和 2,048 token 输出上限。评测工具也支持指定原生 Pi 的 `--provider` 和 `--model`，使用该模型的能力映射、价格及 API key 或请求头认证。带 `--allow-paid` 的评测会调用已配置供应商。以下命令运行十二题筛查，输出到新的带时间戳文件。

```bash
node dev/automatic-thinking-eval.mjs --allow-paid --model deepseek-v4.1-flash --stage screen
```

有候选收益时，`--stage confirm` 为复述和分析各准备一百个简单请求，并重复复杂任务。报告按实际能力路径对比，要求 C 的通过率不下降、每题零新增关键约束遗漏。简单任务首字 P95 和总体费用至少一项改善 10%，另一项最多回退 5%。样本或费用证据不足会保留原生行为，评测脚本只生成报告。

## 2026-12-03 实际切档验收

本轮通过本机已有的阿里云 Token Plan 连接调用 DeepSeek V4.1 Flash 和 GLM-5.3。测试先用独立 HTTP 请求核对网关，再用同一 pi SDK 会话连续提交三条请求，依次为逐字复述、计算最优排程、再次逐字复述。每次同时核对正式请求参数、HTTP 状态、助手消息档位和当前分支的发送记录。排程题通过枚举全部可行顺序验算。网关请求格式参考 [百炼 Anthropic Messages 文档](https://help.aliyun.com/zh/model-studio/anthropic-api-messages)。

| 模型 | 同一会话显式切档 | 同一会话按任务自动选档 | 观测 |
| --- | --- | --- | --- |
| DeepSeek V4.1 Flash | 关 → 低 → 高 → 最大 → 关 | 关 → 高 → 关 | 两个独立算术题在关闭思考时都没有思考块，低、高、最大均返回了思考块。网关接受 medium，拒绝无效枚举。 |
| GLM-5.3 | 低 → 高 → 最大 → 低 | 低 → 高 → 低 | 三个档位均完成正式请求。关闭思考返回 HTTP 400。medium 也返回 HTTP 400，错误列出了 low、high、max。 |
| Kimi | 未取得模型响应 | 未测 | Token Plan 的 kimi-k2.6、kimi-k2.7-code 都返回 HTTP 403（无模型访问权限）。本机另一个百炼 OpenAI 兼容连接调用 kimi-k3.1-pro 返回 HTTP 401（凭据无效）。 |

上表使用隔离的候选模型配置。SDK 用 `forceAdaptiveThinking` 序列化显式 `output_config.effort`。自动选档实验只在正式请求的传输阶段使用这个标记，由宿主依据任务选择档位。网关没有回显内部最终档位，也没有返回独立的推理 token 计数。另用原始 DeepSeek 导入配置对照，分别指定固定关闭和最大，实际两次都发送原生 medium 的相同请求体，没有 effort 字段。两种模型在额外的排程题上都选了高档，DeepSeek 达到 4,096 输出 token 上限，GLM 的回答未通过严格验算。

### 十二题对照

每组八个简单请求、四个 Git 配置编辑任务，按题轮换组别。A 为固定基线，B 每题预判，C 为按能力分流的候选策略。对 DeepSeek 使用 high 作为 medium 对应的实际档位，对 GLM 使用原生默认 max。每条正式请求均记录了出站的思考类型和 effort。两模型的筛查在同一时间段进行，延迟为该次运行的观测值。[DeepSeek 档位映射](https://api-docs.deepseek.com/guides/thinking_mode/) · [GLM 档位说明](https://help.aliyun.com/zh/model-studio/anthropic-api-messages)

| 模型 | A / B / C 通过题数 | 简单题首个可见正文 P95（A / B / C） | C 组实际出站档位（含工具后续调用） |
| --- | --- | --- | --- |
| DeepSeek V4.1 Flash | 11 / 12 / 11 | 1,341 / 2,486 / 1,358 ms | 关闭 8 次，低 8 次 |
| GLM-5.3 | 10 / 10 / 10 | 3,141 / 5,872 / 3,928 ms | 低 8 次，高 8 次。8 次预判中有 3 次超时，随后回退。 |

逐题比较，两个模型的 C 组都漏掉了各自 A 组通过的回复约束。DeepSeek 的复述路径首字 P95 降低了 34.6%，但复述通过数由 4/4 降为 3/4。所有筛查任务均观察到缓存读取。冷缓存数据和实际账单金额未测，GLM 超时预判的部分用量亦未返回。本轮没有路径达到默认启用条件。

脱敏记录位于本机 `.scratch/automatic-thinking/live-switch-20261203/`。其中 `acceptance.json` 为汇总，`gateway.jsonl` 和 `kimi-dashscope.jsonl` 记录接口测试，`sdk.jsonl` 与 `auto-series.jsonl` 记录会话切换，两份模型同名 JSON 保留逐题对照。本轮共发出 177 次模型 POST（包括拒绝的请求），另有一次模型列表 GET 返回 404。
