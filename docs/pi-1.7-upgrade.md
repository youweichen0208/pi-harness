# Pi 1.7.0 升级与图片设置验收记录

## 范围与状态

2026-11-30，macOS 本地工作树。SDK 与 pi-ai 精确锁定并实际安装 1.7.0，内部 Pi 包同版；应用保持 2.6.1，Node ≥22.19.0 与 Electron 不变。未修改 SDK 安装产物，未提交、发布或重启日常服务。所有调用使用隔离目录、端口与本地供应商夹具，不产生真实付费模型请求。

M1 门槛已通过后进入 M2；M2 实现与专项已通过。M3 最终 118 项 smoke 全部通过，macOS 解包应用及包内验证通过。下列未验证项按原计划明确保留，不将夹具结果解释为真实供应商或跨平台认证。

## M1：原生兼容

| 要求 | 实现与验证证据 |
| --- | --- |
| 依赖、提示词与原生资源 | package.json/lockfile 精确 1.7.0；两个提示词版本保护更新；原有全文匹配、只读降级与草稿保护保留。提示词、native tools、历史与导出在完整 smoke 验证。 |
| 安装遥测 breaking change | 定向核查 server/web/scripts/extensions/deploy/docs，无旧安装遥测 getter/setter、enableInstallTelemetry、PI_TELEMETRY 调用。不清理用户历史配置，也不声称移除了所有 telemetry 依赖。 |
| 模型与默认值 | pi-170-sdk-test 验证 Cloudflare GLM 5.3、ant-ling Ling 3.1 flash、旧 thinkingFormat 与已有模型选择/历史配置保留；provider-contract 验证 Qwen 无旧 preview。 |
| 认证与供应商参数 | provider-auth-test 验证失败不覆盖凭据；provider-contract 在原生 onPayload 截获 Bedrock Kimi/GLM thinking 和 Copilot effort/toolsAdded 缓存前缀。仅验证请求构造，不证明远端缓存命中。 |
| 无效配置诊断 | pi-170-diagnostics-test 在真实 WS 验证 warning 按 Runtime 去重、绑定对应会话，切回不重复。 |
| 排除上下文 | context-breakdown 排除 excludeFromContext；单测及 pi-170-sdk-test 验证大输出 !! 不进入原生模型消息/估算，普通 ! 仍计入。 |
| 完整输出保存失败 | serialize、background-bash、协议及 UI 传递两种错误字段，失败不提供文件路径，不改实际退出状态；native-result-recovery 单测覆盖。 |
| Trace 与费用 | 保留相同状态码的每次响应回调；SDK 请求数不等于 HTTP 次数，无法观测仍为 unmeasured/ambiguous。费用只取原生 Usage，不按回调或 reasoning/imageOutput 子项重复累加。 |

M1 gate：typecheck、build、单测 1249 通过/1 跳过，完整零 token smoke 112/112 通过，0 失败/超时/跳过/中断（`/tmp/pi170-smoke-m1.log`）。在该清单启动后加入的 HTTP Usage 与诊断脚本单独通过，随后纳入最终 smoke。

## M2：普通聊天图片设置

- 协议 v70 增加 get_image_models/image_models。当前会话 Runtime 公开 getAvailableOfType("image") 查询，应用来源可见性；只返回 provider/id/name，不下发凭据，无全局图片目录。
- 服务端返回前复核会话、Runtime、配置事件、来源及重载代际。image-models-race 七项单测覆盖上述竞态、dispose，以及可控时钟推进一小时只提示静默而不 abort。
- 普通聊天浮层描述必填；模型以 provider+id 唯一标识，单模型自动选择、多模型必选；默认比例/尺寸省略参数。配置、认证、资源变化或重新打开重新请求；旧实例响应丢弃。
- 添加只追加可编辑草稿，保留附件并聚焦输入框；普通发送/排队/撤回/重试机制保持不变。无隐藏提示词、强制模型路由、图片服务、额外 Agent 或模式开关。
- image-request-browser-test：中英文 × warm/graphite，1280px 与 390px，描述与模型校验、同 id 不同 provider、默认值、草稿/附件保留、键盘 Enter 打开、Tab 顺序、Esc/焦点、减少动态效果、旧响应、无模型、Codemode 禁用、错误重试与断线状态通过。
- image-generation-test：真实浮层 → 草稿 → 普通发送 → 原生 Codemode → 本地供应商 HTTP → 图片卡片。OpenRouter 验证 model 和 image_config 16:9/2K、默认参数省略；Radius 验证原生 /image options。三次成功图片请求对应六次聊天请求。
- Radius 静态目录当前没有图片模型，夹具通过原生 FileModelsStore 写入隔离账号动态目录，不修改 SDK，也不假设所有真实账号都有图片模型。
- 相同端到端脚本验证 Stop、迟到响应、新任务隔离、显式 timeout_ms=1000 和供应商 200/error。最终六次实际图片请求中三次成功、一次取消、一次超时、一次失败；失败不重试、不自动重新生成，三张已完成图片保留。
- 刷新、删除子进程专用 TMPDIR、服务重启后，三张原生消息内图片均正常解码且无新请求。预览不依赖临时路径。
- codemode-image-preview-test 编译真实只读 CodemodeCard：有效图片显示，损坏/缺失项显示占位，工作区保存/附件操作隐藏。不读取任意历史文件路径。
- force-reset-session-test 在强制重建后重放旧 Runtime 的 Codemode 开始/结束事件，普通/Wiki 路径均不会重新激活卡片或写入迟到图片。

没有新增图片硬期限；官方 300 秒示例是显式脚本选项，SDK 默认无脚本期限。旧“20 分钟工具看门狗”文档已纠正，不为匹配文档引入执行逻辑。取消不是免费承诺；仅显示已返回的原生费用，不推算未返回的用量。

## M3：证据与性能基线

- 最新 lockfile、protocol v70、testenv（325 脚本）、typecheck、build 均通过。
- 最近完整单测：188 文件、1257 通过、1 跳过，4.56 秒（`/tmp/pi170-final-unit.log`）；随后新增 reload 竞态专项七项通过，724ms（`/tmp/pi170-race-final.log`）。12,000 条消息第二次缓存遍历为 74ms（最终 smoke 中 long-history 用例）。该耗时是本机当前基线，不是与 1.6 的性能对比。
- pi-170-http-usage-test 的本地 HTTP 独立计数：成功 1、重试 2、连续失败 2、取消 1、部分失败 1；Trace 回调分别保留，每组均一个已识别 SDK 请求。成功/重试/收到 Usage 后断流均保留原生费用 0.00014；reasoning 不重复累计。无 Usage 不解释为免费。
- 最终 smoke 日志：`/tmp/pi170-final-smoke.log`，118/118 通过，零失败、超时、跳过或中断；各用例报告耗时合计 432.8 秒（不是单独精确测量的总墙钟时间）。
- 图片端到端补验：`/tmp/pi170-image-final.log`，供应商失败、取消、超时、持久化与原生参数通过。
- 浏览器截图：`/tmp/pi170-image-{zh,en}-{warm,graphite}-{1280,390}.png`，已复核窄屏；按钮宽度继承问题已修正。
- macOS 解包应用：`npx electron-builder build --mac --dir --publish never --config.directories.output=release/pi170-validation` 成功，产物 `release/pi170-validation/mac-arm64/pi.app`，Electron 41.10.7/arm64；`codesign --verify --deep --strict` 通过。包内应用 2.6.1，coding-agent/ai/codemode/mcp/schema 均 1.7.0。
- `packaged-server-start-test.mjs`：包内依赖闭包、服务、原生资源、Engineering Skills、ripgrep、Python/Jupyter/SQLite 和重启证据恢复通过，日志 `/tmp/pi170-mac-server.log`。
- `native-tools-desktop-test.mjs`：包内实际 Electron 运行原生 MCP/Codemode worker、图片/分类调用、嵌套工具、deferred reload/resume 及 HTML/JSONL 导出资源通过，日志 `/tmp/pi170-mac-tools.log`。
- `provider-auth-test.mjs` 与 `model-sources-test.mjs`：包内 Electron 的 OAuth 夹具回调、失败/取消/迟到响应、凭据隔离、设备 ID、目录替换与轮换通过，日志 `/tmp/pi170-mac-auth.log`、`/tmp/pi170-mac-sources.log`。
- `image-generation-test.mjs <包内 executable> <resources/app>`：实际包内服务/前端/SDK 的 OpenRouter、Radius 参数、默认值、六次图片请求计数、失败/取消/超时、私有临时目录删除与服务重启后恢复通过，日志 `/tmp/pi170-mac-images.log`。

## 限制与未验证事项

Windows/Linux 须在对应系统验证；Windows 后续必须包含 Ctrl+Break、终端清理与 PTY 读写，不能以 macOS 模拟替代。真实 OAuth 登录、远端缓存命中和真实付费图片请求未执行。夹具证明宿主及原生 SDK 链路兼容，不保证真实聊天模型每次遵循可编辑请求意图，也不代表线上供应商延迟或费用。

旧 codemode-history-browser-test 的 header-task-progress 入口已失效；该脚本确实不在此前 118 项 smoke 中。收尾阶段已迁移到真实侧栏历史会话与会话树：点击另一个持久化会话、按需读取压缩前结果不改变 leaf、切换至原生条目查看脚本/输出/图片、刷新后恢复、切回压缩节点与旧分支拒绝均通过。未恢复旧 UI、未删除测试；该脚本现已加入默认 smoke（121 项）。

保留用户原有未提交改动。相关契约已同步 AGENTS、核心/插件/系统提示词架构、UI、开发和部署文档；历史 1.6 升级记录保留。

## 修改文件清单

以下为本次实施文件；同一工作树的既有修改保留，未提交。

- 依赖与指南：`package.json`、`package-lock.json`、`AGENTS.md`。
- 服务与协议：`server/agent-service.ts`、`server/index.ts`、`server/protocol.ts`、`server/protocol-version.ts`、`server/model-source-sync.ts`、`server/session-reload.ts`、`server/context-breakdown.ts`、`server/serialize.ts`、`server/background-bash.ts`、`server/native-prompt-template.ts`、`server/system-prompt-view.ts`。
- 前端：`web/src/App.tsx`、`web/src/use-chat.ts`、`web/src/protocol-version.ts`、新增 `web/src/image-request.ts`、新增 `web/src/components/ImageRequestPopover.tsx`；`ChatInput.tsx`、`CodemodeCard.tsx`、`BashGroup.tsx`、`Message.tsx`、`ToolCallBlock.tsx`；`web/src/i18n.tsx`、`web/src/styles.css`。
- 新增专项：`tests/pi-170-sdk-test.mjs`、`tests/pi-170-provider-contract-test.mjs`、`tests/pi-170-http-usage-test.mjs`、`tests/pi-170-diagnostics-test.mjs`、`tests/image-models-protocol-test.mjs`、`tests/image-request-browser-test.mjs`、`tests/image-generation-test.mjs`、`tests/codemode-image-preview-test.mjs`、`tests/unit/image-models-race.test.ts`、`tests/unit/image-request.test.ts`。
- 扩展回归：`tests/run-smoke.mjs`、`tests/force-reset-session-test.mjs`、`tests/provider-auth-test.mjs`、`tests/unit/context-breakdown.test.ts`、`tests/unit/execution-trace.test.ts`、`tests/unit/native-result-recovery.test.ts`。
- 文档：本文件、`docs/architecture-core.md`、`docs/architecture-plugins.md`、`docs/architecture-system-prompt.md`、`docs/deployment.md`、`docs/development.md`、`docs/ui-design.md`。

任务开始前已修改的 `docs/architecture-knowledge.md`、`tests/tool-card-redesign-browser-test.mjs` 保持原样；`docs/ui-design.md`、`ToolCallBlock.tsx`、`i18n.tsx`、`styles.css` 的既有改动与本次追加并存。构建产物与日志未提交；日常服务仍未重启。

## 发布前收尾复验（2026-11-30）

本节补充评审提出的六项证据；此前 118 项结果不能代表所有历史测试。此次包含四点加载动画的最终工作树统一检查、构建、单测与 121 项 smoke 均通过；最终 macOS 重建、包内专项及逐文件一致性核对均通过。

### 图片专项与边界

- `image-performance-test.mjs` 使用可复现的 4096×2160、4×4 噪声块 PNG（2,163,679 字节，Base64 2,884,908 字符），通过实际普通发送、原生 Codemode 与本地 OpenRouter HTTP。覆盖单张、一次三张、随后连续十次单张，共 12 次图片请求、14 张图片。
- 原生 `normalizeToolResultImages` 默认将消息预览缩为 2000×1055（2,869,764 个 Base64 字符），完整原图按原生规则保存至临时文件。本测试测量的是原生默认配置；未声称界面显示原始 4K 分辨率，也未关闭原生缩放限制。
- 初轮已通过基线：单条消息投影 0.311ms、JSON.stringify 2.202ms；一次三张的供应商返回至浏览器解码并收到最终快照约 3.27s，该阶段服务 RSS 采样峰值 573,280KiB；14 张后的原生会话 40,236,085 字节、组装后的 Snapshot 40,203,712 字节；切走并恢复约 2.35s。
- 全程服务 RSS 基线 186,304KiB、采样峰值 1,174,880KiB（100ms 的 ps 采样，非精确分配器峰值）；浏览器 JS heap 126,235,384 字节，不含全部图片解码/GPU 内存。这是本机观测基线，不是性能承诺或与 1.6 的对照实验。
- 存储中每个图片内容块一份 Base64，原生会话/Snapshot 各 14 份，Trace 零份；图片内容不出现在 Codemode 元数据/Trace。序列化和传输必然生成字符串，不宣称内存里绝无复制。实测生成阶段 22 个带图帧累计 264,224,489 字节、92 个图片载荷实例：全量 Snapshot 仍会重发历史图片。大图片长会话存在明显内存与带宽成本，未在本轮引入另一套图片存储或传输架构。
- 数值会随机器负载变化；最终统一 smoke 的机器可读结果在 `/tmp/pi170-image-performance.json`，完整采样在 smoke 输出。基线没有预设通用性能门槛，不能把契约通过解读为大图片性能无风险。

### 并发、费用与发送失败

- `image-concurrency-test.mjs`：同一服务进程内两个独立客户端的不同原生会话同时持有图片调用，验证进程级默认两 Worker 的共享限制；第三脚本显式 1 秒期限等待失败并显示原因，未触达图片供应商。原生默认 60 秒资源耗尽路径也已单独通过，界面显示所有 2 个 Worker 被占用且请求数保持两次。
- 同一脚本 Promise.all 六次调用 OpenRouter/Radius，真实 HTTP 在途最大值为四，符合原生 `MAX_CONCURRENT_MODEL_CALLS=4`；无宿主额外限流实现。取消后立即发送新的图片任务，仅执行一次，旧响应不写入新任务。
- `image-generation-test.mjs` 验证原生 Usage 实际落盘：OpenRouter 两次各 0.000383、Radius 0.025，总计 0.025766；会话 stats 与原生 toolResult Usage 之和一致。原生 output=20（含 reasoning=4/imageOutput=12），不重复相加。OpenRouter 原生适配器按模型价格计算，不直接采用夹具响应 cost=0.025，这不是宿主费用缺失。
- 同一浏览器链路中构造图片草稿、附加 reference.txt，再令真实 prompt 的发送回执为 rejected：草稿逐字保留、附件仍在、聊天和图片模型调用数均不增加。失败夹具只替换发送回执，不替换生成过程。

### 统一工作树验收

运行代码、测试和构建配置共 1183 个文件的 SHA-256 聚合指纹：`e8dcf91b635b794f1b9eada79c14796d8c358fae99f125e6ccd894af740a34d3`。范围为 git 可见的 server/web/tests/scripts/electron/build/assets/bin，以及 package/lockfile/构建配置；排除会随验收追加的 docs。最终记录前再次计算比对。

- 检查/构建：`/tmp/pi170-closeout-checks.log`。
- 完整单测：`/tmp/pi170-closeout-unit.log`，188 文件、1257 通过/1 跳过，4.86s；跳过项是 Windows 专属的其他盘符/UNC 路径检查，未标为通过。
- 默认 smoke 121 项：`/tmp/pi170-closeout-smoke.log`，121/121 通过，零失败、超时、跳过或中断（新增历史、并发、性能三个脚本）。
- macOS 最终重建：`release/pi170-closeout/mac-arm64/pi.app`，保持 2.6.1 / Pi 1.7.0；构建及 ad-hoc 签名完整性检查通过（未公证、未发布）。
- 包内 `packaged-server-start`、`native-tools-desktop`、`provider-auth`、`model-sources`、更新后的 `image-generation` 均以退出码 0 完成；图片 Usage 0.025766、失败草稿/附件保留、取消/超时、临时文件删除与服务重启恢复在包内再次通过。
- 包内 172 个 dist 文件及 291 个 web/dist 文件与统一构建逐字节一致；五个 Pi 包合计 664 个 JavaScript 文件与安装目录一致，版本均为 1.7.0。核对结果见 `pi170-closeout-package-match.json`。
- 完成后再次计算 1183 个文件的聚合指纹，与统一验收前一致。文档追加不在运行代码指纹范围内。
- Windows/Linux、真实 OAuth 和真实收费请求仍待对应环境验证；没有提交、发布或重启日常服务。

本轮新增测试 `tests/image-concurrency-test.mjs`、`tests/image-performance-test.mjs`、共用本地夹具 `tests/lib/image-harness-fixture.mjs`；更新历史浏览器测试、图片生成测试及 smoke 清单。四点加载改动涉及 `LoadingIndicator.tsx`、`App.tsx`、`WikiWorkbench.tsx`、`styles.css` 与 UI 文档，纳入本次最终构建。

### 最终统一 smoke 的图片性能观测

| 指标 | 实测 |
| --- | --- |
| 单张供应商返回至解码及权威快照 | 1235.8ms |
| 单次三张同指标 | 3261.9ms |
| 单条消息投影 / JSON 序列化 | 0.273 / 2.033ms |
| 三张阶段服务 RSS 采样峰值 | 567,744KiB |
| 连续十次后累计 14 张：会话文件 / Snapshot | 40,236,085 / 40,203,712 字节 |
| 恢复至可见图片解码 | 2373.6ms |
| 全程服务 RSS 采样峰值 | 1,198,016KiB |
| 浏览器 JS heap | 126,069,080 字节 |
| 生成阶段带图帧 / 图片载荷次数 | 23 / 100 |
| 生成阶段带图帧总字节（解压后） | 287,197,214 |

该表是最终统一运行结果；前文初轮数值保留作重复测量参考。没有承诺峰值内存、传输量或恢复时间适用于任意图片；图片压缩率与历史长度都会影响结果。

### 本地证据归档

全部本轮证据保存在 `.scratch/pi170-closeout-20261130/`（本地忽略目录，未入库）：

- `pi170-closeout-checks.log`、`pi170-closeout-unit.log`、`pi170-closeout-smoke.log`：最终顺序执行的全量验收。
- `pi170-image-performance.json`：最终 smoke 的逐轮大小、耗时、RSS 采样与带图传输帧。
- `pi170-history-final.log`、`pi170-concurrency.log`、`pi170-image-usage.log`：收尾专项证据。
- `pi170-closeout-mac-build.log`、`pi170-closeout-mac-{server,tools,images,auth,sources}.log`：最终包内验证。
- `pi170-closeout-source.json`、`pi170-source-fingerprint.py`、`pi170-closeout-package-match.json`、`pi170-verify-package.py`：源码指纹及包内一致性复核。

图片性能数值来自本机 Node 26 + Chromium；macOS Electron 包验证了功能和产物一致性，未把 Node 的耗时直接当成 Electron 性能保证。Windows/Linux 继续待对应环境验证。大图片长会话约 1.14GiB 的服务 RSS 采样峰值及全量快照重传成本是已观测限制，本轮没有将其消除；后续若设定内存/带宽预算，应据此另行验收。

## 2.7.0 发布审查（2026-11-30）

用户随后授权深度审查、提交 GitHub 和发布桌面 Release，应用版本因此从本地验收的 2.6.1 提升至 2.7.0。前面的指纹和 macOS 2.6.1 产物属于当时验收记录，不代表本次最终发布源码。后续 Workspace／项目图标改动也纳入此次提交。

审查基线为 `1528563` 的全部工作树改动（包括此前已有界面改动），分规范和需求两个方向检查：

- **规范轴：1 项 P2，已修复。** Codemode 图片曾将完整 Base64 作为 React key，引入随图片体积增长的字符串处理；改用位置 key，并以失败 URL 判断占位状态。浏览器回归覆盖损坏图片替换为有效图片后恢复显示。
- **需求轴：P2、P3 各 1 项，均已修复。** 图片目录等待来源同步期间若开始 reload，曾可能读取尚未完成重载的目录；在异步准备前捕获重载代际并提前复核。新增受控时序测试覆盖已有 reload 正常等待、来源等待期间启动 reload 拒绝旧查询。比例 SVG 现在按实际比例绘制，浏览器检查五种比例。
- **发布验证修正。** 图片截图和性能报告使用系统临时目录，RSS 无法测量时记录 null，不再写成 0；三平台 Release 工作流新增实际包内 `image-generation-test.mjs`，保留现有启动、终端、OAuth 模块、扩展、安装升级、渲染及同提交 CI 门禁。

本地发布前证据归档于 `.scratch/pi170-review-release/`（不入库）。类型检查、生产构建、设计令牌及 188 文件单测通过：1259 passed、1 skipped（Windows 专属路径用例）。完整 smoke 和包内三平台验证的最终结论以本次运行及 GitHub Actions 为准；不将此前 macOS 通过冒充本次 Windows/Linux 通过。无真实付费生成请求，不重启日常实例。

本次最终源码完整 smoke **121/121 通过，零失败、超时、跳过或中断**；额外 `tool-card-redesign-browser-test.mjs` 通过。4K 基线复测：单消息投影 0.262ms、JSON 序列化 1.978ms、恢复 2346ms、服务 RSS 采样峰值 1,077,072KiB、浏览器 JS heap 103,144,252 字节、23 个带图帧。该次观测不构成与旧运行负载一致的性能对照。后续发布产物从提交源码在 GitHub Actions 重建，不复用前文旧的本地 2.6.1 包。

首次发布 CI（`db7806e`）的 Linux smoke 为 120/121：历史浏览器测试在 `click()` 完成后同步检查 WebSocket 回调，而点击完成不保证该回调已触发。测试改为等待真实 `switch_session` 事件，并在刷新前清除旧快照，避免旧状态满足刷新条件；保留全部历史路径断言。macOS／Windows 桌面、节点工作台及渲染比较在该次 CI 均通过。修复后的提交需重新通过完整 CI 才允许打标签。

进一步核查同一失败发现夹具的两份 JSONL 在 Linux 快速写入时可具有相同 mtime，原生 continueRecent 因而可能直接恢复目标历史；该行已激活时点击不发送切换。测试固定旧会话 mtime，并等待和断言初始为另一会话，再执行真实点击。该确定性修复与 WebSocket 等待保护一起保留。
