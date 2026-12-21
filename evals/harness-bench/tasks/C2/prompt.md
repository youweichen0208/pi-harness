Meridian 是跨时区的预约平台。请用 Node.js 22.19 自带模块实现排班、空闲查询、预约、改约和撤销。保留 src/schedule.js 的 overlap 和 npm test，提供 ESM 异步工厂 openCalendar({ directory, staff })。支持一台服务器上同一实例的并发请求，方法可用 await 调用。无需第三方包。

排班规则
- directory 是数据目录，需要时创建。staff 是员工配置数组。每个员工结构为 { id, zone, weekly, exceptions }。id 是唯一非空字符串，zone 是 IANA 时区。weekly 按 ISO 星期号 "1" 到 "7" 存储本地时间段，例如 {"1":[["09:00","12:00"],["13:00","17:30"]]}。可选 exceptions 按本地日期 YYYY-MM-DD 完整替换当天安排，空数组表示停班。未配置的日期不开放。
- 时间为严格 HH:mm，分钟为 00、15、30 或 45，24:00 只可作结束。可有重叠或相邻区间，按并集处理，结束必须晚于开始。使用 2000 到 2035 年的真实公历日期。时区或规则错误必须在打开时拒绝。
- start、end、from、to 都是 UTC Unix 毫秒整数，须对齐 15 分钟。区间左闭右开。duration 是 15 的正整数倍分钟且不超过 240。预约的每个真实 15 分钟切片，在员工时区的本地起点都必须开放。春季跳时中不存在的本地时刻没有预约位。秋季重复的两个本地时刻按不同 UTC 实例处理。允许跨午夜。
- slots({ staffId, from, to, duration, zone }) 返回所有完整落在查询区间内且与有效预约不相交的可预约时间，每 15 分钟尝试一个起点。to 必须大于 from，范围最多 14 个真实日。按 UTC 起点排序，每项恰为 { start, end, local }，local 是 start 在查询时区 zone 下的 YYYY-MM-DDTHH:mm。每个实际起点最多一条，查询时区不得影响可预约性。

事务
- book({ staffId, customer, start, duration, key }) 返回 { id, staffId, customer, start, end, status:"confirmed" }。id 为稳定唯一非空字符串，customer 与 key 均为非空白字符串。员工和客户都不得同时拥有两个时间重叠的有效预约。key 全局幂等，完全相同的创建请求重试要返回原预约的当前状态，参数变化报冲突。失败不能占用 key。
- move(id, { staffId, start, duration }) 改约并返回新记录，客户和 id 不变，允许与自身旧时段部分重叠。冲突时保留原约。cancel(id) 返回状态变为 cancelled 的记录，重复撤销返回相同结果。撤销后释放时段，不能再改约。get(id) 返回当前记录副本。
- 输入或时间格式错误请抛出带 code 为 INVALID 的错误，未知员工或预约为 NOT_FOUND，不开放、重叠、幂等冲突或已撤销改约为 CONFLICT。并发争抢只能有一个成功，重复提交同 key 的结果须一致。成功操作需持久化，close() 释放资源，以同一配置和目录重开后保留状态和幂等性。不得共享调用方可变对象。请增加测试，尤其覆盖夏令时和失败场景。
