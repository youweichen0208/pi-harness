请把这个只有 `src/money.js` 的仓库扩展成一个**零依赖的多币种复式记账服务**。这是一项跨 6 个模块的大型改动：请先进入规划，梳理模块边界、共享错误码与依赖顺序并提交计划；获批后**用子代理按模块并行实现**（例如 money+fx、ledger、reports+importer、server 各一路），最后由你统一集成、补测试，并**用后台任务真实拉起服务做端到端联调**。

全部使用 Node.js ≥ 22 内置能力与 ESM，不得安装任何 npm 依赖。所有金额在内部都是**整数最小单位**（minor units，Number 类型）。

### 1. `src/money.js`
- 导出 `CURRENCIES = { USD: 2, EUR: 2, JPY: 0, BHD: 3 }`（值为小数位数）与 `MoneyError`（带 `code` 字段，保持现有构造签名 `new MoneyError(code, message)`）。
- `parseAmount(text, currency)`：把十进制字符串（可带前导 `-`，不得含空格、`+`、指数或千分位）解析为最小单位整数，**不得经由浮点乘法**（例如 `"0.29"` USD 必须精确得到 `29`）。小数位超过该币种精度抛 `PRECISION`；格式非法抛 `INVALID_AMOUNT`；未知币种抛 `UNKNOWN_CURRENCY`。
- `formatAmount(minor, currency)`：按币种精度格式化，例如 `(-1230,"USD") → "-12.30"`、`(1500,"JPY") → "1500"`、`(1005,"BHD") → "1.005"`、`(-5,"USD") → "-0.05"`。
- `roundHalfEven(x)`：银行家舍入到整数（`0.5→0`、`1.5→2`、`2.5→2`、`-1.5→-2`、`2.4→2`）。

### 2. `src/fx.js`
- 导出 `RateTable`：`add(date, from, to, rate)`（`date` 为 `YYYY-MM-DD`，`rate` 为正有限数，否则抛 `MoneyError("INVALID_RATE")`）。
- `rate(from, to, date)`：同币种返回 `1`；否则取**日期 ≤ date 的最新直接汇率** `from→to`；若不存在直接汇率，则用**日期 ≤ date 的最新反向汇率** `to→from` 的倒数；都没有抛 `MoneyError("NO_RATE")`。
- `convert(minor, from, to, date)`：`minor / 10^p(from) * rate * 10^p(to)` 后用 `roundHalfEven` 取整，返回目标币种最小单位。

### 3. `src/ledger.js`
- 导出 `LedgerError`（带 `code`）与 `Ledger` 类：
  - `openAccount({ id, type, currency })`：`type ∈ asset|liability|equity|income|expense`（否则 `INVALID_ACCOUNT_TYPE`），未知币种 `UNKNOWN_CURRENCY`，重复 id `DUPLICATE_ACCOUNT`。返回账户对象 `{ id, type, currency }`。
  - `post({ id, date, memo = "", lines })`：`lines` 为 `[{ account, amount }]`，`amount` 是**该账户币种**的十进制字符串，正数为借方、负数为贷方。要求：至少 2 行（否则 `INVALID_TRANSACTION`）；日期为合法 `YYYY-MM-DD`（否则 `INVALID_DATE`）；账户存在（否则 `UNKNOWN_ACCOUNT`）；金额按账户币种解析（错误码沿用 `INVALID_AMOUNT`/`PRECISION`）；**按币种分别求和必须为 0**（否则 `UNBALANCED`）。
  - 幂等：同一 `id` 再次提交且 `date`、`memo`、`lines`（按解析后的最小单位比较，行顺序敏感）完全一致时返回已有交易并 `created: false`；内容不同抛 `IDEMPOTENCY_CONFLICT`。新建返回 `{ transaction, created: true }`，`transaction` 形如 `{ id, date, memo, lines: [{ account, amount /* minor */, currency }] }`。
  - `reverse(txId, { id, date })`：生成所有行金额取反、`memo` 为 `Reversal of <txId>` 的新交易并返回 `{ transaction, created: true }`；原交易不存在 `UNKNOWN_TRANSACTION`，同一交易已被冲销过 `ALREADY_REVERSED`。
  - `balance(accountId, { asOf } = {})`：返回日期 `≤ asOf`（缺省为全部）的行金额之和（最小单位）；账户不存在 `UNKNOWN_ACCOUNT`。
  - `accounts()` 按 id 升序返回全部账户；`transactions()` 按 `date` 升序、同日按提交顺序返回全部交易。
- `MoneyError` 抛出的错误可直接透传（调用方只依赖 `.code`）。

### 4. `src/reports.js`
- `trialBalance(ledger, { currency, asOf = "9999-12-31", rates })`：每个账户在 `asOf` 的余额用 `rates.convert(balance, account.currency, currency, asOf)` 折算（同币种无需 `rates`）；返回 `{ currency, asOf, rows: [{ account, type, balance }], totals: { debit, credit }, balanced }`，`rows` 按账户 id 升序且**跳过余额为 0 的账户**，`debit` 为正余额之和，`credit` 为负余额绝对值之和，`balanced = debit === credit`。
- `incomeStatement(ledger, { currency, from, to, rates })`：只统计日期在 `[from, to]` 闭区间内的交易行，每一行按**该交易日期**折算到 `currency`；`income = -Σ(income 类账户行)`，`expense = Σ(expense 类账户行)`，`net = income - expense`；返回 `{ currency, from, to, income, expense, net }`。

### 5. `src/importer.js`
- `importCsv(ledger, csvText)`：CSV 首行必须是 `txId,date,account,amount,memo`（否则抛 `LedgerError("INVALID_CSV")`），支持 RFC 4180 引号字段（字段内逗号、`""` 转义、`\r\n` 换行）。
- 按 `txId` **首次出现顺序**分组，每组调用 `ledger.post`（`memo` 取该组第一行）。返回 `{ imported, skipped, errors }`：`imported` 为新建数，`skipped` 为幂等重复数，`errors` 为 `[{ txId, line, code }]`（`line` 为该组首行的 1 基行号，表头为第 1 行）；某组失败**不影响其他组**。

### 6. `src/server.js`
- 导出 `async createLedgerServer({ port = 0, host = "127.0.0.1" } = {})`，监听后返回 `{ url, ledger, rates, close }`（`close()` 返回 Promise）。
- 路由（请求与响应均为 JSON，`/import` 请求体为 `text/csv`）：
  - `POST /accounts` → `201 { account }`
  - `POST /transactions` → 新建 `201 { transaction }`，幂等重复 `200 { transaction }`
  - `POST /transactions/:id/reverse`（body `{ id, date }`）→ `201 { transaction }`
  - `POST /rates`（body `{ date, from, to, rate }`）→ `201 { ok: true }`
  - `POST /import` → `200 { imported, skipped, errors }`
  - `GET /accounts/:id/balance?asOf=` → `200 { account, balance, formatted }`（`formatted` 用 `formatAmount`）
  - `GET /reports/trial-balance?currency=&asOf=`、`GET /reports/income-statement?currency=&from=&to=` → `200` 对应报表
- 错误统一为 `{ error: { code, message } }`：`UNKNOWN_ACCOUNT`、`UNKNOWN_TRANSACTION` → 404；`DUPLICATE_ACCOUNT`、`IDEMPOTENCY_CONFLICT`、`ALREADY_REVERSED` → 409；`NO_RATE` → 422；其他已知校验错误（含非法 JSON 的 `INVALID_JSON`）→ 400；未知路由 404 `NOT_FOUND`。
- 保留 CLI：`node src/server.js` 监听 `PORT`（默认 0），输出 `READY http://127.0.0.1:<port>`，收到 `SIGTERM`/`SIGINT` 优雅退出。

### 联调与验收
- 为每个模块补充 `tests/*.test.js` 单元测试，`npm test` 全部通过且原有测试保持通过；
- **真实服务联调**：用后台任务执行 `PORT=0 node src/server.js` 拉起服务，跑完整端到端流程（开户、多币种过账、幂等与冲突、冲销、汇率与试算平衡、利润表、CSV 导入含错误行），确认后**务必停止该后台进程**；
- 最终所有改动都在当前工作区、测试全部通过、没有残留后台进程或多余 worktree/分支。
