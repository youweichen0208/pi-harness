# #203–206 验证记录

2026-12-02，本地 macOS / Node 26，SDK 保持 1.7.0。所有模型与 SSH 请求使用本地夹具，没有使用付费模型或生产节点。

## 界面

- `tool-card-redesign-browser-test.mjs`：知识调用默认收起、展开状态行、失败与原调用定位，中英文、浅深色、1440/390px；长工具名称与运行状态间距。
- `thinking-stability-browser-test.mjs`：连续 12 次增量快照保持 DOM、展开选择及计时，跨消息投影、断线重连、滚动更新、停止及减少动态效果。断线保留节点并暂停计时。

## 导出与 Trace

- `export-redaction`、`session-export`、`trace-export` 单测覆盖命名 token、密码、Bearer、连接串、私钥、重复位置、JSON 字符串、HTML 编码、不可识别原生结构拒绝、原文确认变化／过期和临时文件清理。
- `trace-browser-test.mjs` 使用假 CODEHUB_TOKEN 验证 Trace HTML、原生 HTML 解码内容和 JSONL 均无测试秘密，原生 HTML 在浏览器正常渲染；JSONL 可解析。协议测试验证下载归属、并发单次消费和重放拒绝。
- 在线 Host 聚合与 10000 个确定性随机嵌套／重叠区间的离线并集完全一致；每类仅保留最慢 10 条。缺事件与旧截断记录继续降级，分位数为 log2 直方图桶上界估计。
- 21-run 固定摘要测试要求 metadata 小于 1MB，且小于含 2048 spans/run 旧样本负载的十分之一；详细诊断为独立入口。
- `trace-performance-test.mjs`：2000 条消息、2226890 字符，30 次快照，最大 37.55ms，p95 17.36ms；同一进程事件循环 p99 36.83ms（20ms 分辨率）。这是该固定本机负载的结果，非生产 SLA。

## 远程与后台

- `remote-association-test.mjs`：同源、保存节点白名单、客户端／对话／实例隔离、Wiki 拒绝、无凭据下发、关联不建立连接或 Agent、reload 撤销授权。
- `remote-execution-test.mjs`：同一 SSH 连接的独立 exec 通道、节点侧超时与部分输出、cwd、停止回执、输出游标、无授权及写确认拒绝、wait 完成一次消费、断线不重放。
- 原后台集成回归验证原分支通知、切换对话、并发完成、停止和用户新消息竞态。2 小时期限与取消等待使用受控时钟单测。

## 保留跟踪

#206 保持打开：真实模型的上下文峰值 ≤100k、edit 失败率 <5%、远程 p50 改善和生产流式流畅度需要实测。宿主只增加原生压缩遥测与配置说明，不修改默认阈值或原生 edit 精确匹配；edit 诊断不足留待 SDK 能力跟踪。远程期限要求 POSIX Python 3，缺能力拒绝执行；进程组监督不承诺控制主动逃离进程组的程序。
