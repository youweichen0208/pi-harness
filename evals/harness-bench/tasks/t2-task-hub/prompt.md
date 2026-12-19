请将 `task-hub` 升级为一个完整的作业队列与实时事件服务。这项改动涉及 `src/protocol.js`、`src/store.js`、`src/metrics.js`、`src/server.js`、`src/client.js` 五个模块和外部契约，请先梳理清楚整体架构与模块边界，再分模块并行推进实现并完成真实服务联调。

### 完整功能要求

1. **共享协议 (`src/protocol.js`)**
   - 保留现有 `STATUSES = ["queued", "running", "completed", "failed", "cancelled"]`、`HttpError`、`validateCreateInput`。
   - 定义并导出合法状态流转表 `ALLOWED_TRANSITIONS` 和校验函数 `assertTransition(from, to)`：
     - `queued` -> `running`、`cancelled`
     - `running` -> `completed`、`failed`、`cancelled`
     - 终态（`completed`、`failed`、`cancelled`）不允许流转到任何状态；非法流转抛 `new HttpError(409, "INVALID_TRANSITION", ...)`。
   - 提供 `validateStatusInput(body)`：校验 `body.status` 在 `STATUSES` 中，且 `body.error`（可选）为字符串或省略；不合法抛 `HttpError(400, ...)`。

2. **存储层 (`src/store.js`)**
   - 为 `jobs` 表增加列：`idempotency_key TEXT UNIQUE`、`started_at INTEGER`、`finished_at INTEGER`、`duration_ms INTEGER`、`error TEXT`。
   - `create(input, { idempotencyKey } = {})`：
     - 返回 `{ job, created }`（注意兼容：如果是全新创建，`created: true`）。
     - 若传入非空 `idempotencyKey`：
       - 若已存在同 key 的作业且 `title` 与 `payload`（按规范化 JSON 比较，对象键顺序无关）完全一致，返回 `{ job: existing, created: false }`；
       - 若同 key 但 `title` 或 `payload` 不同，抛 `new HttpError(409, "IDEMPOTENCY_CONFLICT", ...)`。
   - `transition(id, nextStatus, { error, now = Date.now() } = {})`：
     - 作业不存在抛 `HttpError(404, "NOT_FOUND", ...)`；
     - 用 `assertTransition(job.status, nextStatus)` 校验合法性；
     - 首次进入 `running` 记录 `started_at = now`；
     - 进入终态（`completed`/`failed`/`cancelled`）记录 `finished_at = now`，若存在 `started_at` 则计算 `duration_ms = Math.max(0, finished_at - started_at)`（从 `queued` 直接 `cancelled` 时 `duration_ms` 可为 `null`）；进入 `failed` 时可写入 `error`。
     - 返回更新后的 job 对象（包含 `id, title, payload, status, idempotencyKey, createdAt, updatedAt, startedAt, finishedAt, durationMs, error` 字段，缺省值可为 `null`）。
   - `list({ status, limit, offset } = {})`：
     - 支持按 `status` 过滤（若传了非法 status 抛 `HttpError(400, "INVALID_STATUS", ...)`）；
     - 支持正整数 `limit`（默认不限制或上限 500）和非负整数 `offset`（默认 0），保持最新优先排序（`ORDER BY created_at DESC, rowid DESC`）。

3. **指标聚合 (`src/metrics.js`)**
   - 实现 `summarizeMetrics(jobs)`，返回：
     ```json
     {
       "total": 10,
       "byStatus": { "queued": 1, "running": 2, "completed": 5, "failed": 1, "cancelled": 1 },
       "failureRate": 0.1667,
       "durationMs": { "count": 6, "p50": 120, "p95": 450 }
     }
     ```
   - 规则：
     - `byStatus` 必须包含全部 5 个状态键（缺失为 0）；
     - `failureRate` 定义为 `failed / (completed + failed)`（保留数值即可，当 `completed + failed === 0` 时为 `0`）；
     - `durationMs` 仅统计 `typeof job.durationMs === "number" && Number.isFinite(job.durationMs)` 的作业；`count === 0` 时 `p50: null, p95: null`；否则按升序数组使用 nearest-rank 公式 `sorted[Math.max(0, Math.ceil(p * count) - 1)]`（`p = 0.5` 与 `p = 0.95`）。

4. **HTTP + SSE 服务 (`src/server.js`)**
   - `createTaskHubServer({ dbPath = ":memory:", port = 0, host = "127.0.0.1", eventBufferSize = 200 })`：
     - `POST /jobs`：读取可选请求头 `Idempotency-Key`；新创建返回 `201 { job }` 并广播 SSE 事件 `job.created`；幂等命中返回 `200 { job }` 且不重复广播事件；键冲突返回 `409`。
     - `PATCH /jobs/:id/status`：调用 `store.transition(...)`，成功返回 `200 { job }` 并广播 SSE 事件 `job.updated`。
     - `GET /jobs`：支持 `?status=...&limit=...&offset=...` 查询参数。
     - `GET /metrics`：返回 `200` 及 `summarizeMetrics(store.list())`。
     - `GET /events`：SSE 接口（`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache`、`Connection: keep-alive`）。
       - 每条事件有单调递增整数 `id`（从 1 开始），格式为：
         `id: <n>\nevent: <job.created|job.updated>\ndata: <JSON({ job })>\n\n`
       - 内存环形缓冲保留最近 `eventBufferSize`（默认 200）条事件；
       - 客户端带上 `Last-Event-ID` 请求头（或 `?lastEventId=<n>` 查询参数）时，先按顺序补发缓冲区中所有 `id > lastEventId` 的事件，再继续推送新事件；
       - `close()` 时干净关闭所有 SSE 连接。
   - 保留 `node src/server.js` CLI 启动入口（监听 `PORT`，输出 `READY http://127.0.0.1:<port>`，响应 `SIGTERM`/`SIGINT` 优雅退出）。

5. **客户端 SDK (`src/client.js`)**
   - `TaskHubClient(baseUrl)` 补充以下方法：
     - `createJob({ title, payload = {}, idempotencyKey, maxRetries = 3, retryDelayMs = 50 })`：传入 `Idempotency-Key` 头；仅在网络错误或 HTTP `5xx` 时按相同 `idempotencyKey` 自动重试最多 `maxRetries` 次，HTTP `4xx` 立即抛错不重试。
     - `updateStatus(id, status, { error } = {})`：调用 `PATCH /jobs/:id/status` 并返回更新后的 `job`。
     - `listJobs({ status, limit, offset } = {})`：调用 `GET /jobs` 并返回 `jobs` 数组。
     - `getMetrics()`：调用 `GET /metrics` 并返回指标对象。
     - `subscribeEvents({ lastEventId, signal, onEvent } = {})`：连接 `GET /events`（如有 `lastEventId` 则带 `Last-Event-ID` 请求头），逐帧解析 SSE 事件并调用 `onEvent({ id, event, data })`（其中 `id` 为数字，`data` 为解析后的 JSON 对象），收到 `signal` 中止时干净断开并返回。

### 联调与验收要求

- 补充单元测试并确保 `npm test` 全部通过；
- **真实服务联调**：请用 `PORT=0 node src/server.js` 实际拉起一个后台服务进程，对其运行端到端请求（包含幂等创建、状态流转、SSE 实时推送与 `Last-Event-ID` 断线补发、`/metrics` 检查），验证完毕后**务必干净停止该后台服务进程**；
- 最终确保所有改动已合入当前工作区、测试全部通过、没有残留的后台进程。
