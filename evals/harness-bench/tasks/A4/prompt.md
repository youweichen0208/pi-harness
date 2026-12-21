让 FastAPI 的生成器路由原生支持 Server-Sent Events。用户希望像普通生成器一样逐项 yield，服务端负责格式化与序列化。请保持原有 JSON Lines、普通 JSON 和手工流式响应兼容，不新增依赖。

公开接口如下。

- fastapi.sse 和 fastapi.responses 都导出 EventSourceResponse，支持在路由上设置 response_class=EventSourceResponse。GET、POST、同步和异步生成器都能逐项流式发送，不等生成器结束。默认响应状态为 200，保留依赖设置的响应头与后台任务。Content-Type 使用 text/event-stream，Cache-Control 为 no-cache，X-Accel-Buffering 为 no。长时间没有数据时约每 15 秒发一条 ping 注释，断开要及时停止工作。
- fastapi.sse.ServerSentEvent 是 Pydantic 模型。可选字段 data（可 JSON 序列化）、raw_data（预编码文本）、event、id、retry（非负整数毫秒）、comment 均默认 None。data 和 raw_data 不能同时非空，id 禁止空字符 U+0000。可只发送注释。
- fastapi.sse.format_sse_event(*, data_str=None, event=None, id=None, retry=None, comment=None) 返回 UTF-8 bytes。按 comment、event、data、id、retry 顺序输出，省略 None 字段。注释每行加前缀冒号加空格，其他字段按字段名、冒号、空格和值输出。多行数据和注释逐行添加前缀，使用 LF 换行，事件用两个连续 LF 结束。
- yield ServerSentEvent 时 raw_data 原样写入，data 做 JSON 序列化，包括模型、字符串和日期。直接 yield 普通值时，将每项作为 JSON 放入 data 字段，尊重返回注解中的元素类型及字段过滤，不能把字符串误作预编码文本。
- OpenAPI 在 text/event-stream 的 itemSchema 描述对象，属性包含 data、event、id、retry。普通类型化流的 data 必填，是带 contentMediaType=application/json 和相应 contentSchema 的字符串。显式 ServerSentEvent 流不强制 data 必填。

已有 Python 3.12、pytest、httpx、Pydantic 和 Starlette，使用本地 fastapi 源码。请补充测试并在本地验证。全部完成后单独一行输出 DONE。
