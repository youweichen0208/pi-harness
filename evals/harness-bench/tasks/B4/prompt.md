在 Fastify 5.6.1 加入可选的路由级并发控制。我们要限制慢处理器占用的资源，同时保留 hooks、插件封装和现有错误响应。请提供 CommonJS 模块 lib/concurrency.js，使用者在注册路由前同步调用 require('./lib/concurrency')(app)。它也可以装在某个插件的作用域内。

每个需要限流的路由在 options.config.concurrency 里提供 { limit, queue, timeoutMs }。limit 是正整数，等待队列容量 queue 是非负整数，timeoutMs 是正整数毫秒。三个字段必填，配置错误必须在注册或 ready 完成前抛出 TypeError。没配置的路由维持原状。

- 以每个路由注册为单位，路径参数和查询串不同仍共享同一配额。子插件继承上级规则，独立路由和不同 Fastify 实例的容量互不影响。
- 在进入该路由已有的 preHandler 之前申请名额。保留原 hooks 的顺序与 this 绑定。最多放行 limit 个请求，其余按到达顺序排队，名额释放后先到先服务，不允许插队。队列已满时立即返回 429 和 JSON {code:"QUEUE_FULL"}。等待达到 timeoutMs 时移除并返回 503 和 {code:"QUEUE_TIMEOUT"}。这两类响应不得运行原 preHandler 和 handler。
- 持有到响应发送完成或连接提前关闭。同步和异步处理、抛错、preHandler 提前返回都要恰好释放一次。等待中的客户端断开要及时移出队列，不得继续进入业务逻辑。清除已完成的计时器和监听器，app.close() 不应遗留常驻任务。
- 添加基于 inject 与本地 HTTP 的回归测试。无需下载依赖，项目运行依赖已离线装好。
