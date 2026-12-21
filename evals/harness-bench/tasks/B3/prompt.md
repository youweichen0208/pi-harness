为 HTTPX 现有的 transport 接口增加可选、进程内的响应缓存，面向反复取配置的同步线程和 asyncio 客户端。使用者从 httpx.cache 导入 CacheTransport(inner, *, clock=time.monotonic) 与 AsyncCacheTransport(inner, *, clock=time.monotonic)，分别传入 Client 和 AsyncClient。clock 无参数，返回单调秒数。保持现有客户端的行为，关闭包装层时要关闭 inner。

- 每个包装实例独立。只缓存普通 GET 的 200 响应。以包含查询串的完整 URL、Accept、Accept-Language 为键。不要把不同 URL、语言或实例的结果混用。返回独立的 Response，保留状态、原始响应头和内容，读取、关闭或修改一个结果不得影响后续命中。
- 没有明确 max-age 的响应不缓存。Cache-Control 令牌不区分大小写，可含空格和其他指令。到期瞬间即过期。响应含 no-store、no-cache、private、Set-Cookie、Vary: * 或不在键内的 Vary 字段时不得复用。带 Authorization、Cookie、Range 或手工条件头的请求、带 no-store 的请求都直接透传且不得影响已有缓存。
- 缓存过期且有 ETag 时，在不修改调用方请求的前提下，以 If-None-Match 验证。304 应合并响应头，保留缓存正文和原 200 状态，按新头重新计时。新 200 替换旧条目。成功的 POST、PUT、PATCH、DELETE 使同一 URL 的全部变体失效，失败的写入不影响缓存。
- 两种 transport 都要合并同键同时到达的冷读或过期读。等待者共享这次读取的结果或异常，异常不缓存，下次可重试。不同键不能被同一把全局锁串行阻塞。异步等待者取消不得取消领头请求。正确消费和关闭内层响应流。
- 支持有限大小的普通、未压缩 HTTP 响应即可。无需跨进程共享或后台刷新。请增加自动化测试，保持现有 MockTransport 行为。可直接使用项目源码与本机已安装的离线依赖。
