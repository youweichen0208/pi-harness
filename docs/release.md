# 发布流程

## 2.12.6 简白等待提示与模型兼容性

调整等待流光、Claude Code 模型发现和 MiniMax-M4 请求兼容性。[发布说明](../.github/release-notes/v2.12.6.md)

## 2.12.5 聊天工具布局与运行反馈

更新命令摘要、后台任务、Shell 自适应布局与 Thinking 流光。[发布说明](../.github/release-notes/v2.12.5.md)

## 2.12.4 聊天工具配色统一

包含 2.12.3 的等待提示修复。编辑、写入和其他工具活动使用独立于气泡的主题色。[发布说明](../.github/release-notes/v2.12.4.md)

## 2.12.3 等待提示配色修复

聊天等待提示恢复使用主题文字色，切换气泡配色时保持一致。[发布说明](../.github/release-notes/v2.12.3.md)

## 2.12.2 自动上下文交接与聊天修复

包含自动交接、整链 Trace 导出和生成图片显示修复，统一命令行前后间距，并修复 `/cwd` 切换记录。[发布说明](../.github/release-notes/v2.12.2.md)

## 2.12.1 自动上下文交接、整链 Trace 与图片显示

继承 2.12.0 全部功能，修复工具默认折叠时生成图片不显示的问题；2.12.0 保留草稿。[发布说明](../.github/release-notes/v2.12.1.md)

## 2.12.0 自动上下文交接与整链 Trace

新增可配置的自动上下文交接、持久恢复和多会话段 Trace 导出，统一聊天工具活动行与摘要读取预览。[发布说明](../.github/release-notes/v2.12.0.md)

## 2.11.3 工程待办与后台命令

修复重复读取待办、批准后逐片确认和后台命令堆积。[发布说明](../.github/release-notes/v2.11.3.md)

## 2.11.2 聊天工具配色

聊天工具动作名称跟随气泡配色。[发布说明](../.github/release-notes/v2.11.2.md)

## 2.11.1 节点认证状态与聊天工具行

优化 SSH 节点侧栏、工具行及待办清单，简化聊天代码块。[发布说明](../.github/release-notes/v2.11.1.md)

## 2.11.0 聊天附件、SSH 节点与任务面板

粘贴附件支持正文编号与引用排序，更新聊天输入框配色、节点工作台和任务面板。[发布说明](../.github/release-notes/v2.11.0.md)

## 2.10.1 工程任务与思考档位桌面版

包含 2.10.0 的全部功能，更新中英文设置回归以覆盖新增的高级设置标签。2.10.0 保留草稿。[发布说明](../.github/release-notes/v2.10.1.md)

## 2.10.0 工程任务与请求级思考档位

新增故障修复和局部改动技能、请求级待办及四入口固定思考档位。桌面安装包通过同提交 CI 和三平台回归后公开。[发布说明](../.github/release-notes/v2.10.0.md)

## 2.9.2 压缩后的请求来源核对

普通会话压缩后保留当前分支请求与前置方案的有界来源参考，减少历史任务／批准混入；明确恢复旧任务仍可继续。同步 Engineering 恢复规则与只读原文核对工具，保持 SDK 1.7.0 和协议 v71。继承 2.9.1 的 SSH 入口与聊天间距改进，通过同提交 CI 与三平台包内回归后公开 GitHub Release，不发布 npm。[发布说明](../.github/release-notes/v2.9.2.md)

## 2.9.1 SSH 入口与聊天间距

优化 SSH 关联菜单、搜索选择弹窗与节点标签，修复桌面隐藏回复操作栏造成的间距不均。保持原顶栏、SDK 1.7.0 和协议 v71。同提交 CI 与三平台回归通过后公开 GitHub Release，不发布 npm。[发布说明](../.github/release-notes/v2.9.1.md)

## 2.9.0 聊天稳定性、导出保护与有界任务

修复思考增量导致的正文晃动，完善知识与工具活动行；增加默认脱敏导出、原生摘要用量遥测、上下文预算与 edit 诊断，以及普通聊天 SSH 关联和后台任务期限。SDK / pi-ai 保持 1.7.0，协议 v71。通过同提交 CI 与三平台包内回归后公开 GitHub Release，不发布 npm。[发布说明](../.github/release-notes/v2.9.0.md)

## 2.8.2 桌面导航与字标验证

继承 2.8.0 全部功能，补齐 Git 操作、Electron 终端导航和新字标比例回归。2.8.0、2.8.1 保留草稿；同提交 CI 与三平台回归通过后公开。[发布说明](../.github/release-notes/v2.8.2.md)

## 2.8.1 统一顶栏回归修正

继承 2.8.0 全部功能，更新旧版顶栏定位与固定配色断言，覆盖更多菜单中的节点入口和当前功能可见性。2.8.0 保留草稿；同提交 CI 与三平台回归通过后公开。[发布说明](../.github/release-notes/v2.8.1.md)

## 2.8.0 Wiki 独立应用与侧栏体验

macOS 新增 Wiki Dock companion，共享主服务并保护保存／退出流程；支持 Workspace 内项目显示名重命名、项目与会话右键菜单，优化侧栏、文件夹选择器和写入状态。按同提交 CI、三平台构建及 macOS companion 回归通过后公开 GitHub Release，不发布 npm。[发布说明](../.github/release-notes/v2.8.0.md)

## 2.7.1 空正文错误可见性修复

修复模型请求失败且没有正文（`content: []`）时整条错误被隐藏的问题：原生重试耗尽后的 429／额度错误现在保留红色错误行，相邻相同错误仍合并并显示「×N」；空正文的 `length` 保留截断提示，真正空回复继续不显示。新增真实 429（本地上游 + 真实 SDK + 浏览器）回归，并纳入三平台桌面 CI。SDK / pi-ai 保持 1.7.0，协议版本不变。同提交 CI 与三平台桌面打包回归通过后公开 GitHub Release，不发布 npm。[发布说明](../.github/release-notes/v2.7.1.md)

## 2.7.0 Pi 1.7 与图片设置

精确锁定原版 Pi SDK 1.7.0，新增普通聊天图片设置，完善目录重载隔离、原生输出错误及历史图片预览；同步四点加载动画和 Workspace／项目图标。协议 v70。完整本地检查后提交，要求同提交 CI 与三平台包内图片、原生工具和安装升级验证通过才公开 GitHub Release；不发布 npm。[发布说明](../.github/release-notes/v2.7.0.md)

## 2.6.1 回复恢复、SSH 交接与嵌套页面读取

继承 2.6.0，修复 #200 同源嵌套 frame 读取与跨域不可读提示、#201 SSH 自动回报误判、#202 仅思考回复的有界恢复及界面提示。协议 v68。Wiki 浏览器测试等待删除目录后的备用文档导航完成再关闭窗口。2.6.0 保持草稿。[发布说明](../.github/release-notes/v2.6.1.md)

## 2.6.0 技能读取与聊天稳定性

显示 Skill 入口读取名称，改进命令反馈与展开布局稳定性，更新浏览器回归。通过同提交 CI 与三平台桌面构建后公开 GitHub Release，不发布 npm。[发布说明](../.github/release-notes/v2.6.0.md)

## 2.5.0 全局桌面授权与统一 Tool Card

桌面控制全局默认动态覆盖未显式选择的已有和新普通会话，显式选择仍优先；内置浏览器增加服务级全局授权，普通 Desktop 会话在后台可读、查找和导航，视觉输入与确认仍要求真实可见面板。Wiki、SSH 和其他 Web 客户端保持隔离。命令行统一六态执行灯；Read、Edit、Write、Shell 展开内容统一 Tool Card 的结构、标题栏底色与操作区，浏览器页面快照改为带成功标识的完整圆角卡片，保留只读、diff、原始输出和悬挂缩进。同提交 CI 与三平台桌面打包回归通过后公开 GitHub Release，不发布 npm。[发布说明](../.github/release-notes/v2.5.0.md)

## 2.4.3 知识工具状态行与侧栏精修

知识读取、调查与写入工具统一收敛为 Thinking 同款单行状态，不再在时间线展示参数与输出；写入确认和证据预览保持不变。侧栏在 Logo 不变的前提下强化项目／会话层级，收敛分隔线、选中态与搜索边框，并覆盖深色和移动抽屉。同提交 CI 与三平台桌面打包回归通过后公开 GitHub Release，不发布 npm。[发布说明](../.github/release-notes/v2.4.3.md)

## 2.4.2 后台监控提醒、设置恢复与桌面控制

继承未公开的 2.4.0 和 2.4.1 全部改动。后台 Bash 明确持续监控、GitHub Actions `gh run watch --exit-status` 和通知承诺契约；保留设置文件损坏时的内置扩展清单、桌面控制默认开启与工具卡片精简。同提交 CI 与三平台桌面打包回归通过后公开 GitHub Release，不发布 npm。[发布说明](../.github/release-notes/v2.4.2.md)

## 2.4.1 设置文件损坏时保留内置扩展清单

修复 2.4.0 引入的问题：`document-extensions.json` 无法解析时整个内置扩展清单请求失败，桌面控制项从列表消失。改为在受影响条目上报错，清单照常返回。发布 GitHub 三平台桌面 Release，不发布 npm。[发布说明](../.github/release-notes/v2.4.1.md)

## 2.4.0 桌面控制默认开启与工具卡片精简

「新会话默认开启」成为服务全局设置且默认开启，新建对话自动获得桌面控制授权（仅回环地址，可逐会话关闭）；修复清单先于扩展工厂读取授权导致默认值不生效。读取行按钮改为图标，Edit/Write 行内 diff 去掉重复文件行。发布 GitHub 三平台桌面 Release，不发布 npm。[发布说明](../.github/release-notes/v2.4.0.md)

## 2.3.2 工具卡片与输入修复

修复 #196–#199，读取独立于命令分组并简化预览。发布 GitHub 三平台桌面 Release。[发布说明](../.github/release-notes/v2.3.2.md)

## 2.3.1 Windows 工作区终端

包含 2.3.0 的终端、Skills 与界面更新。Windows 原生终端验证发现 8.3 短路径和长路径可能指向同一工作区，创建终端时现按同一真实目录校验。2.3.0 保留为草稿。[中英双语发布说明](../.github/release-notes/v2.3.1.md)

## 2.3.0 终端工作区化与 Skills 契约

终端改为归属项目工作区（`TerminalRegistry`），删除对话不再终止进程；移除 Workspace 图谱，跨仓查证统一为 `/ask` 并行调查与源码搜索；grilling 增加 Question Budget，learn 增加 Knowledge Quality status 契约；包含读取预览重排与顶栏导航改进。SDK / pi-ai 保持 1.6.0。本次发布 GitHub 三平台桌面 Release，不发布 npm。[中英双语发布说明](../.github/release-notes/v2.3.0.md)

## 2.2.0 Workspace 图谱

主窗口新增「图谱」，可构建、浏览和更新 Workspace 索引，查看 TypeScript 跨仓关系的两端源码。普通聊天新增 `/build-graph`、`/update-graph` 和显式的 `/ask --graph` 查询。[中英双语发布说明](../.github/release-notes/v2.2.0.md)

## 2.1.0 知识学习与问答

普通聊天新增 `/learn` 和 `/ask`。学习条目逐篇确认后写入，跨仓回答按步骤引用源码。历史对话可以重新打开仍有效的证据。WebSocket 协议升至 v66。[中英双语发布说明](../.github/release-notes/v2.1.0.md)

Version 2.1.0 adds `/learn` and `/ask` to regular chats. Users review each knowledge edit before saving. Cross-repository answers link individual steps to source lines, and valid citations can be reopened from chat history. The WebSocket protocol is now v66.

## 1.37.0：内置浏览器视觉操作

桌面浏览器支持页内查找、多标签查阅、截图交互与操作确认，同时更新聊天排版和浏览器起始页。发布说明见 `.github/release-notes/v1.37.0.md`。

## 1.36.0：后台命令与桌面内置浏览器

普通本地会话支持后台 Bash，桌面版集成右栏浏览器，Trace 时间线展示后台执行区间。三平台桌面发布说明见 `.github/release-notes/v1.36.0.md`。

## 1.35.4：对话阅读与执行反馈

主聊天正文与输入框在宽屏和全屏下保持 840px 居中阅读列；命令组使用终端图标与中性运行反馈，Shell 详情保留完整原始命令和输出；流式思考显示「用时 N 秒」与可选可读摘要，非工具静默间隙统一为极简 Thinking。SDK / pi-ai 保持 1.5.2，协议 v63 不变；同提交 CI 和三平台桌面打包回归通过后公开 GitHub Release，不发布 npm。说明见 `.github/release-notes/v1.35.4.md`。

## 1.35.3：执行 Trace、命令反馈与测试可靠性

整合最新 develop 的 notebooks、内置 Python 内核与本地控制工具，加入持久化执行 Trace 和安全导出、原生平台字体恢复，移除内置 Workspace 子代理。长命令显示静默／断线／结束状态，移除会重新执行命令的终端入口。冒烟跑器增加进度、互斥和超时清理，隔离宿主模型凭据并修复过时／竞态浏览器断言。SDK / pi-ai 保持 1.5.2，协议 v63；同提交 CI 和三平台桌面打包回归通过后公开 GitHub Release，不发布 npm。

## 1.34.4：恢复 v1.34.1 的 Mac 桌面视觉基准

恢复 Mac 正文字体和首页斜体，Playground 内置 Sarasa 中文字体。Windows／Linux 窗口控件恢复到右上角。聊天支持 Ctrl+Enter 换行，Mermaid 大图兼容 HTML 换行。新增内置 Design First 技能和 `/design` 命令。协议 v60。详见 `.github/release-notes/v1.34.4.md`。

## 1.34.3：Windows 与 macOS 字体、窗口外壳统一

界面与聊天正文改用完全内置的字体链：UI SC 覆盖 GB2312 一二级汉字与符号区，新增 UI Symbols（单色符号、带重音拉丁、希腊／西里尔）与 PI Emoji（Noto Color Emoji）；移除按平台取字形的 Chinese Quote 与未打包的 Sarasa／Menlo 优先栈，终端与 Playground 共用同一顺序。Windows/Linux 采用 macOS 的灰度无 hinting 栅格化，并把无边框窗口换成左侧红绿灯（12px 圆点、20px 命中区、焦点显示字形），删除右侧 132／144px 预留。字体构建改为可复现（固定时间戳、排序子集输入），manifest 记录真实 cmap，UI Symbols 记录上游 URL 与 SHA-256 并随包附带四份 OFL 通知。渲染回归新增“任何界面字符都不得回退系统字体”断言。SDK / pi-ai 1.5.2、协议 v59 不变；同提交 CI 与三平台桌面验证通过后公开 GitHub Release，不发布 npm。说明见 `.github/release-notes/v1.34.3.md`。

## 1.34.2：字体恢复与输出额度配置

恢复 UI SC 优先的界面字体及各编辑器／终端原字体，保留浅色配色、侧栏和终端恢复修复；ACP 委派工具改为默认折叠的无边框状态行。新增 `PI_MAX_TOKENS`，默认 128000，覆盖来源模型声明并受上下文窗口限制，保留内部显式请求额度和旧环境变量兼容。SDK / pi-ai 1.5.2、协议 v58 不变；同提交 CI 和三平台桌面验证通过后公开 GitHub Release，不发布 npm。

## 1.33.2：平台中文回退排版验证

继承 1.33.1，跨平台对照允许原生苹方与 UI SC 的中文字宽在 3% 内变化，英文保留 1px 阈值，控件尺寸／字号／颜色与行数仍严格比较。通用标题夹具避开两种字体的换行临界点。1.33.0／1.33.1 保持草稿；本版通过同提交 CI 与三平台桌面检查后公开，不发布 npm。

## 1.33.1：桌面字体验证修正

继承 1.33.0 的全部界面与终端更新，macOS 字体回归使用稳定的 PostScript 名称识别苹方，兼容系统返回的本地化 family 名称。1.33.0 保持草稿；本版通过同提交 CI 与三平台桌面检查后公开，不发布 npm。

## 1.33.0：终端体验与全界面字体统一

浅色终端改用白底配色并提高弱文本对比度，修复隐藏终端按错误尺寸恢复输出的问题；精简项目终端列表与重命名操作，移除命令区。普通界面、终端、SSH 与编辑器统一字体来源。SDK / pi-ai 1.5.2、协议 v58 不变；同提交 CI 与三平台桌面验证通过后公开 GitHub Release，不发布 npm。

## 1.32.1：会话删除修复

修复已退出终端阻止删除会话的问题，区分后台任务与活动终端提示。通过同提交 CI 与三平台桌面回归后公开 GitHub Release，不发布 npm。

## 1.32.0：对话跟随、读取行式与终端体验

发布当前全部本地改动：对话贴底跟随改为只认手势与显式跳转（流式与异步撑高持续跟到最新，自己上翻／跳转／搜索后不再被拉回）；读取结果改为与命令行同款的单行行式（正文预览 10 行、连续读取合并、未执行显示 `−`）；编辑／写入内联 diff 预览 12 行、技能卡默认收起；终端 tab 双击／F2 行内重命名，协议升至 v58；剪贴板只有图片时向 PTY 透传 Ctrl+V，codex / Claude Code 可像原生终端那样贴图。SDK / pi-ai 保持 1.5.2。按同一提交 CI 与三平台桌面打包回归通过后公开 GitHub Release，不发布 npm。详见 `.github/release-notes/v1.32.0.md`。

## 1.31.0：知识库与终端体验更新

发布当前全部本地改动：终端侧栏 Workspace／项目／命令重排与终端输出恢复；知识库目录操作、最近改动和助手界面优化；模型来源凭据优先级、失效模型恢复及旧对话显示修复。协议升至 v57，SDK / pi-ai 保持 1.5.2。按同提交 CI 与三平台桌面打包回归通过后公开 GitHub Release，不发布 npm。详见 `.github/release-notes/v1.31.0.md`。

## 1.30.1：桌面发布回归修复

继承 1.30.0 的 Playground 编辑体验与界面排版更新。1.30.0 因旧桌面工具栏测试仍定位已移除的任务进度按钮而保持草稿；本版将测试改为右栏任务页签，并修复 Windows Pi CLI 浏览器测试的增量快照夹具。SDK / pi-ai 1.5.2、协议 v56 不变；同提交 CI 与三平台打包回归通过后公开 GitHub Release，不发布 npm。详见 `.github/release-notes/v1.30.1.md`。

## 1.30.0：Playground 编辑体验与界面排版

新增代码缩略图、优化补全与函数选择菜单，精简 Playground／知识库助手模型入口、上下文用量浮层及聊天冗余状态，统一界面字号。SDK / pi-ai 1.5.2、协议 v56 不变；同提交 CI 与三平台桌面回归通过后公开 GitHub Release，不发布 npm。详见 `.github/release-notes/v1.30.0.md`。

## 1.29.2：运行状态与 Playground 精简

压缩与子代理改用 Thinking 风格的无边框状态行和绿色呼吸灯，保留取消、错误与任务详情。Playground 顶栏只保留运行／停止，隐藏正常保存文字，助手页签更名为带对话图标的 AI助手。SDK / pi-ai 1.5.2、协议 v56 不变；同提交 CI 和三平台桌面回归通过后公开 GitHub Release，不发布 npm。

## 1.29.1：Playground 模型与问答界面修复

修复模型未就绪时误报上下文超限，接入共用模型来源同步；Playground 问 pi 与知识库共用消息、下拉菜单和输入框样式，补齐思考折叠与滚动跟随。SDK / pi-ai 保持 1.5.2，协议 v56 不变。本版发布 GitHub 三平台桌面 Release，同提交 CI 与打包回归通过后公开，不发布 npm。

## 1.29.0：Playground 助手与账号登录体验

发布当前全部改动，包含 Playground 独立聊天、修复建议、草稿版本校验和 ChatGPT / Kimi 原生账号入口。SDK / pi-ai 保持 1.5.2，协议 v56。继承 v1.28.5 的桌面修复；同提交 CI 和三平台打包回归通过后公开。

## 1.28.5：Windows CI 随机端口修复

继承 1.28.4 已通过的三平台构建与 Mac／Windows 排版对照。修复 Windows CI 测试随机抽到系统保留的动态端口（49152 起）而返回 EACCES：测试默认端口改为 20000～47999，保留仅占用冲突重试及精确进程清理。1.28.4 因同提交 CI 失败保持草稿；本版重新完成 CI 与三平台桌面发布后公开。SDK / pi-ai 1.5.2、协议 v54 不变，不发布 npm。

## 1.28.4：桌面排版对照回归修复

继承 1.28.3 的聊天滚动、Wiki 聚焦与字体对齐改动。Mac／Windows 实机测量发现同一字体的字形像素高度相差约 3px，改为比较 CSS 盒尺寸、换行数量与文字宽度；插入菜单和 Wiki 搜索输入固定行高，消除实际控件高度差。1.28.3 保持未公开草稿；本版重新通过三平台构建与对照后公开。SDK / pi-ai 1.5.2、协议 v54 不变，不发布 npm。

## 1.28.3：聊天滚动与桌面排版对齐

修复生成期间向上滚动后视口被拉回底部的问题，移除 Wiki 富文本正文聚焦时的整块蓝框；旧插入菜单、Wiki 与设置控件统一使用主界面字体，以 Mac Desktop 为视觉基准。三平台桌面构建通过后增加 Mac／Windows 排版数据对照门禁，再公开 GitHub Release。SDK / pi-ai 1.5.2、协议 v54 不变，本次不发布 npm。

## 1.28.2：流式布局修复与历史入口清理

修复首段增量缺少助手角色造成的瞬间空白，完整移除失效目录历史恢复入口与协议，保留历史文件和普通会话历史。包含统一运行指示与终端语义配色。协议 v54，SDK / pi-ai 1.5.2 不变。GitHub 三平台桌面 Release 通过同提交 CI 和打包回归后公开。

## 1.28.1：精简历史恢复入口

没有可恢复会话时隐藏整个侧栏恢复区，仅在有记录时显示默认折叠的「恢复历史会话」。连接就绪或切换上下文时检查一次，保留继续、复制和取消功能。GitHub 三平台桌面 Release，同提交 CI 和打包回归通过后公开。

## 1.28.0：Pi 1.5.2 与原生能力接入

发布全部本地改动：失效目录会话恢复、全局缓存预热与费用、模型兼容选项、扩展更新摘要、新语言高亮及命令分组修复。SDK / pi-ai 精确锁定 1.5.2，协议 v53。GitHub 三平台桌面 Release，同提交 CI 与打包回归通过后公开。说明见 `.github/release-notes/v1.28.0.md`。

## 1.27.0：工具输出与改动查看体验更新

发布全部本地改动：命令输出格式化、图片预览精简、共用差异视图、SCM 文件搜索与旧计划记录清理。SDK / pi-ai 1.5.0、协议 v52 不变。GitHub 三平台桌面 Release，同提交 CI 与打包回归通过后公开。说明见 `.github/release-notes/v1.27.0.md`。

## 1.26.0：Playground 参数与界面优化

优化工作台布局、签名自动跟随、按类型生成参数默认值及具体参数错误提示。保留 JSON 参数输入契约。GitHub 三平台桌面 Release，同提交 CI 与打包回归通过后公开。说明见 `.github/release-notes/v1.26.0.md`。

## 1.25.2：内置扩展回归契约修正

继承 1.25.1 全部改动，Pi CLI 界面测试按移除 plan 后的五项内置扩展校验。本地 CLI 中英文、SCM 与真实 macOS Electron 渲染验证通过；1.25.0 和 1.25.1 保持草稿，本版本重新验证后公开。

## 1.25.1：发布回归修复

继承 1.25.0 全部改动，修复取消历史折叠后残留分支跳过消息的问题，更新桌面工具栏与历史展开回归。1.25.0 保持未公开草稿；本版本重新执行同提交 CI 和三平台打包验证后公开。

## 1.25.0：文档编辑与 Playground 更新

发布全部本地改动及 v1.24.0 后已有提交：格式刷、表格操作、Mermaid 折叠、共用阅读画布、原生计划移除、Playground 编辑器和单组参数／输出面板、静态缓存与加载失败恢复。SDK / pi-ai 1.5.0、协议 v52 不变。GitHub 三平台桌面 Release，CI 与安装升级验证通过后公开。说明见 `.github/release-notes/v1.25.0.md`。

## 1.24.0：运行状态统一与阅读节奏修正

发布当前全部本地改动：进行中指示统一为绿色（新增 `--progress-text` 令牌，覆盖命令运行灯、转圈计时、任务面板、计划步骤与左栏运行点），bash 卡片头部改为呼吸动画；失败的 bash 调用不再进入对话记录（渲染前过滤，分组计数与统计随之一致）；折叠摘要行、编辑卡片与命令行末尾的展开箭头改为紧贴内容；编辑／写入卡片改用代码块的容器设计（1px 边框、`--r-md` 圆角、32px 头部栏）；时间分隔行上下留白 55px→38px，段间距统一到 10px；展开的命令完整换行显示、头部由 30px 空转行高收到 24px。修复编辑卡片读取 `file_path` 丢失文件名、工作区内路径改为相对显示、中文正文行高按内容判定为 1.68、折叠历史重复打印轮次身份。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.24.0.md`。

## 1.23.0：粘贴格式识别与手写折叠块修复

粘贴进富文本编辑器的文本先判断源格式（标准 Markdown 块级语法、带显式定界符的 LaTeX）再决定转换哪些节点，认不出的按纯文本原样落地，不读剪贴板 `text/html`、不做猜测。修复手写 `<details>` 在 AST 中被视为 opener／正文／closer 三个兄弟节点而遭切块撕碎的问题：`rich-disclosure.ts` 按源文本配对标签合并为单一可编辑片段，`prefix + raw + suffix` 逐字节还原源文件，保存时剥掉编辑器补写的 `data-rich-collapse`，不静默改写作者原文；未配对标签仍按单节点降级。多行 `<figure data-rich-card>`／`div[data-rich-format]` 碎裂为已知缺口。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.23.0.md`。

## 1.22.3：无边框命令行与消息节奏修正

对话过程中的工具执行与文件改动改为无边框行，点行内展开细节：已结束的工具组不再有卡片与头部，编辑／写入改为一行并在点开时显示 diff，失败不再重复「N failed」胶囊与「Completed」。修复消息间距过大（同一轮内 padding 叠 margin 加残留 `!important`，出现 21～36px 空档）、回复正文比头部低 12px、顶栏把工具调用数当计划步数（#150）、问题卡片正文推荐与逐行选项不识别（#149）、Pi CLI 检测被工作区校验门控导致「检测失败」（#151）。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.22.3.md`。

## 1.22.2：macOS 桌面版终端 PATH 修复

修复 macOS 桌面版从 Dock／Spotlight／访达启动后，内置终端里 `npm`／`node`／`git` 报 `command not found`。GUI 启动不经过登录 shell，`~/.zprofile` 的 `brew shellenv` 不执行，服务继承的 PATH 只剩系统目录。启动时追加 `/opt/homebrew/{bin,sbin}`、`/usr/local/{bin,sbin}`，追加不前置、不重复、不存在跳过；nvm／volta 等版本管理器不猜。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.22.2.md`。

## 1.22.0：知识库数学公式与 Claude 图片输入

新增知识库 LaTeX 行内／独立公式、本地渲染、插入与源码编辑，保存保留 Markdown；修复 #165 Claude Code 来源模型图片能力缺失，保留本地独立配置覆盖。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.22.0.md`。

## 1.21.1：代码工作台发布回归修正

继承 1.21.0 全部改动，知识库后台预览隔离测试改用普通文本，代码文件独立弹窗由专项浏览器回归覆盖。v1.21.0 因旧测试入口不兼容保持未公开草稿，不改写标签。仅发布 GitHub 三平台桌面 Release，重新通过同提交 CI 和打包升级验证后公开。说明见 `.github/release-notes/v1.21.1.md`。

## 1.21.0：代码工作台与子代理容错

发布全部本地改动：代码文件独立深色工作台、目录与最近文件切换、深色增删配色；修复 #164 单次模型请求中断导致子代理整体失败，保留部分调查结果；修复 `/new` 成功后输入框命令残留。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、三平台打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.21.0.md`。

## 1.20.0：数据库工作台与旧版 GaussDB 目录兼容

修复 #161、#162、#163：连接成功居中提示、精简连接操作、SQL Schema／表名补全与表目录展示；目录查询移除 pg_matviews 依赖，加载失败提供明确错误和重试。仅发布 GitHub 三平台桌面 Release，同提交 CI、打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.20.0.md`。

## 1.19.3：本地 JDBC 配置与 DataGrip 解析修复

修复 #160：支持 driver-class 属性、本地 library 与 artifact 元数据并存；配置入口默认展示本地 jar 与类名，支持保存并测试以及自动读取失败后手动修复。仅发布 GitHub 桌面 Release，同提交 CI、三平台打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.19.3.md`。

## 1.19.2：GaussDB JDBC 自动匹配与恢复

修复 #159：唯一驱动自动匹配、歧义选择与目录记忆、认证错误一键配置并重试、首次执行确认、驱动移除及 Java 缺失前置提示。仅发布 GitHub 桌面 Release；同提交 CI、三平台打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.19.2.md`。

## 1.19.1：JDBC 手动配置与错误提示

修复 #158，支持按 DataGrip 来源连接指定本地 jar 和 Driver 类，细分文件错误，清除切换连接后的旧操作提示并刷新导入后的来源状态。包含 Vercel 静态构建修复。仅发布 GitHub 桌面 Release；同提交 CI、三平台打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.19.1.md`。

## 1.19.0：DataGrip 本地 GaussDB JDBC

引用同机 DataGrip 驱动，增加按连接映射、来源变化复测及独立 Java 只读执行。保留 MySQL/PostgreSQL；不分发厂商 jar 或 Java。实际 Windows 厂商驱动与 GaussDB 仍需实机验收。仅发布 GitHub 桌面 Release；同提交 CI、三平台打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.19.0.md`。

## 1.18.4：搜索交互与失败恢复

包含 PR #157：全局搜索隔离旧查询与迟到结果，修正键盘焦点与滚动导航，保留输入法组合输入；会话搜索支持从当前选区填充，代码搜索支持 Shift+Tab 离开输入框及失败后手动重试。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.18.4.md`。

## 1.18.3：数据库同步提示与认证错误分类

修复 #155，不支持驱动改为默认折叠的信息行；修复 #156，识别 PostgreSQL 认证协议不兼容并区分认证、网络和 TLS 错误，保留脱敏。未新增 GaussDB/openGauss 驱动兼容能力。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、三平台打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.18.3.md`。

## 1.18.2：数据库来源错误提示修复

修复 #153：DataGrip / DBeaver 不支持的驱动、无效 URL 和隧道配置等具体错误不再被 Missing host 覆盖；仅缺少主机时仍保留校验。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、三平台打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.18.2.md`。

## 1.18.1：数据库发现与命令重试状态修复

修复 #152，读取 DataGrip 最近项目发现非默认位置的连接；补充 DBeaver 工作区历史与环境变量路径发现。相同命令重试成功后显示成功，未解决的失败保留失败状态。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、三平台打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.18.1.md`。

## 1.18.0：数据库与节点自动发现

数据库打开时自动发现 DataGrip / DBeaver，打开期间持续同步并保留密码、草稿和删除选择；节点自动接入 Xshell / SSH config，沿用后台同步、暂停及认证身份校验。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、三平台打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.18.0.md`。

## 1.17.1：子代理恢复与任务状态修复

修复子代理完整任务重试、列表与详情终态同步、详情丢包及重连恢复、模型输出截断判定、排队与执行预算隔离、派生会话只读记录追溯及多来源覆盖统计；改进任务侧栏状态、空状态和记录展开。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、三平台打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.17.1.md`。

## 1.17.0：设置页优化与 SCM 工作树

Extensions 与技能页采用卡片布局，移除代码运行和更新设置页，保留运行能力及后台检查。修复 #150，切换、推送、拉取在 SCM 内反馈；新增 #151 工作树清单，修复并发状态响应与分支选择刷新竞态。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、macOS／Windows SCM 回归及三平台安装升级验证通过后公开。说明见 `.github/release-notes/v1.17.0.md`。

## 1.16.0：Pi CLI 检测与安装引导

Extensions 页检测独立 Pi CLI、Node.js 与 npm，缺少 Pi 时提供最新版安装入口，在可见终端执行并避免重复启动。补齐依赖、权限、网络及 PATH 提示，CLI 安装不升级内置 SDK。SDK / pi-ai 1.5.0、协议 v52 不变。仅发布 GitHub 三平台桌面 Release；同提交 CI、macOS／Windows 专项回归和三平台安装升级验证通过后公开。说明见 `.github/release-notes/v1.16.0.md`。

## 1.15.2：计划、回答卡片与外部文件预览修复

修复 #147 创建计划省略标题时报错、#148 冒号选项在回答卡片中丢失、#149 工作区外路径的面包屑与无效预览。SDK / pi-ai 1.5.0、协议 v52 保持不变。仅发布 GitHub 三平台桌面 Release；同提交 CI、三平台打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.15.2.md`。

## 1.15.1：Windows 发布测试入口修复

继承 1.15.0 全部改动，扩展目录桌面测试固定视口、等待连接就绪并只点击可见设置入口。v1.15.0 因 Windows 测试误选隐藏按钮保持未公开草稿，不改写标签。以 1.15.1 重新执行同提交 CI、三平台打包和升级验证；仅发布 GitHub 桌面 Release。说明见 `.github/release-notes/v1.15.1.md`。

## 1.15.0：Codemode 执行记录与聊天体验改进

发布当前全部本地改动：Codemode 当前请求执行记录与压缩／重连恢复、本地扩展目录与依赖检测、回答选项解析、桌面顶栏拖动和英文执行状态；简化输入框，默认插话并移除手动思考入口，遵循原生模型配置。SDK / pi-ai 保持 1.5.0，协议升级 v52。仅发布 GitHub 三平台桌面 Release，同提交 CI、打包及安装升级验证通过后公开。说明见 `.github/release-notes/v1.15.0.md`。

## 1.14.4：默认输出下限提高至 65536

所有聊天模型默认输出下限提高至 65536，保留更高额度并受上下文窗口约束；修复原生模型补全上下文窗口后的有效额度比较，保留等价模型身份。环境变量仍可覆盖或关闭。SDK / pi-ai 1.5.0、协议 v51 不变。仅发布 GitHub 三平台桌面 Release。说明见 `.github/release-notes/v1.14.4.md`。

## 1.14.3：所有聊天模型统一输出下限

将默认 16384 输出下限扩展至 SDK 内置、Pi 原生配置和本地独立模型，保留更高额度并受已知上下文窗口约束。模型读取、路由、请求及重载后统一生效；不改写源配置或 SDK，显式单次调用预算仍优先。SDK / pi-ai 1.5.0、协议 v51 不变。仅发布 GitHub 三平台桌面 Release。说明见 `.github/release-notes/v1.14.3.md`。

## 1.14.2：输出截断恢复与输入快捷键修复

修复输出额度耗尽时误报完成、截断提示被过程组吞并及空回复被隐藏的问题。外部同步模型默认应用 16384 输出下限，可通过 `PI_MAX_TOKENS_FLOOR=0` 关闭；无正文截断优先引导调整额度，保留部分正文的手动继续入口。修复命令菜单中的 Shift+Enter 换行并补齐中英文输入提示。SDK / pi-ai 1.5.0、协议 v51 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、打包、升级回归与附件核对通过后公开。说明见 `.github/release-notes/v1.14.2.md`。

## 1.14.1：Claude Code 长上下文模型解析修复

修复 Claude Code 模型名末尾 `[1m]` 被当作模型 ID 的问题：解析为 1,000,000 token 上下文，支持显式别名映射和默认模型环境变量。SDK / pi-ai 1.5.0、协议 v51 不变。仅发布 GitHub 三平台桌面 Release；同提交 CI、打包与升级验证及附件核对通过后公开。说明见 `.github/release-notes/v1.14.1.md`。

## 1.14.0：多 Agent 模型同步与会话归属修复

自动导入 Pi、Claude Code、Codex 和 OpenCode 的用户级 API 模型配置，支持严格去重、能力补全、单项错误隔离及本地独立编辑；修复切换项目后新建会话误复用其他项目空白会话的问题，并更新当前会话标题展示。SDK / pi-ai 保持 1.5.0，协议升至 v51。仅发布 GitHub 三平台桌面 Release；同提交 CI、打包与升级验证及附件核对通过后公开。说明见 `.github/release-notes/v1.14.0.md`。

## 1.13.2：自动缩进与 Windows 顶栏修复

修复 #141 块头后首条简单语句缺少缩进时的自动缩进失败，以及 #142 展开侧栏时 Windows 顶栏拥挤。SDK / pi-ai 1.5.0、协议 v50 不变。仅发布 GitHub 三平台桌面 Release；同提交 CI、打包与升级验证及附件核对通过后公开。说明见 `.github/release-notes/v1.13.2.md`。

## 1.13.1：统一桌面字体

界面与文档优先使用内置 UI SC，统一 Windows／macOS 字号和文字颜色，并增加真实 Electron 的跨平台字体及 Windows 100%／125%／150% 缩放回归。SDK / pi-ai 1.5.0、协议 v50 保持不变。仅发布 GitHub 三平台桌面 Release；同提交 CI、打包与升级验证及附件核对通过后公开。说明见 `.github/release-notes/v1.13.1.md`。

## 1.13.0：聊天与导航体验优化

发布当前本地界面改动：精简命令和计划卡、改善子代理状态与最终选择题、调整 Workspace 与顶栏、按类型着色文件图标，并简化 Python 函数用例。SDK / pi-ai 保持 1.5.0，协议 v50 不变。仅发布 GitHub 三平台桌面 Release，同提交 CI、打包与升级验证及附件核对通过后公开。说明见 `.github/release-notes/v1.13.0.md`。

## 1.12.0：Pi 1.5 与登录、聊天状态改进

升级 SDK / pi-ai 到 1.5.0、undici 到 8.12.3，协议 v50；补齐设备码确认复制／打开与扩展安装失败通知，修复文本回复后任务尚未结束的等待提示、单个编号问题和选项引用解析，并调整任务与 Git 改动标记。发布当前本地改动，仅发布 GitHub 三平台桌面 Release；同提交 CI、打包与升级回归、附件检查通过后公开。说明见 `.github/release-notes/v1.12.0.md`。

## 1.11.1：桌面渲染验证兼容新文件栏

继承 1.11.0 全部功能，更新真实 Electron 渲染测试：先展开隐藏目录，再校验新文件页签中的字体与滚动条。v1.11.0 因旧测试入口失败保留为未公开草稿，不改写标签；1.11.1 重新执行同提交 CI、三平台打包与升级验证后公开。仅发布 GitHub 桌面 Release。说明见 `.github/release-notes/v1.11.1.md`。

## 1.11.0：子代理任务面板与聊天体验升级

发布当前全部本地改动：任务式多来源子代理、独立停止与持久化执行抽屉，聊天回答／命令汇总、工具卡片和 Python 编辑改进；修复 #140 提示重叠。#139 尚未复现，不标记修复。版本同步为 1.11.0，SDK / pi-ai 1.4.0、协议 v49。仅发布 GitHub 三平台桌面 Release，同提交 CI、三平台打包回归及附件检查通过后公开。说明见 `.github/release-notes/v1.11.0.md`。

## 1.10.0：Python 编辑工具一键安装

新增 Jedi / Black 一键安装、安装状态与失败重试，工具保存在应用数据目录，安装成功自动刷新语言服务；恢复原头像与等待圆点，清理动态表情组件及素材。版本同步为 1.10.0，SDK / pi-ai 1.4.0、协议 v47 不变。仅发布 GitHub 三平台桌面 Release，同一提交 CI、三平台打包回归及附件检查通过后公开。说明见 `.github/release-notes/v1.10.0.md`。

## 1.9.1：修复桌面发布依赖检查

v1.9.0 三平台构建因打包测试残留 Java 插件的 `web-tree-sitter` 断言而失败，未公开。移除废弃依赖断言，保留产物内依赖归属检查，并使用包内 Electron 实际运行 Python 函数发现。以新标签 v1.9.1 重新执行同提交 CI 和三平台发布验证，不改写原标签。说明见 `.github/release-notes/v1.9.1.md`。

## 1.9.0：Python Playground 与 Workspace 协作

发布全部本地改动：Playground 从 Java 切换至 Python，加入脚本／函数用例、注释按钮及可选 Jedi／Black；Workspace 研究按代码仓与知识库分配子代理并支持分批覆盖。版本同步为 1.9.0，SDK / pi-ai 1.4.0、协议 v47 不变。仅发布 GitHub 三平台桌面 Release，同一提交 CI、三平台打包回归及附件检查通过后公开。说明见 `.github/release-notes/v1.9.0.md`。

## 1.8.0：Workspace 子代理与 SSH 工作台改进

发布全部本地改动：内置只读子代理按问题需要协作读取 Workspace 代码仓和知识库，提供文件证据、结构化报告与执行状态；改进 Xshell 7 凭据复用、私钥选择、SSH 命令确认与终端输入。修复 Workspace 归属、结果证据预算、Codemode 工具契约与测试端口隔离。版本同步为 1.8.0，SDK / pi-ai 保持 1.4.0，协议升级为 v47。仅发布 GitHub 三平台桌面 Release，同一提交 CI、三平台打包回归及附件检查通过后公开。说明见 `.github/release-notes/v1.8.0.md`。

## 1.7.2：终端、Git 刷新与编辑体验修复

发布全部本地改动：修复 #129–#133，并优化主聊天布局、触屏与对比度、代码块选择和加粗裸链接。版本同步为 1.7.2；SDK / pi-ai 1.4.0、协议 v45 不变。仅发布 GitHub 三平台桌面 Release，同一提交 CI、三平台打包回归及附件检查通过后公开。说明见 `.github/release-notes/v1.7.2.md`。

## 1.7.1：文档同步、复制与编辑体验修复

修复问 pi 修改当前文档后的自动展示和旧版本保存冲突；统一跨窗口剪贴板与失败反馈，代码块使用自动语言识别，支持点击代码块／表格外边框整块选择，调整表格宽度和默认对齐，发送成功的跨会话提示自动消失。SDK / pi-ai 1.4.0、协议 v45 不变；仅发布 GitHub 三平台桌面 Release。说明见 `.github/release-notes/v1.7.1.md`。

## 1.7.0：节点工作台与 macOS 全屏关闭

节点页统一 SSH / Xshell 双入口，加入来源预览与勾选导入、持久化选择同步，并精简连接工作台；修复顶栏节点裁切与 macOS 全屏关闭到托盘留下黑色空间。版本同步为 1.7.0，SDK / pi-ai 1.4.0、协议 v45 不变。本次仅发布 GitHub 三平台桌面 Release；同一提交 CI、三平台构建和附件检查通过后公开。说明见 `.github/release-notes/v1.7.0.md`。

## 1.6.0：知识库与 Java 语言服务

新增本地文件夹知识库、单文件弹窗与主聊天引用，精简顶栏和步骤展示，移除后台任务；Playground 接入外部 JDT LS、Tab 补全和保存格式化，并在未保存配置且检测到 JDK 时默认开启运行。保留用户关闭和环境锁。协议 v45，SDK / pi-ai 1.4.0。桌面安装包不内置 JDK/JDT LS；安装说明见 `architecture-playground.md`。

本次仅发布 GitHub 桌面 Release，不发布 npm；版本说明见 `.github/release-notes/v1.6.0.md`。通过相同提交的 CI、三平台打包与安装验证后公开。

## 1.5.1 Playground 与桌面窗口修复

处理 #126–#128：移除持续思考时长提示，支持非 private Java 方法测试及格式化，补齐小窗口顶栏拖动区域。版本同步为 1.5.1，SDK / pi-ai 保持 1.4.0、协议 v44 不变。本次仅发布 GitHub 三平台桌面 Release；同一提交 CI、打包回归及附件检查通过后公开。说明见 `.github/release-notes/v1.5.1.md`。

## 1.5.0 原生 SDK 升级与可靠会话操作

发布当前全部改动：SDK / pi-ai 精确锁定 1.4.0，普通聊天与 Wiki 共用持久化发送回执，Wiki 切换／发送／关闭集中协调；集中 Playground 草稿保存时序和服务端 Wiki 对话生命周期，并修复桌面 Wiki 助手全屏继承与阅读布局。应用版本同步为 1.5.0，协议 v44。此次发布 GitHub 三平台桌面 Release，不发布 npm；同一提交 CI、三平台打包回归及附件核对通过后公开。说明见 `.github/release-notes/v1.5.0.md`。

## 1.4.1 错误展示与 Wiki 界面修复

处理 #121–#125：保留被原生上下文恢复移除的错误提示，修复 Wiki 中断确认按钮、明确新建文件入口，调整窄屏三栏与宽屏留白并移除重复折叠箭头。版本同步为 1.4.1，SDK / pi-ai 1.2.0、协议 v43 不变。本次发布 GitHub 三平台桌面 Release；同一提交 CI、三平台打包回归及附件核对通过后公开。发布说明见 `.github/release-notes/v1.4.1.md`。

## 1.4.0 Playground List 方法测试

支持 List 与嵌套 List 参数、可修改列表及返回值断言；草稿页统一为方法测试，保留旧草稿代码与用例。版本同步为 1.4.0，SDK / pi-ai 保持 1.2.0，协议 v43 不变。发布说明见 `.github/release-notes/v1.4.0.md`。

## 1.3.1 恢复 Playground 并排调试界面

按用户要求恢复 Playground 并排编辑／测试、折叠用例与内联结果、自动保存状态及主题适配；主导航与聊天界面保持原样，Wiki 宽屏居中修复保留。版本同步 1.3.1，GitHub 三平台发布；同一提交 CI 和全部打包检查通过后公开，发布说明见 `.github/release-notes/v1.3.1.md`。

## 1.3.0 Java Playground 与 Wiki 宽屏修复

发布 Java Playground 全部入口、public 方法参数注入与测试用例、草稿自动保存及 Java 编辑辅助；包含回复长度提示、测试环境隔离与 Wiki 宽屏居中修复。此前视觉重构已撤回。版本同步为 1.3.0；SDK / pi-ai 保持 1.2.0，协议 v43 不变。本次仅发布 GitHub 三平台桌面 Release，不发布 npm（npm 旧编号线高于此版本）。说明见 `.github/release-notes/v1.3.0.md`；同一提交 CI、三平台打包与附件核对通过后公开。

## 1.2.2 SSH 终端标记恢复与 Wiki 媒体预览

修复 #120：手动终端执行过替换 `PS1` 的命令（`sudo`/`su`、子 shell、source 过 rc 文件）后不可见提示符标记丢失，agent 的 `remote_command` 此后永远报「手动终端正忙」，即使 shell 空闲；现在 `execute()` 在标记缺失时先探测并重新安装标记，用户有未提交输入或全屏程序占用备用屏时跳过探测，超时不发 Ctrl+C，探测输出自行捕获不外泄。修复 #119：Wiki 目录树点击图片、PDF 或源码文件不再尝试启动按文档会话（非文档路径只切换只读预览、复用当前会话、保留项目选择、跳过中断确认），`isWikiDocumentPath` 在服务端与客户端共用；宽屏下文档／大纲组合贴近文件树，左侧留白上限 240px。版本同步为 1.2.2；SDK / pi-ai 保持 1.2.0，协议 v43 不变。本次仅发布 GitHub 三平台桌面 Release，不发布 npm（npm 上 1.3.1 高于该编号）。说明见 `.github/release-notes/v1.2.2.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.2.1 Wiki 图片放大与宽屏阅读布局

修复 #118：Wiki 正文图片点击进入全屏缩放查看器（按钮/滚轮/平移），宽屏下正文与大纲组合居中、不再隔开过宽。版本同步为 1.2.1，SDK / pi-ai 保持 1.2.0。本次仅发布 GitHub 三平台桌面 Release，不发布 npm（npm 上 1.2.1 已被旧编号线占用，若恢复 npm 发布需用高于 1.3.1 的版本）。说明见 `.github/release-notes/v1.2.1.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.2.0 小记与 Wiki 编辑工作台

发布 develop 全部本地改动：小记、Wiki 独立文档对话与浮动助手、共用富文本工具栏、主聊天布局和导航优化，以及表格选择、文末光标、终端与窗口修复。版本同步为 1.2.0，SDK / pi-ai 保持 1.2.0。本次仅发布 GitHub 三平台桌面 Release，不发布 npm。说明见 `.github/release-notes/v1.2.0.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.1.1 Windows Wiki 窗口与启动修复

修复 #113 窗口按钮与 Wiki 工具栏重叠，以及 #114 打开文档先停在普通会话页的问题。Wiki 首帧显示专用窗口壳，首次连接直接在目标目录创建内存会话，避免普通历史恢复及重复初始化。SDK 1.2.0、协议版本不变；新增字段向后兼容。本次发布 GitHub 三平台桌面 Release，不包含 npm。说明见 `.github/release-notes/v1.1.1.md`；同一提交 CI、三平台打包回归与附件核对通过后公开。

## 1.1.0 界面重设计与 Wiki 导航修复

基于 develop 发布全部本地改动：暖灰／石墨界面、分段导航、改动卡与输入框优化，Wiki 常驻目录、跨目录切换、流式链接导航及模型继承失败回退。版本同步为 1.1.0；SDK 1.2.0、协议不变。本次仅发布 GitHub 三平台桌面 Release，不包含 npm。说明见 `.github/release-notes/v1.1.0.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.0.9 Wiki 窗口壳与文档目录

基于 develop 发布：Wiki 独立窗口改为专属窗口壳（`WikiWindowShell` + `DesktopWindowControls`），不再复用主窗口顶栏/状态栏，桌面版头部自带窗口控件；Agent Chat 默认收起为「问 pi」切换并持久化；正文自动生成 h1–h3 分级可折叠目录，表格编辑新增「删除表格」，标题末尾回车另起正文；文件/搜索/最近改动入口移到 Wiki 头部。版本同步为 1.0.9；SDK 1.2.0、协议不变。本次仅发布 GitHub 三平台桌面 Release，不包含 npm 发布。说明见 `.github/release-notes/v1.0.9.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.0.8 Wiki 窗口视觉收敛与模型继承

基于 develop 发布：独立 Wiki 窗口通过 URL 契约继承打开方的模型与思考档位（`model`／`thinking`）；顶栏分支名后增加 Git 改动数胶囊徽标；Wiki 窗口顶部「对话 / Wiki 模式」改为胶囊分段控件，插入工具栏按「导航 / 标题 / 列表与插入 / 代码」分组，「编辑源码」收进胶囊按钮，文档表格改为灰底表头 + 仅行分隔线，文件树选中态与 Agent Chat 空状态、引用标签、发送键统一品牌色。版本同步为 1.0.8；SDK 1.2.0、协议不变。本次仅发布 GitHub 三平台桌面 Release，不包含 npm 发布。说明见 `.github/release-notes/v1.0.8.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.0.7 Wiki mode 与运行命令实时状态

基于 develop 发布：Wiki 从文档弹窗改为全屏工作台视图（ADR-0002），每篇文档一个临时会话（切换即删、中断需确认、退出回锚点、刷新可恢复）；运行中的命令行显示实时计时与最新输出行（#106）；原生 plan 工具 update 继承标题、结束提醒步骤归属重构（#108）。版本同步为 1.0.7；SDK 1.2.0、协议不变。本次仅发布 GitHub 三平台桌面 Release，不包含 npm 发布。说明见 `.github/release-notes/v1.0.7.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.0.6 问题卡片解析与 Windows 安装检测

基于 develop 发布：问题卡片选项支持列表式（`- A.`、`A、`、大写字母）与无括号推荐行，修复选项被并入正文只刺「推荐 + 其他」；Windows 安装/卸载前检测运行中的 pi.exe（#104），可选自动结束进程树、手动退出重检或中止，避免托盘残留进程锁文件导致 NSIS 写 Uninstall pi.exe 失败。版本同步为 1.0.6；SDK 1.2.0、协议不变。本次仅发布 GitHub 三平台桌面 Release，不包含 npm 发布。说明见 `.github/release-notes/v1.0.6.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.0.4 界面与工具修复

基于合入 #101–#103 的 develop 发布：Markdown 表格右侧空白、节点手动终端忙误报（#96）及其回归、Wiki 空行提示（#98）、H2/H3 图标与正文按钮（#99）、「全部采纳推荐」反馈与题号后缀（#100），以及原生 plan 工具对字面量字符串 `"null"` 的归一化。版本同步为 1.0.4；SDK 1.2.0、协议不变。本次仅发布 GitHub 三平台桌面 Release，不包含 npm 发布。说明见 `.github/release-notes/v1.0.4.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.0.3 OpenAI 代理与模型目录优化

发布可配置的本机 OpenAI 代理（`server/openai-proxy.ts`，同源鉴权 + 原子持久化，保存后需重启）、模型选择目录统一过滤 `openai-codex`（`server/provider-catalog.ts`）、「管理模型」弹窗搜索与布局重构，以及原生 plan 完成标准改为可选。版本同步为 1.0.3；SDK 1.2.0、协议不变。本次仅发布 GitHub 三平台桌面 Release，不包含 npm 发布。说明见 `.github/release-notes/v1.0.3.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.0.2 Wiki 当前文档上下文修复

修复 Wiki 右侧 Agent Chat 未自动引用当前文档（#95）：输入框显示当前文档 chip，切换文档时替换，发送前保存并携带最新正文；关闭 Wiki 后恢复后台文件预览上下文。版本同步为 1.0.2；SDK 1.2.0、协议不变。本次仅发布 GitHub 三平台桌面 Release，不包含 npm 发布。说明见 `.github/release-notes/v1.0.2.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.0.1 文档全屏与聊天滚动修复

基于合入 #90、#92 的 develop 发布：修复桌面版文档全屏后显示空白（#89）、macOS 全屏动画中退出卡住，以及关闭文档／数据库弹窗后聊天偶发滚到底部（同时消除 `wiki-modal-browser-test` 的 CI 偶发失败）。版本同步为 1.0.1；SDK 1.2.0、协议不变。本次发布 GitHub 三平台桌面 Release，不包含 npm 发布。说明见 `.github/release-notes/v1.0.1.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.0.0 重新发布

清空此前全部 GitHub Release 与 tag（npm 上已发布的 1.0.0–1.3.1 不动，npm 暂不发布），从 develop 重新以 v1.0.0 发布三平台桌面版。npm 不允许复用已发布的版本号，因此之后若发布 npm，需使用高于 1.3.1 的版本。因为旧 Release 已删除，桌面发布流程的「升级后数据保留」校验改为取最近一个已公开的 Release 作为旧版本；没有旧版本（首次发布）时跳过该校验，只做安装与启动校验。说明见 `.github/release-notes/v1.0.0.md`。

## 1.6.1 Workspace 列表共用

基于合入 #70 的 develop 发布：桌面版与命令行版共用 `~/.pi-web/project-workspaces.json`，首次启动一次性并入桌面版旧列表，另一进程的修改约 1 秒内推送到已打开窗口。版本同步为 1.6.1；SDK 1.0.4、协议 v43 不变。本次发布 GitHub 三平台桌面 Release，不包含 npm 发布。说明见 `.github/release-notes/v1.6.1.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.6.0 对话流、结构化回答与共享节点终端

基于最新 develop 发布 3a 对话流、4a 结构化提问和 5a 节点工作台；同时包含会话恢复、计划与扩展重载修复，以及问题卡片的「其他回答」、右栏步骤记录与打包 ripgrep 的代码／文件名搜索。版本同步为 1.6.0；SDK 保持 1.0.4，代码搜索新增流式协议消息，协议升至 v43。本次发布 GitHub 三平台桌面 Release，不包含 npm 发布。发布前修复 node-terminal-pty-test 在 Linux CI 的偶发失败：手动命令与 Ctrl+C 同瞬到达时 SIGINT 先于 fork 只命中交互 shell，sleep 跑满 20s 后 marker 才返回，测试补 100ms 等待对齐 execute-abort 路径（产品行为正确，属终端固有的 fork 竞争）。发布前另修复窄屏（≤1100px）桌面 overlay 抽屉塌缩：#67 清理时去掉 overlay 规则的 `:root` 前缀使特异性 (0,3,0) 低于 `html.pi-desktop .drawer-right.panel-drawer` 的 (0,3,1)，抽屉变 display:block、`.panel-lower` 塌到 1px 边框，点击顶栏任务进度后右栏任务面板不可见；恢复 `:root` 前缀（desktop-toolbar-test 在 Windows 打包回归中拦截）。说明见 `.github/release-notes/v1.6.0.md`；同一提交 CI、三平台打包回归及附件核对通过后公开。

## 1.5.0 安静工作台与数据库分析

完成首页 1a、文档／数据库弹窗与 Organic 界面验证后，基于最新 `origin/develop` 提交并推送，再推送 `v1.5.0` 标签触发三平台桌面发布。版本在 package.json 与 package-lock.json 同步为 1.5.0；SDK 1.0.4、协议 v42 保持不变。本次发布 GitHub Release，不包含 npm 发布。内置文档转换移除及数据库只读限制见 `.github/release-notes/v1.5.0.md`。同一提交 CI、三平台构建与打包回归和附件核对全部通过后公开。

## 1.3.1 全页面交互与布局优化

从 develop 发布本轮 UI 优化，覆盖文件树、无内层蓝框输入区、响应式工作台、弹窗焦点、媒体状态及插件错误重试。保持 SDK 1.0.4 与协议 v42。GitHub 三平台产物和同一提交 CI 通过后公开；npm 沿用网页登录验证流程。说明见 `.github/release-notes/v1.3.1.md`。

## 1.3.0 项目分组与节点聊天恢复

从 develop 发布，包含 #53 的项目分组、#54 的本机 Agent + SSH 聊天恢复和 #55 的单行历史摘要。SDK 1.0.4 不变，协议 v42。GitHub 三平台桌面附件通过检查后公开；本次不发布 npm。说明见 `.github/release-notes/v1.3.0.md`。

## 1.2.1 文档转换与桌面修复

从 develop 的 1.2.0 合入未发布改动，拆分文档转换和 OKF 知识蒸馏，增加 CHM、证据包与本地上下文评测。修复扩展 worker 生命周期及重复刷新、Windows 字体与布局、SSH/Agent 双栏、Wiki 模型选择（#46–#50）。SDK 1.0.4、协议 v41 不变。`verify-rendering.yml` 验证实际 Windows 100%/125% 和 macOS 打包版字体及截图；本机 macOS 补充原生 1440×900 窗口。npm 使用网页登录验证发布。

Windows 的 PowerShell 步骤通过 `| Out-Host` 等待 Electron GUI 可执行文件退出，再读取 `$LASTEXITCODE`；否则可能在测试仍运行时读取空值或旧退出码。1.2.1 首次发布的 worker 已输出 PASS，但宿主脚本提前判失败，修正发布脚本后单独重建 Windows；应用源码与 v1.2.1 标签保持一致。单平台重建通过后仍需核对三平台产物及 CI，再公开草稿。

> npm 发布者账号是 `youweichen`（`npm whoami` 验证），包名 `@youweichen/pi-harness`。当前项目独立维护，仓库为 `youweichen0208/pi-harness`。`dist/`、`web/dist/` 被 gitignore 不进 git，但 `package.json` 的 `files` 白名单会把它们打进 npm 包；`prepublishOnly` 会在发布前自动 `npm run build`。

## 1.2.0 文档转换与 OKF 知识整理

新增默认开启的原生 PDF 转 Markdown 与 OKF Wiki 扩展，支持本地解析、来源归档、Agent 候选核对、冲突草稿、增量恢复与人工编辑保护。合入最新 develop，SDK 1.0.4、协议 v41 不变。发布 npm latest 与三平台桌面 Release；说明见 `.github/release-notes/v1.2.0.md`。本地解析环境和模型单独 setup，macOS arm64 已完成真实离线资格验证。

## 1.1.0 节点 Agent 与工作区修复

合入最新 develop，交付 #31–#45：SSH 原生远端 Agent、文件创建、Wiki 面板与大文档性能、会话重启、Plan／扩展／拖放修复及工具卡片优化。SDK 1.0.4、协议 v41 不变。发布 npm latest 和三平台桌面 Release；说明见 `.github/release-notes/v1.1.0.md`。

## 1.0.0 首个正式版

从 origin/develop 发布，功能在 0.99.16 的基础上，补齐发布前审查：DNS rebinding、路径与符号链接、桌面口令与子进程口令隔离、口令 cookie 只发给已认证请求、防嵌入响应头、`clientId` 校验、`auth.json` 加锁与私有文件权限、WebSocket 异常消息容错、空闲会话回收、强制恢复打开原会话、长会话缓存与消息 ID 稳定、改动面板未跟踪文件与大差异、Wiki 段间距与大文档输入、Docker 数据持久化与默认只绑本机、SSH `TCP_NODELAY`、生产依赖漏洞清零、npm 包、命令、服务与应用标识统一改名为 pi-harness（不兼容旧包），并更正 macOS 15 与 Windows 首次打开说明。SDK 1.0.4、协议 v41。旧包 `@youweichen/pi-web-ui` 停在 0.9.0，新包从 1.0.0 开始；说明见 `.github/release-notes/v1.0.0.md`。

复审补齐 Linux 原生构建工具链、恢复销毁竞态、完整消息身份与历史摘要窗口化、跨入口 reload 串行、桌面日志上限和 CLI 配置目录继承；部署手册补充旧容器数据迁移。

## 0.99.16 Wiki 编辑与对话修复

从 origin/develop 发布，修复斜杠代码／表格菜单定位、新对话思考强度继承，以及 Wiki 索引导致保存和发送卡顿的问题。SDK 1.0.4、协议 v41 不变。发布 GitHub 源码与三平台桌面 Release；说明见 `.github/release-notes/v0.99.16.md`。

## 0.99.15 对话与代码改动（35a）

按第 23 个设计包实现独立代码改动面板、每轮成功文件汇总和历史命令折叠，支持本轮／整个分支／未提交、词级差异、文件定位、搜索与窄屏抽屉。包含 develop 上的 pi-harness 包名和命令更名。版本按本次要求从未发布的 1.0.0 准备状态调整为 0.99.15；SDK 1.0.4 不变，协议 v41。发布 GitHub 源码与三平台桌面 Release；说明见 `.github/release-notes/v0.99.15.md`。

## 0.99.14 Wiki 文档页 v2 与工具恢复状态

实现 34a Wiki 工具栏、表格/代码插入、Mermaid、本地衬线标题和宽版；实现 33a 工具异常统一状态、单次提醒与恢复卡片，修复自动提醒误确认历史计划。合入 develop 的 PR #22，保留 #21。SDK 1.0.4、协议 v40 不变。GitHub 桌面发布由三平台构建及产物回归完成后公开；说明见 `.github/release-notes/v0.99.14.md`。

## 0.99.13 主题令牌与 Wiki 样式修复

统一 Codemode、MCP、Extensions、Wiki 与输出状态配色，清理重复输入框样式和历史圆角；Wiki 输入框仅在聚焦且有内容时显示蓝色描边，代码配色统一跟随应用外观。新增全前端设计令牌检查并接入 npm test / CI。包含 develop 已合入的未执行工具调用恢复与认证锁等待修复。SDK 保持 1.0.4、协议保持 v40。本次发布 GitHub 源码和三平台桌面 Release，不发布 npm。发布说明见 `.github/release-notes/v0.99.13.md`。

## 0.99.12 界面统一与工具异常手动恢复

按第 19 版设计统一浅深色变量、等待状态与 Wiki 圆角；工具指令作为正文返回时支持手动重发原问题或换模型重发，保留附件与草稿，并在顶栏、右栏及当前计划步骤显示中断。同步设计规范与历史归档。SDK 保持 1.0.4、协议保持 v40。本次发布 GitHub 源码和三平台桌面 Release，不发布 npm。发布说明见 `.github/release-notes/v0.99.12.md`。

## 0.99.11 进度输出、等待状态与安全修复

从 origin/develop 发布，右栏改为进度／输出双分区，输出限定成功创建或修改的文件；同步第 17 版等待指示器、孤立协议标签过滤与未执行工具指令提示。包含 WebSocket 异常消息容错、页面嵌入与 clientId 防护、子进程 token 隔离及 SSH 终端延迟修复。SDK 保持 1.0.4、协议保持 v40。本次仅发布 GitHub 源码和 macOS／Windows／Linux 桌面 Release，不发布 npm。发布说明见 `.github/release-notes/v0.99.11.md`。

## 0.99.10 阅读层级、运行输入与安全修复

从 origin/develop 发布，包含 Wiki 文档画布、命令标题与连续重试合并、文件结果侧栏、28a 运行输入框及计划状态修复；原生 plan 默认开启并保留已保存偏好。同步 DNS rebinding、工作区路径、桌面 token、凭据文件并发写入与私有文件权限修复。SDK 保持 1.0.4、协议保持 v40。本次仅发布 GitHub 源码和 macOS／Windows／Linux 桌面 Release，不发布 npm。发布说明见 `.github/release-notes/v0.99.10.md`。

## 0.99.9 原生计划与工作区体验

新增默认关闭的原生 plan 扩展及全局开关，支持分支版本化、压缩背景恢复、聊天计划卡和右栏执行记录；修复历史待确认计划覆盖当前请求状态的问题，完善连续命令分组和工作区界面。SDK 保持 1.0.4，协议升至 40。本次发布 GitHub 源码与三平台桌面 Release，不发布 npm。说明见 `.github/release-notes/v0.99.9.md`。

## 0.99.8 Pi 1.0.4 与原生资源审查

SDK / pi-ai 及配套 Pi 依赖升级至 1.0.4，系统提示词适配 hiddenTools，模板适配器保持原生展开契约。新增上游 MCP 关闭、Codemode 结束状态及图片回归；协议保持 39。原生能力、既有异常恢复问题与资源基准见 [审查报告](pi-native-resource-review.md)。本次发布 GitHub 源码与三平台桌面 Release，不发布 npm。说明见 `.github/release-notes/v0.99.8.md`。

## 0.99.7 附件围栏与大输出下载修复

修复 Markdown 围栏导致附件卡片和编辑恢复失败、模板名后换行导致附件被二次解析、完整日志清单读取导致内存上涨或超过字符串上限。扫描仅限原生 MCP/Codemode，分块读取前 8 MiB，完整文本不截断。补充历史兼容和 SDK 升级契约检查。SDK 保持 1.0.3、协议保持 39；发布 GitHub 源码和三平台桌面 Release，不发布 npm。说明见 `.github/release-notes/v0.99.7.md`。

## 0.99.6 附件、输出下载与品牌对齐

修复模板附件与原生队列投递、扩展命令附件保留、会话尾部校验闪烁；新增原生消息附件卡片和冻结内容重问恢复、多文件工具输出清单与二进制下载。按第 13 版设计包统一蓝色品牌、方正圆角、无底板标志与 Wiki 快捷提问。SDK 保持 1.0.3，协议升至 39。本次发布 GitHub 源码与三平台桌面 Release，不发布 npm。说明见 `.github/release-notes/v0.99.6.md`。

## 0.99.5 会话校验与运行体验完善

会话文件基线与元数据核对改为异步分块，超长记录通过 worker 校验；新增全部待发消息撤回与草稿保护，尊重原生队列模式。完整工具输出下载覆盖压缩前历史及 MCP/Codemode，压缩状态显示原因及前后 token 数。SDK 保持 1.0.3，协议升至 38。本次发布 GitHub 源码与三平台桌面 Release；说明见 `.github/release-notes/v0.99.5.md`。

## 0.99.4 会话文件校验与列表性能修复

修复 touch 等元数据变化触发只读和中断的问题；首次绑定完整核对 SDK 内存与文件，避免绑定前外写漏检。正常追加继续只读新增尾部，历史列表以最多 8 路并发读取分叉数。SDK 保持 1.0.3，协议保持 37。本次发布 GitHub 源码与三平台桌面 Release；说明见 `.github/release-notes/v0.99.4.md`。

## 0.99.3 配色与会话文件读取修复

采用图标蓝主色、珊瑚色 Git 计数与黄色运行状态，统一圆角及 24px logo；运行开关移入思考菜单，长路径缩写。外部修改检测改为尾部增量校验，历史列表分叉统计采用缓存的只读解析。修复无摘要切换状态、编辑重问失败提示及跨机器重试倒计时。SDK 保持 1.0.3，协议升至 37。发布 GitHub 源码与三平台桌面安装包；说明见 `.github/release-notes/v0.99.3.md`。

## 0.99.2 原生会话树、Pi 1.0.3 与新图标

`0.99.2` 一并交付原生会话树的只读可视化、分支切换/摘要/书签、原地编辑重问及派生命令。SDK / pi-ai 精确锁定 1.0.3，原生提示词适配器同步校验该版本；会话树协议为 36。GitHub 仓库与桌面更新源改为 `youweichen0208/pi-harness`。网页和三平台打包图标统一使用 `icon-1a/1a-flat` 素材。npm 包名、CLI 命令与桌面应用标识沿用现有值。本次发布 GitHub 源码与三平台桌面 Release，不发布 npm。说明见 `.github/release-notes/v0.99.2.md`。

Pi 1.0.3 将 Azure provider 从 `azure-openai-responses` 改为 `azure`。使用该 provider 的用户需按上游说明更新原生 auth.json / models.json / settings.json 或重新登录；WebUI 不自动改写用户凭据。

## 0.99.1 对话设置与依赖安装修复

`0.99.1` 修复原生配置保存后对话级自动压缩、自动重试开关被还原的问题，默认工具改为读取时回退；统一 lockfile 下载地址到 npm 官方源，并在 CI 安装前校验。Pi SDK / pi-ai 保持 1.0.2，协议保持 35。说明见 `.github/release-notes/v0.99.1.md`。

## 0.99.0 原生工具与运行状态

`0.99.0` 修复原生工具元数据与完整输出下载，隔离扩展 UI，补齐 RPC 交互并展示原生压缩/重试状态。Pi SDK / pi-ai 保持 1.0.2，协议升至 35。说明见 `.github/release-notes/v0.99.0.md`；本次发布 GitHub 源码和三平台桌面 Release，不发布 npm。

## 0.18.1 Wiki 编辑与 Extensions v3

`0.18.1` 包含下述 Wiki 编辑与 Extensions v3 改进，并同步 Windows 工具栏回归的安装入口文案。说明见 `.github/release-notes/v0.18.1.md`；本次发布 GitHub 源码与三平台桌面 Release，不发布 npm。

## 0.18.0 构建候选（未公开）

Windows 工具栏检查仍使用旧安装按钮文案，发布被阻断；保留草稿，以 0.18.1 完成修正后重新构建。

`0.18.0` 实现第 7 版 Wiki 编辑设计与第 8 版 Extensions 列表设计：自动保存、保存冲突与桌面关闭保护，精简文档工具栏和请求改动展示，以及包目录展开详情、安装确认和失败重试。说明见 `.github/release-notes/v0.18.0.md`；本次发布 GitHub 源码与三平台桌面 Release，不发布 npm。

## 0.17.0 设置 v2 与 Wiki 临时会话

`0.17.0` 实现设置 v2、原生技能筛选与启停，将扩展更新集中到更新页并移除 pi-web-ui 自身条目。Wiki 发送前快照不再等待索引，文档对话采用原生内存会话，不写入项目历史，退出后清理空闲临时会话。说明见 `.github/release-notes/v0.17.0.md`；本次发布 GitHub 源码与三平台桌面 Release，不发布 npm。

## 0.16.0 Wiki 编辑增强

`0.16.0` 为全部文档斜杠菜单指令增加拼音与首字母别名，补齐 H1–H6，支持选中文字背景标记；修复新建代码块实时高亮、换行与保存丢行问题。说明见 `.github/release-notes/v0.16.0.md`；本次发布 GitHub 源码与三平台桌面 Release，不发布 npm。

## 0.15.2 Wiki 文档切换提速

`0.15.2` 将正文读取与索引、引用和原生会话初始化分离，保留编辑草稿并处理快速导航与失败重试；同步包含 Wiki 阅读布局、代码配色和请求意图修正。说明见 `.github/release-notes/v0.15.2.md`；本次发布 GitHub 源码与三平台桌面 Release，不发布 npm。

## 0.15.1 Wiki 与 Desktop 修复

`0.15.1` 修复文档打开时的对话面板、文档会话隔离和思考状态；内置 Pi / pi-ai 升级至 1.0.2。Desktop 排除应用扩展资源，继续按用户的原生 Pi 配置加载扩展。说明见 `.github/release-notes/v0.15.1.md`；发布 GitHub 源码与三平台桌面 Release。

## 0.15.0 Wiki 对话面板

`0.15.0` 将 Wiki 对话改为右侧常驻面板，支持实时消息、建议小节跳转、按项目记忆及窄屏抽屉；保留预览编辑和原生上下文。说明见 `.github/release-notes/v0.15.0.md`；本次发布 GitHub 源码和三平台桌面 Release。

## 0.14.2 桌面修复版

`0.14.2` 修复桌面完整退出后项目列表及当前目录恢复，以及网页链接交给系统默认浏览器打开。旧版临时客户端记录保留但不自动合并。说明见 `.github/release-notes/v0.14.2.md`；本次发布 GitHub 源码和三平台桌面 Release。

## 0.14.1 正式版

`0.14.1` 包含以下 0.14.0 功能，并修复 Markdown 服务端解析器未列入生产依赖的问题。三平台重新构建，增加包内依赖解析检查；说明见 `.github/release-notes/v0.14.1.md`。

## 0.14.0 构建候选（未公开）

`0.14.0` 更新 Wiki 阅读布局并默认支持预览内编辑，移除标签和消息显示入口，设置统一为 20a 紧凑列表，MCP / Codemode 常用控件自动保存。SDK / pi-ai 保持 1.0.1，协议版本 34。说明见 `.github/release-notes/v0.14.0.md`；npm 使用 `latest`，桌面三平台验证及附件齐全后公开 Release。

## 0.13.0 正式版

`0.13.0` 统一设置窗口布局，增加浅色/深色/跟随系统及应用更新按钮，移除界面插件设置入口。点击 Markdown 文件直接进入 Wiki，取消独立 Wiki 标签。SDK / pi-ai 保持精确锁定 1.0.1，协议版本 34。发布说明见 `.github/release-notes/v0.13.0.md`；npm 使用 `latest`，桌面三平台验证及附件齐全后公开 Release。

## 0.12.0 正式版

`0.12.0` 增加原生 Extensions 包管理和系统提示词文件编辑，移除独立生图工作台。SDK / pi-ai 保持精确锁定 1.0.1，协议版本 34。发布说明见 `.github/release-notes/v0.12.0.md`。npm 使用 `latest`；三平台桌面构建、验证及附件检查全部成功后公开 GitHub Release。

## 0.11.0 正式版

`0.11.0` 增加完整 Wiki 文件工作台与原生 Codemode/MCP 展示，SDK / pi-ai 精确锁定 1.0.1。协议版本 31。Wiki 操作、搜索、改动历史与手动撤销不追加宿主系统提示；原生上下文继续与独立 pi 会话一致。发布说明见 `.github/release-notes/v0.11.0.md`。npm 使用 `latest`，GitHub 使用 `v0.11.0` 标签，三平台桌面附件通过构建验证后公开。

## 0.10.0 正式版

`0.10.0` 移除 WebUI 自定义代理与上下文接管，保留文件和手动节点工作台，使用原版 pi 1.0.0。Codemode 和工具搜索使用原生配置默认开启。协议版本升至 30；旧历史保留。发布说明见 `.github/release-notes/v0.10.0.md`。npm 使用 `latest`，GitHub 使用 `v0.10.0` 标签，桌面附件全部构建验证后公开。

## 0.8.8 正式版

`0.8.8` 将内置 Pi SDK 升级至 0.99.2，接入原生 MCP/Codemode、官方账号授权、嵌套调用和图片展示，并保护模型编辑/刷新中的类型与额外配置。说明见 `.github/release-notes/v0.8.8.md`。npm 使用 `latest`；GitHub 标签使用 `v0.8.8`。

桌面工作流先创建 draft；macOS/Windows/Linux 各自构建、检查打包后的启动/SQLite/原生工具/OAuth，并上传验证后的附件。三个平台全部成功、安装包与更新元数据齐全后，最后一个 job 才公开 Release。手动单平台重建只更新附件，不单独公开草稿。macOS 打包前运行终端回归，确保 node-pty 补丁在签名前进入产物。

公开闸门有两条，缺一不可：`compare-rendering` 用同版本 macOS 产物作为基准比对 Windows 的字体、换行、颜色与控件盒尺寸；`publish-release` 还要求 **tag 指向的那个提交** 在 `ci.yml` 有成功运行的结论。因此推 tag 之前先确认该提交 CI 已绿，否则构建完成后仍会停在草稿。

标签通常不改写：失败时提升 patch 版本重新发布（先例 v1.9.0→v1.9.1、v1.11.0→v1.11.1），旧草稿保留为未公开记录。唯一例外是草稿尚未公开、还没有任何人拿到产物时，修复后可直接把标签移到新提交并重跑（v1.34.3 在草稿阶段因 Windows 渲染断言失败这样做过；三平台附件随后全量重建并 `--clobber` 覆盖）。

## 0.8.6 正式版

`0.8.6` 整理 Web 与桌面版的聊天任务清单：连续成功更新合并成展开卡片，后续只记录变化，支持跳回历史清单并高亮任务项；保留失败展示、跨轮次状态与 clear 身份隔离。npm 与三平台桌面版统一版本。说明见 `.github/release-notes/v0.8.6.md`。

## 0.8.5 正式版

`0.8.5` 修复长任务中的重复伪调用恢复、工具超时状态混淆，以及 SDK 异步准备期间用户插队后过期纠正提示仍执行的竞态。纠正按原生工具成功结果重新允许，每轮最多 3 次；保留停止及排队边界。npm 与三平台桌面版统一版本。说明见 `.github/release-notes/v0.8.5.md`。

## 0.8.4 桌面正式版

`0.8.4` 修复伪工具调用恢复被 todo 状态阻断的问题，并补充历史会话中明确继续后仅口头承诺的单次纠正；保留停止、排队与等待边界。本次发布 GitHub Release 及三平台桌面安装包。说明见 `.github/release-notes/v0.8.4.md`。

## 0.8.3 正式版

`0.8.3` 明确 `/new` 与 `/compact` 遵循 pi SDK 原生语义，修正 `/new` 命令说明，并将会话身份、历史恢复、取消及上下文隔离的回归测试纳入 CI。npm 与三平台桌面版统一版本。说明见 `.github/release-notes/v0.8.3.md`。

## 0.8.2 正式版

`0.8.2` 修复正文伪工具调用导致任务中断时的恢复与状态判断，保留停止、排队和当前任务边界；修复扩展消息缓存碰撞，优化历史摘要和模型附加内容提示。npm 与三平台桌面版统一版本。说明见 `.github/release-notes/v0.8.2.md`。

## 0.8.1 正式版

`0.8.1` 加强 todo 实施引导，区分任务清单与执行记录，移除任务总标题并整理设置菜单；修复节点页右侧设置入口意外出现。npm 与三平台桌面版统一版本。说明见 `.github/release-notes/v0.8.1.md`。

## 0.8.0 正式版

`0.8.0` 内置原生 rpiv-todo 任务清单，改进扩展名称展示，并新增组件更新检查和用户扩展手动更新。pi Agent 与内置任务清单随应用升级；npm 与三平台桌面版统一版本。说明见 `.github/release-notes/v0.8.0.md`。

## 0.7.4 正式版

`0.7.4` 修复会话切换后的空白终端与 `/new` 重置行为，更新工作区顶栏、运行命令和任务提纲，并明确 `task_plan` 与 skill 的流程边界。npm 与三平台桌面版统一版本；说明见 `.github/release-notes/v0.7.4.md`。

## 0.7.3 正式版

`0.7.3` 修复 `/new` 后延迟快照引起的旧消息和用量残留，补充节点 Agent 发送后的等待动画与状态提示。发布说明见 `.github/release-notes/v0.7.3.md`。

## 0.7.2 正式版

`0.7.2` 修复 Windows/Linux 顶栏窗口按钮占位，并支持来源节点在本机切换密码／公钥认证。Windows 发布增加顶栏浏览器回归门槛。npm 与桌面版统一版本；说明见 `.github/release-notes/v0.7.2.md`。

## 0.7.1 正式版

`0.7.1` 加入一次性 bash 默认超时兜底，改进项目栏折叠／调宽、设置入口、Xshell 本机私钥绑定与任务记录排版，并移除来源更新提示。npm 与三平台桌面安装包统一版本；说明见 `.github/release-notes/v0.7.1.md`。

## 0.7.0 正式版

`0.7.0` 发布 Xshell/OpenSSH 来源同步与节点工作台，修复工具输出快照重复追加，并补充 SSH 后台执行指导。沿当前 `0.6.x` 发布线升级；历史 `0.51.x` 不作为当前版本线的升级基准。npm 与三平台桌面安装包统一版本；说明及同步限制见 `.github/release-notes/v0.7.0.md`。

## 0.6.10 正式版

`0.6.10` 修复长命令卡片标题换行、任务进度重复标题、思考模式按钮样式、编辑结果缺少可见变化，以及折叠消息摘要排版。Web、npm 包及 macOS／Windows／Linux 桌面安装包统一使用 `0.6.10`。发布说明见 `.github/release-notes/v0.6.10.md`。

## 0.6.9 正式版

`0.6.9` 修正工作中输入框提示、任务标题和阶段展示、命令输出卡片及编辑零差异卡片；底栏显示 pi-web-ui 自身版本号。Web、npm 包及三平台桌面安装包统一使用 `0.6.9`。发布说明见 `.github/release-notes/v0.6.9.md`。

## 0.6.8 正式版

`0.6.8` 统一发布编辑／写入逐行 diff 卡片、任务面板状态与阶段摘要修正，以及精简后的上下文窗口和缓存命中用量弹窗。Web、npm 包和 macOS／Windows／Linux 桌面安装包使用同一版本号。发布说明见 `.github/release-notes/v0.6.8.md`。

## 0.6.7 正式版

`0.6.7` 为任务面板加入按任务规模分级展示：纯聊天不显示任务，单阶段直接列操作，多阶段汇总结果和过程，长任务可由 pi 提前给出并更新计划。修复新对话首条消息被推到消息区底部的问题，调整助手等待提示的位置，并移除输入框下方重复的快捷键提示。Web、npm 包和 macOS／Windows／Linux 桌面安装包使用同一版本号。

## 0.6.6 正式版

`0.6.6` 修正助手等待状态间距，收紧输入工具栏，并将右栏任务进度整理成阶段与结果卡片；文件栏移除「本次对话涉及」。按自检、推送源码、发布 npm `latest`、推送 `v0.6.6` 标签、核对三平台安装包的顺序发布。

## 0.6.5 正式版

`0.6.5` 增加从对话记录推断的当前任务步骤、工具与模型静默状态区分、连续写入卡片和文件操作分组，并修复长命令展开／收起。发布顺序：自检 → 推送源码 → 发布 npm `latest` → 推送 `v0.6.5` 标签触发三平台桌面包 → 核对 Release 附件。

## 0.6.4 正式版

`0.6.4` 将 npm、GitHub Release 和三平台桌面安装包统一到同一个版本，包含输入框用量显示、终端字符表格与路径链接、长消息折叠、等待状态间距修正等。发布前运行类型检查、构建、单测、协议冒烟、浏览器回归及 `npm pack --dry-run`。推送源码后发布 `@youweichen/pi-web-ui@0.6.4` 到 npm `latest`，再推送 `v0.6.4` 标签触发桌面安装包构建。最终核对 npm `latest`、工作流和 macOS/Windows/Linux 附件。

## 0.6.3 正式版

`0.6.3` 修复消息导航、用户消息折叠与命令输出预览，并在输入框显示上下文和模型缓存用量。推送 `v0.6.3` 标签会触发 macOS、Windows、Linux 安装包构建并生成 GitHub Release。本次 GitHub 发布与 npm 分开；只有完成 `npm publish` 后才将 npm 版本说明改为 `0.6.3`。

## 0.6.2 正式版

`0.6.2` 修复工作区文件误报、命令输出展示、断线时的工作状态与桌面服务恢复，并在 Web/Desktop 底栏显示运行版本。发布前核对 npm 版本未占用，保持 `package.json` 和 `package-lock.json` 一致，运行协议检查、类型检查、构建、单测、冒烟测试及 `npm pack --dry-run`。提交并推送源代码后，以 `npm publish --access public --tag latest` 发布 npm 包；推送 `v0.6.2` 标签会触发 macOS、Windows、Linux 的 Electron 安装包构建，生成正式 GitHub Release。最后核对 npm `latest`、GitHub Release 状态与三平台安装包。

**版本排序提醒**：SemVer 将 `0.6.x` 排在旧正式版 `0.51.2` 之前。npm 的 `latest` 标签可指向 `0.6.2`，但依赖范围 `^0.51.2` 不会自动升级；依赖方需要显式更新版本范围。后续版本规划需考虑这一历史编号。

## 步骤

```bash
# 1) 升版本（patch/minor 视改动；npm 上已存在该版本会 404 拒绝）
#    两处都要改，保持一致：
#      package.json 的 "version" 和 package-lock.json 的 "version"（第 2 行 + packages[""]）

# 2) 自检 + 构建
npm run typecheck
npm run build

# 3) 提交（Conventional Commits：feat/fix/perf/chore(scope): 描述，说明 why）
git add -A
git commit -m "feat(files): <一句话描述>"

# 4) 推送 GitHub（仓库公开：youweichen0208/pi-harness，分支 develop）
git push origin develop

# 5) 发布 npm（会自动跑 prepublishOnly 构建；scope 包必须 --access public）
npm publish --access public

# 6) 验证
npm view @youweichen/pi-harness version        # 应显示新版本（registry 有缓存延迟属正常）
curl -s https://registry.npmjs.org/@youweichen/pi-harness/latest | jq .version
```

## 注意事项

- 版本号必须递增且尚未占用；发布前用 `npm view @youweichen/pi-harness dist-tags --json` 核对。1.0.0 起包名为 `@youweichen/pi-harness`，第一次发布即为 1.0.0。旧包 `@youweichen/pi-web-ui` 停在 0.9.0，不删除（npm 只允许在 72 小时内或满足低下载量等条件时撤销，撤销后已安装用户也无法重装），改用 `npm deprecate @youweichen/pi-web-ui "已改名为 @youweichen/pi-harness：npm uninstall -g @youweichen/pi-web-ui && npm install -g @youweichen/pi-harness"` 让安装时显示迁移提示。
- 提交信息不要带 `Co-authored-by`（P1 规则，仓库 hook 会拦）。
- `.pi/commands.json` 是**每个项目各自**的个人命令（当前 cwd 的 `.pi/ 下），已被 gitignore，永远不会进公开仓库；切换 cwd 时命令列表自动刷新为该项目的命令。
- 大改动发布前先问用户是否要 `npm publish`（会真实消耗账号权限、触发构建）。
- **升级后的重启**：`npm i -g` 只更新磁盘文件，已运行进程内存里还是旧代码——前端是每次请求实时读盘的（会先变新），但 WS 消息处理是进程内旧逻辑，新旧混跑会表现为「界面是新的、某功能一直加载中」。界面内「立即更新」（顶栏更新下拉）现在是在可见终端 tab 中跑 `npm i -g @youweichen/pi-harness@latest`（复用 SCM/插件卸载同款 tab 模式），完成后需手动重启服务生效：`pi-harness server restart`（launchd/systemd 由服务管理器拉起；Docker 需 `docker compose restart`）。服务端保留 `PI_WEB_RESTART_CHILD` 端口等待握手（restart-handoff-test 回归），供外部编排的替换子进程使用。
- **发布前检查示例文件不泄密**：`deploy/`、`README` 等随 npm 包（`files` 白名单含 `deploy/`）和 GitHub 分发的文件**绝不放真实 IP / 域名 / 密钥**——用占位符（如 `<LAN_IP>`、`<PUBLIC_IP>:<PUBLIC_PORT>`、`your-host`）。真实环境配置只在本地改，不进仓库。

## 历史 IP 泄露的清理方法

2026-08 实操过（`deploy/nginx-subpath.conf` 曾含 `192.168.1.101` / `39.99.235.208:60018`，波及 53/128 个 commit）：

1. 先改工作区文件为占位符；
2. `git filter-branch --force --index-filter 'if git cat-file -e :<file> 2>/dev/null; then BLOB=$(git cat-file blob :<file> | sed -e "s/<旧IP>/<占位符>/g" ... | git hash-object -w --stdin); git update-index --cacheinfo "100644,$BLOB,<file>"; fi' -- --all`（**不要用 xargs 传 cacheinfo**，Git for Windows 下参数会碎导致 `option 'cacheinfo' expects <mode>,<sha1>,<path>`）；
3. 重写后**手动把 tag 移到重写版**（`git tag -f vX.Y.Z $(git log main --format='%h %s' | grep -F '<tag的message>' | head -1 | cut -d' ' -f1)`，filter-branch 不会自动跟）；
4. 删备份分支 + `rm -rf .git/refs/original` + `git reflog expire --expire=now --all` + `git gc --prune=now --aggressive`；
5. 验证 `git rev-list --all | while read c; do git grep -l '<IP>' $c -- . 2>/dev/null; done` 为空后 `git push --force` main + tag。

**残留提醒**：已发布 npm 包的 tarball 无法追回（只能靠新版本替换）；GitHub 上被 force push 覆盖的旧对象对访问者不可见但服务器会留存（需联系 GitHub 支持彻底删）。
