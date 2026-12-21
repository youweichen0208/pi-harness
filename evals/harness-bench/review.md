# B 类隐藏测试复核表

请由未编写本题的评审者逐项核对。每项只判断测试预期是否能从公开需求和现有 API 推导出。不同的正确实现都应通过。测试若依赖题面未说明的实现细节，请记录分歧并先修订题面或测试，再重跑校准。下表仅供复核，未记录评审结论。

## B1 · Click

[需求](tasks/B1/prompt.md) · [隐藏测试](tasks/B1/grader/verify.py)

| 测试及起始行 | 题面行 | 核对依据 |
|---|---|---|
| ordinary_command · 22 | 1、8 | 常规调用行为不变 |
| source_priority_and_type_conversion · 31 | 3、6、7 | 取值优先级、类型转换和来源 |
| nested_aliases_maps_and_envvars · 46 | 5–7 | 路径、嵌套别名、默认值映射和自动环境变量 |
| compound_values_and_context_settings · 72 | 6–7 | 参数声明顺序、复合值、上下文设置 |
| callback_input_and_output_isolation · 90 | 8 | 回调、交互和共享对象的副作用 |
| mask_and_redact_errors · 114 | 9 | 敏感值在预览和错误中的遮蔽 |
| invalid_paths_and_values · 135 | 5、7–8 | 缺失和无效命令、参数及类型异常 |

## B3 · HTTPX

[需求](tasks/B3/prompt.md) · [隐藏测试](tasks/B3/grader/verify.py)

| 测试及起始行 | 题面行 | 核对依据 |
|---|---|---|
| normal_transport · 34 | 1、7 | 客户端和 MockTransport 行为 |
| independent_reads · 39 | 3 | 缓存键、实例和响应独立性 |
| response_cache_policy · 57 | 3–4 | 状态码、指令、不可缓存的响应头与 Cookie 独立性 |
| request_bypass · 81 | 4 | 敏感、部分、条件和不存储请求直接透传 |
| stale_revalidation · 95 | 5 | 到期边界、重验证、合并 304、更新有效期 |
| unsafe_methods · 119 | 5 | 写请求的成功状态和变体失效 |
| simultaneous_threads · 138 | 6 | 同步并发合并和独立键 |
| failed_threads_retry · 154 | 6 | 同步异常共享与重试 |
| concurrent_async_reads · 182 | 6 | 异步并发合并与等待者取消 |
| exception_fanout · 211 | 6 | 共享异常不缓存 |
| release_resources · 228 | 1、6 | 响应流和内层 transport 的生命周期 |

## B4 · Fastify

[需求](tasks/B4/prompt.md) · [隐藏测试](tasks/B4/grader/verify.mjs)

| 测试及起始行 | 题面行 | 核对依据 |
|---|---|---|
| normal_route · 73 | 1、3 | 未配置的路由保持原行为 |
| invalid_options · 78 | 3 | 三项参数的必填性、类型及范围 |
| fifo_and_overflow · 90 | 5–6 | 路由配额、先进先出、队满拒绝和原钩子 |
| independent_routes_and_scopes · 121 | 1、5 | 插件封装、实例及路由独立性 |
| timeout_evicts · 147 | 6 | 超时出队、503 和业务处理器隔离 |
| throws_and_early_reply · 170 | 7 | 抛错和提前响应只释放一次 |
| slot_held_through_send · 193 | 7 | 发送完成前持有名额 |
| dropped_client · 206 | 7–8 | 真实 HTTP 客户端提前断开时清理队列 |

评审者可以在本地审核副本上记录结论，并在与本次题库哈希匹配的 approval.json 中逐题填写 reviewed.B1、reviewed.B3、reviewed.B4。任一题面或评分器变更后，旧的复核结论不再适用。
