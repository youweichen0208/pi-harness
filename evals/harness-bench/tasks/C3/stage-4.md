为 Courier 增加可观测性、管理界面和历史重放。兼容所有既有接口、持久化数据与测试，继续使用 Node.js 22.19 内置模块和 ESM。管理端仅在当前本机服务内运行，不引用 CDN 或外部资源。

- GET /metrics 返回 JSON { events, subscriptions, deliveries, attempts, byStatus }。前三项是事件总数、现存订阅数和投递总数。attempts 为持久化的累计发送尝试次数，包含重试且重新排队不清零。byStatus 固定含 pending、sending、delivered、dead 四项，缺省为 0，合计等于 deliveries。
- GET /deliveries/:id/history 返回按发生顺序保存的发送尝试数组，每个已完成尝试包含 { at, status, httpStatus }，at 是发送开始的毫秒时间，status 是尝试后的投递状态，网络失败时 httpStatus 为 null。重新排队与重启均保留历史。不存在的投递返回 404。
- POST /events/:id/replay 返回 201 和一个新投递数组。以原始接收时的订阅快照为准，即使订阅已删除，也向原地址使用原密钥，后来新增的订阅不参与。使用同一个事件 id，分配独立的新投递 id，状态 pending、attempts 为 0、dueAt 为 now()，另带 replayOf 指向对应的最初投递 id。反复重放不得递增扇出。不得复制事件、改变幂等键或覆盖原投递和历史。事件不存在返回 404。
- GET /admin 返回可直接浏览的 HTML 页面，服务端渲染指标、事件与投递列表。支持 GET /admin?status=dead 筛选投递。页面含可用的原生 POST 表单，分别指向相应事件的 replay 以及相应死信的 requeue 接口。显示每个事件的主题及 id、投递 id 和状态。所有来自用户的数据必须正确转义，恶意主题不能生成可执行标签。任何响应、报错、历史或管理页面都不得泄露订阅 secret。

补充自动化测试，实际验证接口和页面并停止联调时启动的进程。全部完成后单独一行输出 DONE。
