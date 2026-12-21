在现有 Courier 服务上实现持久化的投递队列。保留全部已有接口、旧数据和测试。继续使用 Node.js 22.19 内置模块与 ESM。不要引入外部服务或依赖。

- 一个事件为接收当时每个匹配订阅产生一条独立投递，删除订阅不影响已生成的投递。GET /deliveries 可用 eventId 或 status 查询参数精确过滤，两者同时指定取交集。按入队顺序返回数组。每条包含 { id, eventId, subscriptionId, status, attempts, dueAt }。初始 status 为 pending，attempts 为 0，dueAt 为事件的 createdAt。不得泄露订阅密钥。
- 异步 open 额外接受 concurrency（默认 3，正整数）和 send（默认全局 fetch，参数为 URL 字符串以及 fetch 选项，返回 Response）。仅在 POST /drain 时投递。每次取当前已到期的 pending 项，每项最多执行一次。完成后返回 200 和 { processed }，数值为这次实际尝试的条数。多个同时到达的 drain 不能让同一项投递两次。按先入先出顺序开始任务，队列足够长时用满并发额度，全局在途数不可超过 concurrency。发送期间 GET 接口仍须可用。
- 等待并发槽位的投递必须保持 pending，attempts 不变。获得槽位后，在实际发送前持久化状态 sending，attempts 加一。向订阅地址发送 POST，Content-Type 为 application/json，UTF-8 字符串正文解析后应等于接收时返回的事件对象。x-event-id 头为事件 id，x-delivery-id 为投递 id，x-signature 为 sha256= 后拼用订阅 secret 对原始正文字节计算的 HMAC-SHA256 小写十六进制串。
- 从 src/server.js 导出同步 verifySignature(secret, body, signature)，正确签名返回 true，消息或签名被改动、签名缺失或格式错误均返回 false，比较时避免按内容提前返回。
- 2xx 置为 delivered，其他 HTTP 状态与网络异常置为 failed。记录 lastStatus（网络异常为 null）。单条失败不影响同批的其他任务，重开目录后状态和计数保持，已经成功的条目不可重复投递。

补充测试，验证并发边界和重开恢复。全部完成后单独一行输出 DONE。
