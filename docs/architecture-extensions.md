# Extensions 原生包管理

## Engineering Skills V2

普通会话通过 `server/engineering-skills.ts` 的 `skillsOverride` 默认加载 `engineering`、`bug-fix`、`small-change`、`knowledge-sync`、`handoff`、`architect`、`blast-radius`、`reflect`、`learn`、`ask`，并把 `PI_WEB_NODE_RUNTIME` 设置为宿主 `process.execPath`，供原生 Bash 在 PATH 无 `node` 时运行审批脚本。资源位于 `assets/skills/`，随 npm、Desktop 与 Docker 运行镜像打包；包根通过 `PI_WEB_PKG_ROOT`、源码或编译路径定位。Wiki 不注入，SSH 节点和 Playground 保持独立资源边界。没有独立总开关、内置扩展卡、协议类型或旧 Design First 命令别名。handoff 由用户显式调用或宿主调度。

Pi 1.6 把模型可调用 Skill 的名称、描述和实际文件路径放入系统提示，由原生 read 按需加载；`/skill:name` 使用同一份资源展开。`reflect`、`learn`、`ask` 由用户显式调用，其他 Skill 按任务复杂度和风险读取。普通会话另通过 `appendSystemPromptOverride` 向 addendum 注入一条常驻路由规则（`engineeringRoutingRule`，软件改动先读 engineering，再读它选中的技能；显式调用沿用原生已展开的技能。只读 review／解释／讨论不触发，已加载的指令直接复用，技能不可用则原生继续）；Harness 只负责触发，显式调用时的 Investigation 以及 bug-fix／small-change／Feature／Complex 的判断完全在 Skill 内。注入时把原始 base 快照按 `agentDir\0cwd` 记录（`engineeringAppendBase`），`system-prompt-files.ts` 用快照做 APPEND_SYSTEM.md 的磁盘比较与文件级 token 统计，完整提示词全文仍包含规则；每次 loader 重载 base 都从来源文件重算，规则不会累积重复。`PI_WEB_ENGINEERING_ROUTE`（full／description／off）是仅供 `dev/skill-eval/` A/B 评测的开关，非用户功能。Engineering 只负责分类、路由、阶段交接、必要审批和完成标准；专业方法来自对应 Skill。普通需求只使用一份变更文档，位置尊重项目已有约定，设计确认后直接实现。文档记录 Design revision、Approved revision、Goal/Design/Acceptance 内容指纹和真实用户确认；恢复时通过 `approval-fingerprint.mjs` 核对同修订及获批原文，设计与验收均未变才直接继续，批准／指纹缺失或验收／契约变化时只重新确认一次，详见 `assets/skills/engineering/references/resume.md`。Feature／Complex 的 Evolve 必读 Knowledge Sync；局部修复和小改动仅当改动产生值得长期保留的事实时才同步，且只更新有证据的事实，不强制文档结构或生成额外报告。

技能根据面向用户的验收结果决定是否调用 engineering_todo。出现三步及以上可验收步骤、多项交付或明确要求计划时建单。修复一个缺陷的读、改、测合为一个交付。仅做计划时，自动路由、显式调用和风险升级都只调查、建单及编写设计，清单逐项列出后续可验收的实施结果；调查结论和方案写入答复或设计文档。交付方案后停止，新建条目全部保持待办。Feature／Complex 的设计、批准与验收契约保存在变更文档，实时进度见 architecture-core.md「Engineering Todo 与请求绑定」。

用户/项目同名 Skill 优先，随包加载器只补充缺失名字。原生 `filePath` / `sourceInfo` 和系统提示 `<location>` 是实际来源；覆盖版本不属于固定版本兼容性承诺，若其要求未授权动作或无法提供必要阶段证据，应明确报告冲突。测试通过隔离 HOME、agentDir、cwd 或 `noSkills` 加显式路径避免个人资源污染。

Matt Pocock Skills 固定 `v1.3.2`（`d1478fcb140db0b93c0c8df17bcfd311844749d0`），Poteto pstack 固定 `005d8f6e8ec057b738adcd08a08b30db0478402d`；MIT License、原始路径和逐项 Pi 适配记录于 `assets/skills/THIRD_PARTY.md`。无 OpenSpec CLI、自动上游同步、默认子 Agent 或自动提交。Reflect 获批后只修改选定 Pi 个人/项目副本，不改随包原件；目录 Skill 复制专属目录，standalone Markdown 只复制明确批准的文件及最小引用，不能复制父目录或工作区；第三方副本的审批清单和产物必须包含对应版权及 LICENSE 文本；集中 THIRD_PARTY 表只用于实际位于随包目录的来源，同名外部覆盖使用其自身许可。TDD 对 codebase-design 按名称读取当前会话实际路径，支持项目副本与随包回退混合使用。

回归：`tests/unit/engineering-skills.test.ts` 验证资源、来源、reload、隔离、双向覆盖、路由规则注入与 base 快照、评测开关三态、真实引用及删除目标反例和许可证。审批 CLI 使用随 Skill 分发的 Marked 解析器，读取顶层正文段落中的当前批准字段。Goal、Design 或 Acceptance Criteria 用到的引用式链接和图片，其实际目标与标题也计入指纹。回归覆盖历史批准、冲突字段、重复与嵌套标题、精确输出、空证据和文末引用定义变更，并实际执行无项目依赖的 Skill 副本和 PATH 无 `node` 的原生 Bash。`tests/builtin-extensions-test.mjs` 验证真实服务命令、Wiki 排除、原生展开、普通会话系统提示携带路由规则、模型和工具兼容。afterPack 递归比较源与包内资源，`tests/packaged-server-start-test.mjs` 从实际打包路径加载十三项 Skills。真实行为验收与三组 A/B 效果评测（`dev/skill-eval/`，Baseline／description-only／full）分开，不由脚本模型结果代替。

文档转 Markdown 与 OKF 知识蒸馏扩展均已移除，不再提供聊天工具、命令或设置条目；实现、Python 资源和打包支持也已删除。

设置 › Extensions 对接 Pi 1.6.0 的 `DefaultPackageManager`、`SettingsManager` 和 `ProjectTrustStore`。安装、移除、更新与资源发现运行在独立 Node worker；浏览页面不执行扩展入口，缺失依赖采用 `resolve(() => "skip")`，不会因浏览自动安装。包变更在新会话生效，当前会话仅在用户点击重载时通过已有 `extensions_reload` 生效。该包管理路径不向模型注册工具、注入消息或系统提示词；Engineering Skills 的原生资源注入见上节。

扩展代码刷新（issue #64）：jiti 对原生 .js/.mjs 走 Node import()/require()，进程内缓存会让 `/restart`、`/reload` 和 `extensions_reload` 重建扩展工厂后仍命中旧代码——扩展内的 MCP 连接等顶层状态也随之遗留。`server/extension-module-cache.ts` 在每次创建 runtime 前注册受控目录（agentDir/extensions、agentDir/npm、cwd/.pi/extensions、cwd/.pi/npm，realpath 双形式匹配），并仅在用户显式触发的重建前（restartSession、`/reload` 命令、`reloadExtensions`）bump 代数——ESM 缓存不可释放，每次刷新多留一份模块实例，所以设置、提示词、MCP 保存共用的 `session.reload()` 不刷新；代数进程全局，刷新后其他对话懒加载受控模块也拿到新实例。bump 机制：resolve 钩子给受控模块 URL 追加 `?piextgen=<代数>` 绕开 ESM loader 永久缓存（CJS 的 require 会剥掉 search，无副作用），同时清空受控目录下的 require.cache 条目刷新 CJS 本体；`module.registerHooks` 不可用时 ESM 优雅降级为旧行为。.ts 由 jiti 每次实例化重新转译，天然新鲜。回归：`tests/restart-extension-cache-test.mjs` 覆盖 .ts 文件、npm CJS 包、npm ESM 包在 /restart、二次重启与 reloadExtensions() 下拿到新代码与新状态，普通 session.reload() 保持旧代码。

## 本地扩展与外部工具

无需单独安装 pi。管理页独立请求 `open-info` 的固定 ID `extensions:user`，创建并展示 `getAgentDir()/extensions`；默认 macOS/Linux 为 `~/.pi/agent/extensions/`，Windows 为 `%USERPROFILE%\.pi\agent\extensions\`，尊重 `PI_CODING_AGENT_DIR`。Desktop 打开目录，Web 复制服务端目录路径；请求沿用同源、clientId/cwd 和 quiesce 检查，不接受自定义创建路径。目录失败独立展示并可重试，不阻断包列表；已有内容不覆盖，项目级 `.pi/extensions/` 不自动创建，继续遵循项目信任规则。

普通 `.ts`/`.js` 本地扩展由现有运行时加载，无需系统 Node.js、npm 或 Git。放入目录后重载或新建会话生效。社区 package 仍走原生包声明和安装路径，不直接复制进个人 extensions 目录；安装第三方依赖或调用外部命令的扩展可能需要宿主工具。

不额外打包或自动安装 Node.js/npm/Git。包写操作和更新检查在实际需要时，以参数数组执行所需命令的 `--version`（5 秒、16 KB 上限，同一次 worker 去重），尊重原生 `npmCommand` 及其前缀参数。单包更新仅检查目标范围；离线检查保留原生跳过语义。Windows 使用 cross-spawn 处理 `.cmd`。探测进程由父 worker 调度器登记并清理。失败区分命令缺失、无法运行和普通包错误；安装日志中明确的 node/npm/git 缺失诊断也提供中英文提示，普通网络、编译等错误保留原样。没有永久探测缓存，环境补齐后可重试；应用 PATH 变更可能需要重启。不能静态预判任意扩展调用的全部外部程序。

回归：`extensions-local-test.mjs` 在工具 PATH 清空时验证自定义目录、固定路径接口、目录失败隔离、文件保留与真实 SDK 加载/重载；支持指定打包 app 根目录。`extensions-worker-test.mjs` 验证缺失工具不会改配置、工具恢复后操作成功；浏览器回归覆盖目录入口、中英文和缺失工具提示及重试；`extensions-directory-desktop-test.mjs` 通过真实 Electron 验证打开目录 IPC，仅替换系统文件管理器调用。

## 内置扩展清单

已安装页按内置扩展、安装包、单文件分组。内置条目由 `nativeExtensionRegistry` 与会话资源共同投影，并按平台能力展示；包页签数量只统计安装包。内置清单独立请求，即使包 worker 失败仍能展示；不提供包更新、卸载或源码编辑。

`/api/extensions` 的 `builtin-list`、`builtin-toggle` 都绑定活动 conversationId，并沿用 cwd/clientId、同源与 quiesce 校验。清单读取已有资源，不执行工厂、不加载包。工具来源必须匹配具名 inline/builtin 路径；第三方同名工具显示冲突。状态区分加载、关闭、待生效、不可用和配置/加载失败，MCP 的加载状态不代表服务器连接成功。查看设置跳转已有 MCP/Codemode 页。

计划开关移入内置条目，继续使用现有计划协议和延迟生效规则。后台命令开关复用 document-extensions.json（保存时清除已移除扩展的旧键），使用版本校验避免覆盖其他客户端的修改；关闭立即拒绝后续执行，开启后按会话实际工具状态提示重载或新建会话。桌面控制有两个开关：`settingsVersion` 为授权版本时切换当前对话的显式授权，为 `documentVersion` 时写入 `desktopDefaultEnabled` 服务全局默认。没有配置文件时全局默认开启；未显式选择的已有和新会话都动态跟随全局值，显式开启或关闭优先。全局关闭立即 abort provisional 会话的执行中桌面动作并拒绝后续调用，重新开启恢复这些会话的授权；显式会话不被中止。动态来源登记 provisional controller，设置读取失败时未显式选择的会话 fail closed；仍要求回环地址与桌面辅助程序。清单额外返回 `desktopDefault` 与 `helperInstalled`，界面据此提示未安装辅助程序。内置页重载按钮仅在连接正常、空闲且会话可写时可用。页面打开时轮询轻量清单，切换会话和关闭页面取消请求，迟到结果不覆盖新状态。

回归：`tests/builtin-extensions-test.mjs` 使用隔离 WebSocket 服务、真实 SDK 和本地模型夹具验证清单、关闭拒绝、跨客户端配置、版本冲突、新会话/重载；`--browser` 覆盖内置条目、旧版浏览器配置隔离、开关、转换与 OKF 入口缺失、设置跳转、包列表失败、中英文与窄屏。它不证明外部模型的自主语义能力。

## 请求与运行边界

`/api/extensions` 位于公共鉴权中间件之后，校验同源、已连接 clientId、活动 cwd、工作区切换和 quiesce。HTTP 类型集中在 protocol.ts；独立于聊天 WebSocket 消息。来源预览返回绑定 clientId/cwd、20 分钟有效的 ticket；确认安装必须提交 ticket。列表与预览是只读操作，写任务全服务串行；日志有界 128 KB，关闭面板后可按任务 ID 恢复轮询。

worker 保留原生 npmCommand，项目和个人作用域使用相同原生安装路径。同一工作区和动作的并发读取共享 worker，响应各自复制；读 worker 最多 4 个，超时 2 分钟；写任务超时 20 分钟。worker 是独立进程组，超时和服务退出仅终止其所属进程树。写任务先等待已经开始的包读取结束，再执行原生操作。worker 在异步操作和最终 IPC 回传完成前保持 message 监听，父进程等待 close 确保管道排空；异常退出显示退出码与信号。Electron 通过 ELECTRON_RUN_AS_NODE 加载相同 worker。

Desktop 不打包应用自己的 `extensions/` 或声明其扩展入口。会话使用 Pi 原生用户目录与受信任项目资源发现，保留原生 Codemode/tool_search/MCP 工厂。CLI 的可选 `/webui` 入口只属于 npm 包；用户已配置的扩展不被 Desktop 删除或迁移。打包钩子拒绝夹带应用扩展，`wiki-electron-test.mjs` 验证用户扩展在启动和新会话中执行，并遵循原生禁用规则。

## 配置语义

包开关以原生四类资源过滤数组 `[]` 禁用全部资源，启用时恢复原配置。原过滤规则备份在 agentDir/webui-extension-filters.json；个人范围的备份跨项目共享。关闭项目 autoload delta 时显式改成完整禁用声明，重新启用恢复原 delta。单文件开关写入原生 `+absolutePath` / `-absolutePath`，不删除文件。

设置摘要在写任务开始及安装完成前校验，防止覆盖外部修改。SettingsManager 自身保留不相关字段并锁定写入；长安装遇到冲突时保留已安装文件并报告配置未覆盖。移到另一范围先安装并保存目标声明，再移除原声明，保留过滤规则；迁移不会清理原托管缓存。本地来源只移除引用。应用本身和内嵌 SDK 由应用升级流程管理。

未信任项目仅显示 settings.json 中的包声明，不读取项目包安装目录，不安装或启用。Extensions 不隐式授予信任。信任需要在原生 Pi 或已有 MCP 设置中明确操作。

更新检查、更新操作使用按范围隔离的原生内存 SettingsManager，避免原生 update(source) 同时更新两个范围或检查时被项目声明去重。SDK 判断版本和 ref 可更新性；固定 npm 版本、带 Git ref 的来源及本地文件不纳入更新。Git 工作树有未提交改动时阻止更新。范围/tag npm 来源只显示可更新标记，不把 registry/latest 当成满足范围的目标版本。

Pi 1.6.0 更新结果由 `extension-updates.ts` 按包收集：更新前后读取实际安装版本或 Git HEAD，保留原生 `result` 和警告事件；离线、锁定、未信任、本地及受保护包明确标记跳过。更新动作直接交给原生 update 做版本判断，不用另一次检查过滤掉无变化或警告结果。一个包失败后继续处理其余包，增量结果经 worker IPC 保留在任务中；`partial` 表示部分失败，崩溃时也保留已收到结果。界面每包一行摘要，警告/错误保留说明，详细日志默认收起，版本未验证不声称更新成功。

## 目录和展示

独立文件的名称统一由 `extensionDisplay` 派生：index/main/extension/plugin 入口使用所属目录名，跳过 src/dist 等中间目录，兼容 Windows 路径。完整路径保留供区分，开关与编辑继续使用原生文件身份。

pi.dev 当前通过服务端 HTML 提供目录，没有依赖未公开 JSON API。extensions-catalog.ts 从 data-package-* 和文本中提取名称、类型、下载量、日期与版本，支持原站搜索、排序和分页。只渲染文本及校验后的 HTTP(S) 链接，不注入远程 HTML。目录格式变化时展示错误及原站入口。联网请求 15 秒超时、5 分钟缓存，缓存有界。安装预览从 npm registry 读取显式资源清单；Git 来源确认前不克隆，因此清单未知时明确提示审查源码。版本说明从仓库的 GitHub latest release 提取至多三条，并显示实际 release tag，不伪造包 changelog。

用户进入管理页后注册该工作区的后台更新检查，服务运行期间每 6 小时检查；最多记忆 32 个工作区。自动检查开关存放 agentDir/webui-extensions.json，关闭后停止后台检查。关闭设置不会自动安装或更新任何包。

单文件编辑仅允许资源发现结果中的受信任 standalone JS/TS 文件，最大 512 KB，严格 UTF-8；SHA-256 文件版本校验后原子保存，保留文件权限。浏览器编辑草稿有离开保护。桌面固定 IPC `openExtensionPath` 由本机服务将当前目录的包 ID 解析为已安装路径，主进程仅 reveal，不执行任意文件；浏览器提供复制路径。

## 验证

- tests/unit/extensions.test.ts：原生过滤恢复、单文件开关、未信任项目、范围迁移、本地移除、配置冲突、目录文本解析。
- tests/extensions-test.mjs：隔离配置和端口 9210，真实 SDK/HTTP 安装本地夹具、启停、卸载、编辑、鉴权和同源；`--browser` 覆盖中英文、安装确认、列表、目录、编辑与窄屏布局。目录 UI 使用确定性响应，真实 pi.dev 搜索另作联网验证。
- 原生上下文边界沿用 tests/new-chat-context-test.mjs。

## 设置 v2 的技能与更新

技能页通过 `/api/extensions` 的 `skills-list` / `skills-toggle` 读取 `NativeSkillsState`，`skills-service.ts` 使用原生包管理器发现资源并读取技能元数据，不执行扩展入口、不安装缺失依赖。技能名称与描述可搜索，并按个人、项目和包筛选；此处清单、启用数和描述 token 估算只覆盖这些可管理资源，随包只读 Engineering Skills 不计入，当前会话完整提示词仍由系统提示视图展示。桌面使用已有固定目录 IPC 展示个人技能目录（服务端固定 ID `skills:user`，目录不存在时展示 agentDir）；浏览器提供复制路径。开关写入所属范围的原生 `skills` 过滤器，包技能仅修改对应包的 skills 字段，保留 extensions/prompts/themes 等字段。空过滤数组的禁用基线在启用一个技能时保留，避免误启用同包其他技能。涉及多个技能的同一自定义资源目录保持只读；临时资源和未信任项目不能写入。请求沿用工作区、来源、JSON、quiesce 与配置版本校验，和包操作共用写入互斥。写入后由用户点击原生 reload 或新建会话生效。

更新页复用 Extensions 的持久任务、更新所有包、检查和服务器自动检查偏好；管理页提供安装、启停、编辑与重载，v3 同时允许针对单个包使用已有原生更新动作。隐藏应用自己的 pi-harness 项和 standalone 文件；Pi 只展示 Desktop 内置版本，不允许独立升级锁定 SDK。自动检查在管理页进入后按已有六小时间隔执行；安装策略明确为手动，未增加后台安装行为。浏览器回归覆盖开关实际落盘、更新页项目过滤、MCP JSON 编辑以及 390px 布局。


## Extensions v3（第 8 版设计）

浏览 pi.dev 改为紧凑列表，点击行展开唯一详情，按钮独立触发预览或原生更新。搜索按 300ms 防抖提交名称、作者或描述关键字，分类与排序、翻页均通过目录服务。总数来自原站计数，缺失时只显示本页数量。描述有中文字段时优先使用中文，否则保留原文；自动翻译尚未启用，不额外调用模型。

只读 `details` 动作复用来源校验及 npm 元数据读取，返回 `ExtensionPackageDetails`，不签发安装 ticket、不安装或执行包。展开资源标签统计 manifest 显式声明项；目录或通配符不推断实际文件数量，未提供声明时提示未知。许可证未声明时显示未知。请求带 AbortSignal，切换展开项忽略迟到响应。来源预览仍独立签发 ticket，并保留作用域、信任、版本与写任务互斥校验。

包安装状态按原生 npm 声明匹配，同名多作用域时优先选择可更新的受信任、未固定且非保护条目，按钮将其 ID 传给原生更新流程。其他已安装项只显示已安装，不从目录 latest 推断更新资格。安装确认保持 480px 弹窗，展示资源声明、个人/项目设置路径及命令预览；未信任项目不可选择。任务运行时保留弹窗并锁定操作，失败保留日志末尾，重试重新预览获取 ticket，成功后返回已安装列表并标注新包。

已安装页签数量仅统计包，不包括单文件；文件保留路径、打开/复制、重载、开关和展开编辑。键盘支持页签方向键、弹窗焦点循环及关闭后焦点恢复。更新页继续隐藏 pi-harness 和单文件。扩展回归同时覆盖失败重试、详情只读权限、中英文、深色与 390px 窄屏。

#46 回归：`tests/extensions-worker-test.mjs` 在真实 npm 卸载后的 SettingsManager.reload 注入无活跃句柄的异步等待，证明 IPC 不会提前退出；这用于生命周期故障注入，不表示已还原用户原始机器的具体触发条件。另有普通 Node / Electron 原生卸载和并发 HTTP 列表测试。

Pi 1.5 的包安装失败会出现在原生资源加载器 warnings 中。会话首次绑定和重载后，WebUI 将 warnings/errors 发送到带 conversationId 的通知；首次 socket attach 前暂存通知。兼容入口仍支持用户扩展从 pi-ai 导入 Type/StringEnum，迁移限制见 [升级说明](pi-1.5-upgrade.md)。

## 独立 Pi CLI 检测与安装

管理页调用只读 `cli-status` 动作，检测服务主机的 Pi、Node.js、npm；探测固定 `--version` 参数，5 秒／16 KB 限制，过滤 PATH 中的相对目录和依赖 `.bin` 目录，避免将内置 SDK 当成外部 CLI。不缓存结果，打开页面或重新检测即刷新。缺失与无法运行分开显示，Node.js 至少 22.19 且 npm 可用才开放安装。

用户点击后通过现有终端桥运行 `npm install -g --ignore-scripts @earendil-works/pi-coding-agent@latest`，安装独立 CLI，不改变内置 SDK 或社区包。当前对话已有同安装命令的运行中终端时只定位，不重启；终端结束后可重新运行。安装日志保持可见，返回管理页重新检测，不以输出文本或终端创建判定成功。权限／网络／PATH 提示不自动提权、不改系统 PATH、不捆绑或自动安装工具。HTTP 类型定义在 protocol.ts，不新增 WebSocket 消息。

## 桌面内置浏览器

在桌面主聊天顶栏打开「浏览器」，可以手动登录网站。打开面板即允许当前普通对话读取和操作正在显示的标签页；切换网页标签继续授权，切换聊天、隐藏面板或退出应用会撤销面板授权；全局授权的后台白名单另行判断。网页工具名称为 `embedded_browser`，经桌面主进程和服务子进程之间的 IPC 执行。读取得到的元素编号和快照仅用于该页的下一次操作：`click/fill/type/key/scroll/clickAt/scrollAt` 必须携带最近一次 `read` 或 `view` 的快照；`openTab/navigate/selectTab` 只操作 URL，不需要快照。`find` 与 `tabs` 不改变页面，沿用当前令牌；只有 `read` 与 `view` 轮换令牌。快照失效（`stale_snapshot`）时回复附带一次新的 `read` 快照与元素，截图输入类动作仍需重新 `view`。参数校验在服务端 execute 内完成（先于可用性检查），错误自带恢复指引，不依赖 SDK 校验器。浏览数据使用独立的 Electron 持久会话，登录有效期由网站决定。第三方登录提供商可能限制嵌入式登录。测试入口为 `node tests/embedded-browser-test.mjs`。

设置页的服务级 `browserGlobalEnabled` 默认 true（配置缺失时开启，已保存的 false 保持关闭），只对固定 Desktop clientId 的普通会话显示和开放。开启后，同一 Desktop 客户端的所有普通会话可后台 `read/find/tabs/navigate/openTab/selectTab`，包括切换对话、关闭面板和窗口隐藏；无标签时按需创建空白标签。owner 来自实际发起工具调用的普通会话，而不是调用时的 activeId。Wiki 不注册工具，SSH 无此前缀工厂，其他 clientId 即使收到工具声明也会被 Electron 拒绝，且不能读取或切换全局设置项。

隐藏、切换和窗口 reset 仍可使旧快照失效；元素与坐标类动作仍需先 `read` 或 `view`，但后台 `openTab/navigate/selectTab` 不再需要旧令牌。非全局模式在窗口重新显示时通过桌面壳 `visible` 状态让仍挂载的 BrowserPanel 恢复当前会话授权并重新测量；面板已关闭或会话已切换时不会借恢复事件重新授权。关闭全局授权会取消 pending 全局 IPC，后续调用恢复“活动会话 + 可见面板”边界；已创建标签或已提交导航不回滚，取消结果必须提示重新读取，不能报成功。

地址栏、Agent 跳转与新标签页共用每个标签独立的导航状态。主框架导航被接替时继续跟踪后续页面；真正的加载错误显示 Chromium 错误码，重试保留原始深链。错误详情省略查询参数和片段。手动导航不创建 Agent 工具记录。

交互动作必须显式传入上次观察返回的 `snapshot`。编号操作使用 `read` 返回的快照，坐标和键盘操作使用 `view` 返回的快照。快照失效时工具返回 `stale_snapshot` 和重新观察的提示；缺参和执行异常按工具错误记录。

普通对话可用 `find` 的 `query`（兼容 `text`）查询超过快照长度的已加载正文，用 `tabs/openTab/selectTab` 对照多个页面。支持图片输入的模型还可以用 `view` 获取当前网页区域截图，再用截图中的像素坐标点击、滚动，或向焦点控件输入文字、按键。即使全局授权开启，`view/click/clickAt/fill/scroll/scrollAt/type/key` 也仍要求真实 shown、bounds 和可见窗口；后台白名单只有 `read/find/tabs/navigate/openTab/selectTab`。操作后重新观察。网页截图通过当前模型连接传送。截图坐标绑定本次捕获的尺寸、标签和缩放；页面变化时需重新截图。Chromium 隐藏面板截图不可靠，必须明确失败，不能返回空图。

有实际后果或用途不清的动作须带上 `purpose` 说明。宿主也会检查元素类型和标签，为未知按钮、无法确定用途的坐标点击和回车请求确认。网站自定义脚本的副作用无法单靠元素标签判定。确认栏显示目标站点与操作，取消或超时终止请求；提交后读取回执，结果未知时不重放。任何需要确认的动作在面板隐藏时都在副作用前明确失败，包括带 `purpose` 的后台导航，不自动批准。

pi-harness 加载全局和受信任项目的 MCP 配置时会忽略旧版浏览器连接的两个名称（`playwright-extension` 和 `playwright_extension`）。设置页也会隐藏这些条目，独立 Pi CLI 仍按自身配置运行。

## 后台命令

普通 Web 和桌面对话默认加载可替换的 `background-bash` 扩展。用户扩展注册同名工具时优先。设置开关在重载后生效。Wiki 和 SSH 节点使用各自原有的工具集。

扩展接受可选 `description` 作为聊天中的命令用途摘要。执行和远程确认仍使用原始 `command`；旧调用及未提供描述的扩展使用命令预览。

顶层 Bash 调用等待 30 秒自动转后台，或通过 `background: true` 立即返回任务 ID；卡片不提供手动「转到后台」按钮，转后台后显示可点击的「后台任务」入口，点击展开实时输出；卡片不再提供「转到后台」或「停止命令」按钮，停止命令由输入框的停止按钮统一负责。执行器继续消费同一进程的输出，命令前缀、Shell 和 timeout 均沿用 SDK。Codemode 嵌套调用等待最终结果。`bash_task` 的 read 操作返回当前 cursor，下一次读取可传入该值；可读取的增量以保留的输出尾部为限。转后台和运行中的读取回执会提示完成后自动通知、无需轮询；回执给出运行时长和最近输出时间，传入 cursor 时也说明是否有新增输出。停止操作等待进程结束再返回最终状态。

Bash 的工具描述和 `promptGuidelines` 明确覆盖持续监控请求：等待完成或失败提醒时立即使用 `background: true` 启动会持续等待的命令；GitHub Actions 使用 `gh run watch <id> --exit-status`，一次性 `gh run view` 不算监控。只有收到后台任务 ID 且 `willNotify: true` 才能承诺自动通知，把命令交给用户自行运行不算 agent 已启动监控。

**Yield on Background Tasks（后台任务主动让出）**：后台等待由 Runtime 负责。Bash 的 `promptGuidelines` 与运行中任务回执的 `note` 复用 `backgroundContinuation` 核心规则：收到任务 ID 且 `willNotify: true` 后，只继续不依赖该结果的有效工作；没有独立工作时，简短说明待完成事项并结束当前回复。禁止仅为保持当前轮次活跃而使用 sleep、空循环、反复查询或其他工具调用；正常重试退避、定时测试、服务初始化中的 sleep 仍有效。不增加命令拦截、纠正循环或新调度器。

三种生命周期独立：当前 Agent run 结束可使主对话进入 Idle，后台进程仍为 Running，用户整体任务仍可能 Pending。正常结束回复不会取消后台任务，也不能宣称整体任务已完成；完成通知到达后应继续原任务依赖该结果的工作，而非仅报告后台命令结束。主动 Stop、关闭会话和切换会话树分支仍按下述取消／交付契约处理。

每次转后台和结束都在原生会话写入 custom 条目。快照按会话恢复卡片，异常退出遗留的运行记录显示为已中断。完成结果携带原用户消息条目 ID，在原分支的轮次边界交付，空闲时由 SDK 接续。同一分支后续用户消息不会取消通知；主动读取已完成结果后不重复投递。切换会话树分支、关闭会话或中止该任务后不自动接续。Trace 将后台时段画在独立行中，前台工具耗时只统计工具返回之前的等待。

回归：`node tests/builtin-extensions-test.mjs --background` 使用真实 SDK、本地模拟模型与隔离进程，检查共享指令实际到达模型、Idle 时后台存活且没有额外模型请求、完成后执行依赖工具、后续用户消息与完成事件的两种交错顺序、多任务逐次完成、切换对话后的原会话归属、Stop 与正常 sleep。模拟模型只验证指令传递及 Runtime 契约，不能证明真实模型会遵守 Yield；真实付费验证须单独授权，指标见 [开发指南](development.md#后台主动让出验证)。

### 聊天中的 Skill 读取标识

普通会话序列化 read 调用时，用当前 resourceLoader 的有效 skills 目录按入口绝对路径识别，名称来自目录元数据；支持相对路径和 `~/`。旧入口无法匹配时，仅标准 `SKILL.md` 回退到父目录名。参考文件不标记。标识通过可选 `skill: { name, path }` 随工具块、嵌套调用和嵌套开始状态发送，不修改模型上下文。序列化缓存包含目录签名，资源重载后重新识别，消息身份不变。

#200：read/find 在隔离世界遍历可见的同源 iframe/frame，最多 64 个 frame，合并读取继续受 24000 字符与 180 元素上限约束。元素带 frame 编号并保留原节点归属，嵌套输入操作沿用确认及失效检查。跨域、未加载或不可读取 frame 以来源 URL（省略查询与片段）和 unread 状态列出，并明确提示空结果不等于空页面；超过遍历上限标记 framesTruncated。跨域正文不绕过同源限制。

`bash_task wait` 只等待已有任务，seconds 默认 30、上限 30 秒；到期返回当前状态、cursor 增量输出和既有自动通知承诺。取消 wait 只结束等待，不停止任务，不消费尚未交付的结果。任务已结束时按显式读取规则消费一次结果。正常路径仍优先自动通知并让出，wait 不用于反复轮询。

后台任务期限：普通本地任务默认两小时，回执的 deadlineAt 为绝对截止时间。document-extensions.json 的 backgroundMaxSeconds 可保存用户期限（0 明确允许常驻，其他值为 1..604800 秒）；工具 timeout 只能缩短该值。到期中止原执行器，保留尾部输出，终态 timed_out 与主动 stopped、failed、interrupted 区分；超时仍沿原分支投递完成通知。服务重启恢复的 foreground/background 记录均标记 interrupted，不重放命令。

Codemode 嵌套命令也受用户期限约束，但保持等待最终结果，不自动或显式转后台。普通聊天的 remote_exec/remote_task 由同一后台命令扩展注册；关闭扩展时远程工具同样停用，重载后生效。关联节点与执行边界见 architecture-nodes.md。

普通会话另注册 `pi-harness-request-history`，通过公开 context 钩子提供当前分支的有界请求来源参考及只读 `session_request_history` 工具；无独立设置、无 SDK 补丁、不注册到 Wiki／SSH／Playground。运行时来源规则不依赖 Engineering Skill 是否被用户覆盖或评测开关是否关闭。恢复阶段应先确认当前用户要求的任务，再使用既有审批指纹核对文档内容。来源、缓存、字节预算和验证契约见 [当前分支请求来源核对](architecture-core.md#当前分支请求来源核对)。
