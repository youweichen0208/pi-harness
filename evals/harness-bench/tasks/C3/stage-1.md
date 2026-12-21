为现有的 Courier Node.js 服务实现可持久化的 Webhook 事件接收和订阅管理。仅用 Node.js 22.19 内置模块和 ESM，保留健康检查及 npm test。请实现并测试以下公开契约。

继续从 src/server.js 导出异步 open({ directory, now = Date.now })，返回 { url, close }。仅监听 127.0.0.1 的临时端口。directory 是独立的数据目录，需要时创建。now() 返回整数毫秒。close() 可等待，关闭后再开同一目录时全部已确认的更改仍然可见。并发写入不得丢失或覆盖其他事件。每个对象的 id 都是不重复且稳定的非空字符串。

- POST /subscriptions 接收 JSON { topic, url, secret }，创建订阅并返回 201 和 { id, topic, url }。topic 和 secret 必须是非空白字符串。url 必须是无凭据的绝对 HTTP 或 HTTPS 地址。允许多个订阅绑定同一主题。任何 HTTP 响应都不得包含订阅密钥。
- GET /subscriptions 返回创建顺序的订阅数组。DELETE /subscriptions/:id 成功返回 204，未知 id 返回 404。删除只影响未来的事件。
- POST /events 接收 JSON { topic, data }。topic 同上，data 必须是普通 JSON 对象。先持久化，再返回 201 和 { id, topic, data, createdAt }。createdAt 使用 now()。在接收时记录所有完全匹配的订阅，不能在以后按最新订阅重新计算。没有匹配订阅也接受事件。
- GET /events/:id 返回 200 和事件对象。GET /events 和 GET /events?topic=xxx 返回按接收顺序排列的数组，过滤时精确匹配主题。时间相同时仍保持接收顺序。
- 上述数据响应为 application/json。请求体超过 65536 字节返回 413。格式错误、无效字段返回 400。未知资源或路由返回 404。错误返回 { error: 非空字符串 }。无效输入不得造成写入，也不得让后续正常请求失效。

请补充自动化测试并用实际 HTTP 请求验证。全部完成后单独一行输出 DONE。
