把 Waybill 的仓库出入库对账程序补全。在 Node.js 22.19 用内置模块和 ESM 实现数据接入、库存核算和报表三个模块，使用统一的公开数据契约。保留原有 format 和 npm test。模块须可以独立调用，不得修改传入的对象。

公共记录契约为 { id, sku, at, qty, from, to }。id、sku、仓库名是去除两端空白的非空字符串，at 是实际 UTC 毫秒，qty 为正安全整数。from 与 to 用 null 表示外部，至少一端是仓库，两端不能相同。

1. 接入 src/input.js 导出 parseFeed(text, kind)，kind 为 "csv" 或 "jsonl"。CSV 第一行为 id,sku,at,qty,from,to，支持 CRLF、逗号和双引号转义的引号字段，不需要字段内换行。JSONL 每行一个同名对象。空行忽略，空仓库按 null 处理。输入 at 是真实 ISO UTC 字符串 YYYY-MM-DDTHH:mm:ssZ，CSV 数量只接受十进制整数字符串，JSONL 必须是数字。返回 { records, issues }。错误行跳过，issues 为 { line, code:"INVALID" }，从 1 开始按物理行号计数。同一文件内相同 id 且规范化内容相同仅留首次，内容不同保留首次并记 "DUPLICATE"。错误不占用 id，记录按原顺序。无效表头或未知格式抛 Error。
2. 核算 src/stock.js 导出 apply(records, opening = [])，opening 为 { warehouse, sku, qty } 数组，无重复项、数量非负。按 at 升序、同一时间按输入顺序处理。入库、出库、库间调拨必须原子完成。库存不足整条拒绝且两端不变。返回 { balances, applied, rejected }。balances 用 opening 格式，省略零项，按 warehouse 再按 sku 升序。applied 是已入账的公共记录数组，rejected 是 { id, code:"INSUFFICIENT" } 数组，两者分别按处理顺序。
3. 报表 src/report.js 导出 summarize(applied, { from, to }) 和 toCsv(rows)。仅统计时间在 [from,to) 内的成功记录。返回每个有变动的 warehouse、sku 的 { warehouse, sku, incoming, outgoing, net }，调拨同时计入两端，净值为入减出。排序同 balances，字符串升序采用 JS 默认顺序。toCsv 固定同名同顺序表头，逗号分隔，使用 CRLF 并保留最后换行，含引号、逗号或换行的字段必须用双引号包围，内部双引号写两次，其余字段不加引号。
4. 在 src/index.js 导出 reconcile({ text, kind, opening, from, to }) 串联模块，返回 { format, issues, balances, applied, rejected, rows, csv }。时段只影响报表，不能跳过窗口外的库存变动。请补充自动化测试。
