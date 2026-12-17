# OMP RPC 校验数据

`npm run check:omp-capabilities` 按发行锁对应的 Schema 核对命令顺序、帧类型和扩展 UI 方法。离线证据中的 B、W、C、U 分别对应 `omp-binary`、`omp-workbench`、`omp-thinking-and-controls-browser` 和单元测试。实模列仅标记关联场景。

## RPC 命令

| 序号 | 命令及契约 | 状态 | 服务端和前端入口、限制 | 离线证据 | 实模 |
|---:|---|---|---|---|---|
| 1 | `negotiate_protocol` 切换协议 | 完整接入 | session 校验 ready 后切 v2，握手完成前拦截普通调用，初始化 UI 可响应 | B、U framing/transport | 全部启动 |
| 2 | `prompt` 提交文字与图片 | 完整接入 | workbench、chat、ChatInput 区分本地命令、准入、完成及空闲，回执可查询。音频附件按文件路径引用 | B、W、prompt-receipts、omp-message-audio-browser | files、tree、vision、million、reconnect |
| 3 | `steer` 运行中插入输入 | 等效实现 | chat 使用 prompt 的 streamingBehavior=steer，Enter 插入输入并获得原生 prompt_result | queue、chat-input-shortcuts | queue |
| 4 | `follow_up` 排在当前轮后 | 等效实现 | chat 使用 prompt 的 streamingBehavior=followUp，Alt+Enter 排队。直接 follow_up 和 steer 没有同样的提交回执 | queue、chat-input-shortcuts | queue |
| 5 | `remove_queued_message` 移除首个匹配的用户项 | 完整接入 | workbench 按队列、原文定位，ComposerQueue 撤回 | queue | queue |
| 6 | `promote_queued_message` 将待办提升到插入队列 | 完整接入 | workbench 转发，ComposerQueue 调整排队消息 | queue | queue |
| 7 | `abort` 终止本轮 | 完整接入 | chat、受限助手、输入框停止，已有外部副作用不回滚 | B、disconnected-stop | — |
| 8 | `abort_and_prompt` 原子中断并重发 | 完整接入 | 运行时用输入框的“中断并发送”替换进行中的轮次。workbench 校验目标并去重，chat 只发一次原生请求，另收 prompt_result | omp-native-input、omp-operator-browser | operator |
| 9 | `abort_and_restore_queue` 中断并取回队列 | 完整接入 | workbench 的 recall_queue 恢复文本、图片和音频。音频由本客户端的上传目录保存，无法恢复时提示 | queue、U omp-message-audio | queue |
| 10 | `abort_and_deliver_queue` 中断并立即投递队列 | 完整接入 | workbench、ComposerQueue 的立即发送操作，保留排队顺序由 OMP 处理 | omp-session-controls | — |
| 11 | `resume` 原生继续执行 | 完整接入 | 活动面板显式继续，ChatInput 识别原生 continueShortcuts。长度中断提示打开原生操作，保留草稿，无自动续写 | omp-native-input、omp-operator-browser、output-limit | operator |
| 12 | `new_session` 创建或指定新身份 | 等效实现 | workbench 分配独立身份和目录，session 用 open_session 按原生身份创建和加锁，不开放任意父路径 | W、project-new-chat | memory |
| 13 | `clear_context` 原会话内清上下文 | 完整接入 | chat 请求后刷新状态及历史，活动面板入口，原生忙时可拒绝 | omp-session-controls | — |
| 14 | `open_session` 按会话身份打开或创建 | 完整接入 | session、managed-session 持有归属锁。Wiki 从聊天页沿用模型或改用独立配置时，恢复文档会话并指定当前模型 | B、W、wiki-chat-model-browser | tree |
| 15 | `get_state` 会话状态 | 完整接入 | chat 投影模型、队列、isSettled 和原生 continueShortcuts，受限入口不启用继续操作 | B、W、omp-native-input | 全部启动 |
| 16 | `set_fast_mode` 快速模式 | 完整接入 | workbench、ModelPicker 运行设置，取决于模型 | 代码 | — |
| 17 | `set_slow_mode` 慢速模式 | 完整接入 | 同上，支持状态取自运行时 | 代码 | — |
| 18 | `goal` 目标和预算 | 完整接入 | chat、ActivityPanel 查询、创建、暂停、恢复、放弃。自动推进需 RPC continuationModes | W、C、goal | goal |
| 19 | `set_ask_dialog` 宿主接管提问 | 完整接入 | session 开启，extension-ui 及 Dialog 交互，按运行实例和对话绑定 | B、U extension-ui/form、extension | extension |
| 20 | `get_available_commands` 斜杠命令 | 完整接入 | chat 发现命令，按会话更新 ChatInput 补全。原生命令优先，补充 Precise 入口。modelpreset 无参打开原生选择器，带参命令由 OMP 执行 | settings、chat-input-shortcuts、reload-ui、slash-commands、omp-modes-presets | skill |
| 21 | `get_entries` 读取原始条目 | 完整接入 | history、downloads、attachments 读取条目以恢复历史、附件和导出 | B、session-export-protocol | tree、compact |
| 22 | `get_tree` 整棵原生树 | 完整接入 | tree 迭代投影 OMP 返回的顺序、节点、标签和当前叶，工作台只做筛选和预览 | U native-tree、W、omp-session-controls | tree |
| 23 | `set_todos` 替换阶段与任务 | 完整接入 | chat 验证会话及阶段后交给 OMP，ActivityPanel 编辑，StepProgress 按轮次显示任务快照 | W、C、omp-todo、omp-transcript-browser | goal 建立清单及完成 |
| 24 | `set_host_tools` 注册宿主工具 | 完整接入 | session、chat、node-agent 按入口注册。普通聊天可选宿主工具同原生工具重名时让位，受限助手保持授权边界 | B、U wiki、extension-ui | wiki-write、ssh、playground |
| 25 | `set_host_uri_schemes` 注册宿主 URI | 完整接入 | session 检查返回，wiki 解析允许的资源，前端通过上下文引用 | U wiki、代码 | — |
| 26 | `set_subagent_subscription` 选择订阅 | 完整接入 | 普通聊天默认 events，活动面板可改为 progress 或 off。交回官方 TUI 后重新订阅，Wiki 不订阅 | W、omp-task-control、omp-operator-browser | task、task-control |
| 27 | `set_event_filter` 选择事件和消息形态 | 完整接入 | OmpSessionActions 选择 delta 或 full 及可选事件。inspection 在服务端保留消息、队列、工具边界等必需事件 | omp-activity-stream、omp-operator-browser、U inspection | files（默认） |
| 28 | `get_subagents` 子代理快照 | 完整接入 | chat 刷新并合并活动，ExecutionGroup 和 ActivityPanel 通过父调用 ID 关联子代理 | W、task、omp-background-browser | task、parallel |
| 29 | `get_subagent_messages` 子代理记录 | 完整接入 | 按子代理 ID 分页。运行时已回收时，child-history 只读当前分支上已确认父调用的原生子会话，保留经筛选的可见内容 | W、task、U inspection、omp-background-browser | task、task-control、parallel |
| 30 | `cancel_subagent` 取消指定代理 | 完整接入 | chat 校验当前代理身份，OmpActivityThreads 取消 | omp-task-control | task-control |
| 31 | `steer_subagent` 对代理追加指令 | 完整接入 | chat 校验目标及文字，OmpActivityThreads 追加指令 | omp-task-control | task-control |
| 32 | `live_start` 发起实时音频 | 配置受限 | OmpComposerTools、audio 需桌面采集设备和实时服务，绑定发起连接与采集 ID | B、U conditional、omp-audio | — |
| 33 | `live_connect` 交换 WebRTC 会话描述 | 配置受限 | 浏览器授权后交换 SDP，建立音轨和 oai-events 数据通道。测试检查 RTP 统计及本机对端连通性 | B、U conditional、omp-audio | — |
| 34 | `live_stop` 结束实时音频 | 配置受限 | 发起方主动停止、断开或切换时释放，清理过期授权和应答 | B、U conditional、omp-audio | — |
| 35 | `live_mute` 静音 | 配置受限 | 静音立即关本地音轨，解除静音等待原生确认，失败时停止采集 | B、U conditional、omp-audio | — |
| 36 | `dictation_start` 开始听写 | 配置受限 | 桌面、普通对话和 OMP 听写配置。Linux 虚拟输入验证原生启动 | B、U conditional、omp-audio | — |
| 37 | `dictation_stop` 停止听写 | 配置受限 | 等待 OMP 转录与结束事件，输入框仅追加一次转录，用户确认后才可发送 | B、U conditional、omp-audio | — |
| 38 | `set_model` 指定模型 | 完整接入 | workbench 转交原生模型、角色和可选思考档。Wiki 独立模型优先，未配置时沿用打开窗口时的聊天模型。SSH 与 Playground 独立配置 | W、wiki-panels-browser、wiki-chat-model-browser、model-sources-protocol | switch |
| 39 | `cycle_model` 循环模型 | 完整接入 | 任务 → 会话操作 → 模型与事件设置 → 下一个模型。workbench 按会话调用并刷新选中状态 | omp-operator-browser | — |
| 40 | `get_available_models` 枚举模型 | 完整接入 | history 分页读取，chat 刷新目录，供展示和受限入口校验。普通会话选型由 OMP 验证 | W、C | 各入口启动 |
| 41 | `get_model_picker` 查询候选 | 完整接入 | chat 透传原生查询，ModelPicker 保持角色、排序、过滤和思考档，错误不回退到自建列表 | W、C、model-picker-layout、stale-model-selection | — |
| 42 | `set_thinking_level` 指定思考档 | 完整接入 | 按运行时和模型提供的档位选择。聊天页显式选择 persistent，切换后以原生状态为准 | C、automatic-thinking-entries、omp-presets-browser | — |
| 43 | `cycle_thinking_level` 切换下一档 | 完整接入 | 任务 → 会话操作 → 模型与事件设置 → 下一档思考。由 OMP 在可用档位间循环 | omp-operator-browser | — |
| 44 | `get_available_thinking_levels` 可用思考档 | 等效实现 | get_state.thinkingLevels 和 get_model_picker 保留 OMP 支持的档位。Pi 兼容接口会省略 auto、inherit | U presentation、C | — |
| 45 | `set_steering_mode` 插入队列策略 | 完整接入 | workbench、ModelPicker 选择逐条或全部 | W | — |
| 46 | `set_follow_up_mode` 追问队列策略 | 完整接入 | 同上，作用于 followUp | omp-session-controls | — |
| 47 | `set_interrupt_mode` 中断策略 | 完整接入 | workbench、ModelPicker 选择 immediate 或 wait | omp-session-controls、queue | queue |
| 48 | `compact` 主动压缩 | 完整接入 | chat 刷新历史和状态，读取原生压缩失败事件。活动面板操作，摘要依赖模型 | compact、compact-history-browser | compact、long |
| 49 | `set_auto_compaction` 自动压缩 | 完整接入 | workbench、ModelPicker 显式开关。阈值和策略归 OMP，另验证禁用时无宿主代压缩 | omp-session-controls、auto-compact-off、auto-compact | auto-compact |
| 50 | `set_cache_warming` 缓存预热策略 | 完整接入 | workbench、ModelPicker 只在原生确认后记录选项，实际缓存由提供方决定 | W、cache-warming-browser | — |
| 51 | `set_auto_retry` 自动重试 | 完整接入 | workbench、ModelPicker 只在原生确认后记录选项，重试及后备模型选择由 OMP 执行 | W、model-picker-layout、fallback | fallback、reconnect（验证原生重试路径） |
| 52 | `abort_retry` 取消重试 | 完整接入 | chat、ActivityPanel 停止原生重试并刷新 | U activity、run-recovery-ui | — |
| 53 | `bash` 用户直接发起原生 shell 命令 | 完整接入 | 任务 → 会话操作 → 运行本机 Bash 命令。命令历史归会话，默认排除模型上下文，可手动共享。与项目 PTY、模型工具分别验收 | omp-native-input、omp-operator-browser | operator（原生命令）、bash（模型工具） |
| 54 | `abort_bash` 中止前台操作 | 完整接入 | chat、OmpSessionActions、ChatInput 支持中止原生命令。取消结果回写会话，项目 PTY 生命周期独立 | W、omp-native-input | — |
| 55 | `get_session_stats` 用量与成本 | 完整接入 | chat、node-agent 投影统计，显示取决于提供方返回值 | W、U presentation | — |
| 56 | `get_session_lease` 查询写入租约 | 完整接入 | session 拒绝占用和未知租约，结合 ownership 保护 Web 与 OmpTui 交接 | B、W | tree 的重新打开 |
| 57 | `export_html` 导出网页 | 完整接入 | downloads 生成临时文件，工作台单次下载，切换时撤销未使用令牌；JSONL 单独构造 | session-export-browser、session-export-protocol、U downloads | — |
| 58 | `switch_session` 在现有进程切换会话 | 等效实现 | workbench 选择已登记的独立 chat，通过 open_session 绑定身份，拒绝任意路径 | W | tree |
| 59 | `branch` 从条目分支 | 完整接入 | 选中用户消息之前分支使用 branch，采用返回的 editorText，原会话保留 | edit-reask、W | — |
| 60 | `fork` 派生会话 | 完整接入 | chat、workbench 从指定条目派生并保留该条目，树及克隆入口登记新身份 | W | tree |
| 61 | `navigate_tree` 移动叶节点 | 完整接入 | workbench 处理摘要、取消、失败和刷新，树面板 | omp-session-controls | — |
| 62 | `abort_branch_summary` 取消分支摘要 | 完整接入 | workbench 按请求标识匹配，树面板可取消 | W 覆盖无活动请求 | — |
| 63 | `set_label` 标记条目 | 完整接入 | workbench 定位会话内条目并刷新树 | omp-session-controls | — |
| 64 | `get_branch_messages` 可分支用户消息 | 完整接入 | tree 的用户消息筛选使用 OMP 返回的可分支 ID 和文本 | U native-tree、edit-reask | — |
| 65 | `get_last_assistant_text` 最后回复 | 完整接入 | 未注册同名命令时 /copy 经 omp_last_assistant 读取原生结果，校验会话和请求后写剪贴板 | chat-input-shortcuts、omp-session-controls | — |
| 66 | `set_session_name` 重命名会话 | 完整接入 | workbench 同步原生标题和会话目录，侧栏操作 | omp-session-controls | — |
| 67 | `handoff` 生成交接摘要 | 完整接入 | 活动面板直接发 RPC，/handoff 通过原生命令处理，刷新同一会话并验证后续事实 | handoff、handoff-runtime | handoff |
| 68 | `get_messages` 一次取全部消息 | 等效实现 | history 使用原生 get_messages_page 分页恢复，避免将整段历史装入单帧 | W | tree |
| 69 | `get_messages_page` 分页历史 | 完整接入 | history、chat 恢复与切换时投影，聊天区消费 | W | tree |
| 70 | `get_login_providers` 登录提供方 | 配置受限 | 普通 chat 获取允许登录的提供方，OmpSetupModal 展示 | B、U conditional、omp-conditional | — |
| 71 | `login` 发起登录 | 配置受限 | 仅空闲普通会话。OMP 处理授权，扩展 UI 显示请求和提示。隔离提供方验证保存和重启，外部认证交互仍受 RPC 限制 | B、U conditional、omp-conditional | — |
| 72 | `get_logout_accounts` 可登出账号 | 配置受限 | 按会话、请求和提供方查询，OmpSetupModal 展示账号标识和标签 | B、U conditional、omp-conditional | — |
| 73 | `logout` 登出指定凭据 | 配置受限 | 按提供方和 credentialId 登出，收到原生确认再查询列表，跨重启检查。其他凭据仍可能有效 | B、U conditional、omp-conditional | — |
| 74 | `predict_word` 输入预测 | 配置受限 | OmpComposerTools 校验光标、文本、请求和对话。实测本机 ngram，其他模式可能调用模型 | B、U conditional、omp-conditional | — |
| 75 | `predict_word_feedback` 反馈采纳情况 | 配置受限 | 按预测请求将采纳或拒绝交给 OMP。浏览器验收两个分支 | B、U conditional、omp-conditional | — |
| 76 | `btw` 发起旁问 | 完整接入 | /btw 和「任务 → 旁问」支持新话题。按 recordId 追问，可要求 inject 草稿，用户选择后追加到主输入框，不自动发送 | omp-session-controls、omp-activity-stream、omp-operator-browser | topics |
| 77 | `btw_cancel` 取消旁问 | 完整接入 | chat 按记录 ID 取消，OmpActivityThreads 操作 | omp-session-controls | — |
| 78 | `get_btw_history` 旁问历史 | 完整接入 | 活动面板保留 20 个话题的最新回答预览。完整旁问历史按话题 ID 加载更早记录及每轮问答、状态和草稿 | omp-activity-stream、omp-operator-browser、U inspection | topics |

## 事件、请求与回传

| 契约 | 状态 | 服务端投影、前端消费和限制 | 离线证据 | 实模 |
|---|---|---|---|---|
| `ready`、`response`、`rpc_frame_error` | 完整接入 | framing/transport 分帧、按请求 ID 配对，chat 把超限和保存故障转为提示 | B、U transport/framing | 全部启动 |
| `prompt_result`、`session_settled` | 完整接入 | 前者标记本次提交结果，后者与 get_state.isSettled 判定空闲。后台工作可能晚于当轮结果，输入框与活动面板区分等待和结束 | W、omp-background-browser | bash、queue |
| `agent_start/end`、`turn_start/end` | 部分接入 | chat 更新流状态，activity 记录生命周期。轮次结束不能单独证明任务完成 | W、U activity | task、bash |
| `message_start/update/end` | 完整接入 | delta-assembler、chat、use-chat 关联消息及块 ID，投影文本、思考、工具和终态。用户与工具的音频按当前对话和消息提供播放与下载 | U delta-assembler、W、C、thinking-stability-browser、omp-transcript-browser、omp-message-audio-browser | files、task |
| `tool_execution_start/update/end`、`tool_stream_update` | 部分接入 | chat 发送 tool_status 和 tool_delta，完成时按调用 ID 计算耗时，流式输出限长，最终以 toolResult 为准 | W、tool-status、bash-feedback-browser、chat-optimization-browser | files、eval |
| `auto_compaction_start/end`、`manual_compaction_start/end` | 完整接入 | activity 切换压缩状态，历史与活动视图刷新 | U activity、compact、auto-compact、auto-compact-off | compact、auto-compact |
| `auto_retry_start/end`、`retry_fallback_applied/succeeded` | 部分接入 | activity、chat 投影重试、回退和提示，模型及错误决定原生重试策略 | U activity、run-recovery-ui（529 后重试和取消） | reconnect、fallback 双向切换，故障在转发前注入 |
| `cache_warming_start/end` | 原生透传 | activity.warming 和工作状态显示，策略由 OMP 驱动 | U activity、代码 | — |
| `model_changed`、`config_warnings_changed`、`thinking_level_changed`、`config_update` | 部分接入 | chat 刷新状态或投影生效档，ModelPicker 与提示展示部分配置 | C、U presentation | — |
| `advisor_cost_changed`、`advisor_yielded`、`advisor_catchup_start/end` | 配置受限 | chat 更新统计和通知，activity 跟踪等待，RPC 默认配置不保证启用 Advisor | U activity、代码 | — |
| `ttsr_triggered`、`irc_message` | 部分接入 | chat 产生规则及 IRC 提示，activity 记录触发规则。无独立 IRC 客户端 | U activity、代码 | rules 只测自动加载 |
| `todo_reminder`、`todo_auto_clear`、`goal_updated`、`queue_update` | 完整接入 | chat 和 activity 刷新任务、目标、待发列表，StepProgress、ActivityPanel 和 ComposerQueue 显示 | omp-todo、goal、queue | goal、queue |
| `notice`、`command_output`、`extension_error`、`available_commands_update`、`session_info_update` | 部分接入 | chat 投影通知、当前对话的命令更新和标题，未复制 TUI 渲染 | settings、reload-ui | skill、extension |
| `subagent_lifecycle`、`subagent_progress`、`subagent_event` | 完整接入 | 生命周期和进度进入 agents。嵌套事件另存最近 64 条摘要并合并相邻正文增量，不污染主任务状态。完整可见记录按需分页 | U inspection、omp-task-control、task | task、task-control、parallel |
| `btw_delta`、`btw_record` | 完整接入 | 最新一轮按话题更新，支持追问、取消、完整历史和手动追加草稿 | U inspection、omp-session-controls、omp-activity-stream | topics，未取消 |
| `live_phase`、`live_levels`、`live_transcript`、`live_end`、`dictation_state`、`dictation_transcript`、`dictation_end` | 配置受限 | audio 按发起连接和采集 ID 分发 omp_audio_event，OmpComposerTools 接收。仅验证隔离音频源 | omp-audio、U conditional | — |
| `host_tool_call/cancel`、`host_uri_request/cancel` | 完整接入 | session 注册能力，宿主按会话、请求和资源范围处理并回传，取消不撤销已发生的写入 | B、U wiki | wiki-write、ssh、playground |
| `extension_ui_response` | 完整接入 | extension-ui 绑定对话、进程和请求，校验返回值，回传选择、确认、取消、问答或表单 | B、U extension-ui/form、omp-conditional | extension |
| `host_tool_update` | 完整接入 | remote 将关联节点的命令输出合并为当前快照。OMP 发出原生进度事件，chat 按调用 ID 更新工具卡。取消后丢弃迟到输出 | B、omp-remote | — |
| `host_tool_result`、`host_uri_result` | 完整接入 | 宿主工具按请求返回最终结果。wiki 另处理授权 URI 并返回内容或错误，取消后不再回传 | B、U wiki、omp-remote、ssh、playground | wiki-write、ssh、playground 的工具结果 |
| `extension_ui_request` 的 `select`、`confirm`、`input`、`editor`、`ask`、`form`、`cancel` | 完整接入 | extension-ui 重映射 ID、验证回答和实例，Dialog 发送 dialog_response；取消和失效会关闭面板 | U extension-ui/form、B、extension、extension-ui、questionnaire | extension 的 ask/form |
| `notify`、`setStatus`、`setWidget`、`setTitle`、`set_editor_text`、`open_url` | 部分接入 | 同一扩展通道，映射为通知、状态、行文本、标题和草稿；链接限不带凭据的 HTTPS 地址，以通知展示 | U extension-ui、代码 | — |
