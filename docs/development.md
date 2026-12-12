# 开发工作流

当前智能体开发与测试入口见 [OMP 运行时](omp-runtime.md)。本文中引用 Pi SDK 版本、扩展和评测的段落属于旧版记录。

## 常用命令

```bash
npm run dev          # 并行：node --watch --import tsx 后端(:8788，dev:server 脚本，cross-env 固定 PORT=8788，
#                     避开全局 pi-harness 的默认 :8787) + vite 前端(:5173，代理 /ws 到 :8788)。
#                     注意：不要用 `tsx watch` 起后端——它在 Windows 下、stdio 为管道（concurrently 的 spawn 方式）
#                     时会静默挂死（tsx 上游 bug），改用 Node 原生 --watch。
npm run typecheck    # 双端 tsc --noEmit（提交前必跑）
npm run check:lockfile  # 安装前校验 lockfile 下载地址为 HTTPS npm 官方源
npm run check:protocol  # 守护协议单源 shim 机制（CI 必跑）
npm run build        # build:web (vite) + build:server (tsc)
npm start            # 跑编译产物 dist/server/index.js（生产）
npm run check:design # 设计令牌检查（硬编码颜色与非令牌圆角报错）
npm test             # 设计令牌检查 + vitest 纯函数单测（tests/unit/，毫秒级零 token）
npm run test:smoke   # 零 token 协议冒烟聚合跑器（tests/run-smoke.mjs，自包含测试）
node tests/execution-trace-test.mjs  # 锁定 SDK hooks、延迟边界与完整工具往返契约
node tests/trace-browser-test.mjs   # 真实浏览器/SDK：/trace、/trace-export、原生 /export、离线 HTML 安全、重启与中断恢复
npx vitest run tests/unit/trace-store-reliability.test.ts tests/unit/trace-export.test.ts
npm run test:freeze  # 冻结/重连回归测试（Playwright，需要本机 chromium headless）
```

## CI

跨仓代码与文档检索的本地评测见 [工程上下文：设计与验证](engineering-context.md)。开发工具位于 `dev/context-eval/`，确定性回归执行 `npm run test:context-eval`（也纳入零 token 冒烟）；真实模型和 OpenViking 对比在本机单独运行，开发夹具结果不作为检索收益结论。

GitHub Actions ubuntu-latest（`.github/workflows/ci.yml`，push/PR → main 或 develop 触发）：`check:lockfile → npm ci → check:protocol → typecheck → build → npm test（设计检查 + vitest）→ test:smoke`。

桌面字体另有 macOS/Windows Electron CI job：`windows-rendering-test.mjs` 在 Mac 100% 和 Windows 100%／125%／150% 缩放下生成浅深色截图与字体测量，`compare-desktop-rendering.mjs` 比较共用代码字体，并以 Windows 100% 为该平台的字号、字重、颜色、换行及字宽基准（容差 1 CSS px）。这是开发构建回归，正式发布仍执行安装包回归；不声称系统栅格化或屏幕显示像素完全一致。

SSH 节点另有 macOS/Windows CI job：两平台分别构建服务端并运行 `node-workbench-test.mjs` 的 mock SSH 测试。浏览器工作台交互可在 macOS 本地运行 `node tests/node-workbench-browser-test.mjs`（先 `npm run build`）。

冒烟清单（tests/run-smoke.mjs 的 ALL）只收**自包含、零 token、跨平台**的测试；attach 型（需外部 server）、需真模型、平台相关的脚本不进 CI，本地手动跑（分类见 run-smoke.mjs 头部注释）。

## 编码约定

- **缩进用 Tab**；前端组件小写文件名（`copy-button.tsx` 例外）；代码注释中英混写，UI 文案默认中文。
- **i18n**：所有用户可见字符串走 `useT()`；改 `i18n.tsx` 必须同时加 `zh` 和 `en` 两个 key（`en` 的类型是 `Record<keyof typeof zh, string>`，漏一个会编译报错，这是特性不是 bug）。
- **通知文案**：服务端 notice 直接写中文，不需要 i18n。
- **样式**：全部在 `styles.css`，按 `/* ---- 组件名 ---- */` 分区；颜色用 CSS 变量（`--bg-elev*`、`--border*`、`--text*`、`--accent*`、`--yellow-fg`、`--green`、`--red`）。
- 文件列表 `IGNORED_ENTRIES`（node_modules/.git/dist 等）在 `files-service.ts` 顶部维护（分平台两套）。
- 新增协议消息 → 只改 server/protocol.ts（见 `docs/architecture-core.md`「协议单源」），再在两端 dispatch/onmessage switch 各加分支。

## 斜杠命令目录

服务端 `pushSlashCommands()` 收集当前活动会话的扩展命令（`session.extensionRunner.getRegisteredCommands()`）+ 模板（`promptTemplates`）+ 技能（`resourceLoader.getSkills()` → `skill:<name>`）加上内置命令（NATIVE_COMMANDS：/new /model /compact /cwd /resume /reload /help /copy /pi-harness:quit），经 `slash_commands` 消息推送（attach / set_cwd / new_chat / switch_conversation / switch_session / get_commands 时刷新）；内置命令在 `prompt()` 里拦截（`execNativeCommand`，含 /model 模糊匹配、`/reload` 调 `session.reload()` 重新发现扩展/技能/模板后重推目录），其余透传 SDK（SDK 会展开扩展/技能/模板命令）。

注意 SDK 的 `getSkills()` 返回的是会话创建时的内存快照——删除/新增 skill 文件后必须 `/reload`（或 /new / 切项目重建 runtime）才生效。改动时保持 `NATIVE_COMMANDS` 与 `execNativeCommand()` 同步。回归：`slash-commands-test.mjs`。

## 验证清单

1. `npm run typecheck` 零错误
2. 涉及 UI → `npm run dev` 手动过一遍交互
3. 涉及 ws 协议 → `tests/` 下有现成脚本可参照：先跑 `npm run test:smoke`（自包含协议测试全量），单个用 `node tests/xxx-test.mjs`（需先 `npm run build`；浏览器 E2E 需要本机 Playwright 的 chrome-headless-shell，路径写在各脚本的 `HEADLESS` 常量里，换机时按需修改）

## 测试规范

### 全局 vs 本地

用户日常可能正用**全局安装**的 `pi-harness`（`~/.local/share/fnm/node-versions/…/lib/node_modules/pi-harness`，默认端口 `8787`）跑着对话/工作。开发改造对象永远是**本地仓库**（你的 pi-harness 检出目录）。用户会在自己测试时手动关闭全局 dev、切到本地。

**绝对不要杀全局进程/占 8787**：禁止 `pkill -f "dist/server/index.js"`——它会命中全局 server（端口 8787），把用户正在用的会话打断。清理只针对**自己启动的测试 server**。

### 隔离端口

每个 `*-test.mjs` 用独立端口（≥8900，避开 8787/5173/3300），并在启动 server 前先 `lsof -ti :PORT -sTCP:LISTEN` 确认空闲；若被占，改端口而非硬杀。

随机端口测试不能先开探测 socket 再释放后启动服务，这会产生占用竞态。`tests/lib/isolated-server.mjs` 提供直接绑定高端口的 `listenIsolated` 和 `startIsolatedHarness`：仅占用冲突换端口重试，启动必须核对自身绑定日志与健康响应 PID，失败/超时只清理本次子进程。内置扩展测试已使用该入口；`isolated-server-test.mjs` 确定性覆盖被占端口、非占用错误和超时清理。

### 精确清理自己起的进程

spawn 后记录 `server.pid`，测试收尾（含异常 catch 路径）用 `process.kill(pid, 'SIGTERM')` 只杀自己启动的。多开几个 server 时用各自 PID 逐个杀，别用宽泛模式匹配。

### data-dir 隔离

测试 server 设 `PI_WEB_DATA_DIR` 为 `mkdtempSync(tmpdir…)`，`PI_WEB_CWD` 指本地仓库——避免污染真实 user data / client-state / session。

### 宿主环境隔离

自起 server 的测试不得直接展开 `process.env`：从 pi-harness/Electron 宿主里跑测试时，宿主自己的 `PI_*` 会泄进被测 server——`PI_WEB_PKG_ROOT` 让它伺服宿主自己的 web/dist（浏览器测的就成了另一个应用），`PI_WEB_WORKSPACES_FILE` / `PI_SESSION_FILE` 指向真实工作区与会话。统一用 `tests/lib/test-env.mjs`：展开式写 `env: { ...testEnv(), PORT, … }`；「先改 `process.env.PI_*` 再让子进程继承」的旧式测试在文件头 `scrubHostEnv()` 一次（此后 `PI_*` 命名空间归测试所有，`testEnv()` 不再剥）。`scripts/check-test-env.mjs`（CI 独立一步）强制这三条。

模型环境也属于宿主配置：`testEnv()` 默认移除模型 API key、Anthropic/OpenAI 配置、Copilot/Hugging Face token 及 AWS/Vertex 认证入口，避免宿主凭据改变首次引导状态或触发外部模型请求。需要模拟这些配置时通过 `testEnv(overrides)` 显式传入；先调用 `scrubHostEnv()` 的脚本可在清理后设置自己的夹具环境。普通工具凭据（如 `GITHUB_TOKEN`）、代理、PATH 和 `ELECTRON_RUN_AS_NODE` 保留。回归见 `tests/test-env-test.mjs`。

### 自包含 vs 外部依赖

能进 `tests/run-smoke.mjs` 清单的测试必须**自起 server + 自清理**；不进清单的分两类（原因写在 run-smoke.mjs 头部注释）：
- ①attach 型需外部已运行 server——ws-session-test / file-upload-test / image-paste-test / commands-test(8791) / edit-reask-test / projects-test

### 验证项

每改完一版，`npm run check:protocol` + `npm test` → 本地 server（隔离端口+独立 data-dir）→ 对应 `tests/*-test.mjs` 或 `npm run test:smoke` → `npm run typecheck` → 涉及 UI 再用 `playwright` 浏览器测试（chromium 路径见各测试文件 HEADLESS 常量）。

### 后台主动让出验证

零 token 验收：构建服务端后运行 `node tests/builtin-extensions-test.mjs --background`。Yield 生命周期回归也包含在不带参数的默认冒烟中；`--background` 额外检查 30 秒自动转后台、恢复与嵌套 Bash 兼容。脚本使用本地模拟模型，输出 Idle 耗时、纯等待窗口内模型请求增量、工具调用数、完成通知消费次数和依赖读取完成数。请求计数包含模拟 provider 请求，不是实际付费调用。它证明 Runtime 在没有外部事件时不会主动请求模型，但不能证明真实模型不会自行发起空等待工具调用。

真实模型复测需单独获得付费调用授权，与零 token 结果分开记录。使用隔离 data-dir、端口和工作区，记录模型、提示词版本、任务与 trace。场景为“后台准备一个文件，准备完成后读取并生成最终结果”，准备命令至少持续 30 秒，等待期间不给新用户消息或其他事件。

- 记录从后台任务回执到主对话 Idle 的耗时；没有进入 Idle 应明确记为失败。
- 记录 Idle 到完成通知之间新增 LLM 请求数，期望为 0；从后台回执到完成通知统计纯等待工具调用数，期望为 0。正常独立工作产生的请求单独记录。
- 记录每个完成事件引发的自动续接次数，期望只消费一次；依赖工具结果后的正常模型请求不算重复唤醒。
- 核查最终文件与原用户要求是否完成，不能以“安装成功”的报告替代后续工作。
- 真实模型未运行、失败或通过均如实记录；不能用模拟模型通过代替行为验收。

复测入口：`node dev/background-yield-eval.mjs --allow-paid --model kimi-k3.1-pro`。仅支持本机已配置的 Anthropic 兼容连接；不带 `--allow-paid` 拒绝运行，不纳入零 token 冒烟。使用 60 秒文件准备任务，不在用户测试提示中重复 Yield 指令；loopback 转发器限制最多 10 次上游请求，总观察时限 4 分钟。临时凭据与工作区在退出时清理，报告、原生会话与 trace 留在 `.scratch/background-yield/<时间>/`（不入库），可用 `--out` 指定位置。正常调用次数包含启动任务、让出回复、完成续接和依赖工具结果后的模型请求，不应把这些都算作空等待。

2026-11-30 已授权真实复测通过：仓库 SDK 1.6.0，`kimi-k3.1-pro`，medium thinking；`background-bash.ts` SHA-256 为 `50931a19ed2a3504719bfed83e457ee5b04a386723b61ace064a39d3f21fb120`。收到后台回执后 6349ms 进入 Idle，随后 53748ms 等待窗口内新增模型请求 0、纯等待工具调用 0；完成通知消费 1 次、自动接续 run 1 次。模型实际依次执行 Bash、Read、Write，最终大写文件内容与生成时机均通过校验，原任务归属保留。共 5 次模型请求，usage 为 input 5034 / output 868 / cacheRead 14848 / cacheWrite 0；trace coverage 为 1。原始记录位于 `.scratch/background-yield/2026-11-30T15-10-31-362Z/`。这是一次受控实测，不表示所有模型或所有任务都能保证遵守。

同日追加 `deepseek-v4.1-flash` 实测通过：使用用户指定的 Anthropic 兼容接口与临时来源配置，SDK、thinking 和源码版本同上。后台回执后 1286ms 进入 Idle，58835ms 等待窗口内新增模型请求 0、纯等待工具调用 0；完成通知与自动接续 run 各 1 次，原任务归属及最终文件校验通过。模型执行的三个 Bash 分别启动准备任务、读取输入、转换并写出最终文件，没有空等待命令。共 5 次模型请求，usage 为 input 4300 / output 377 / cacheRead 16256 / cacheWrite 0；trace coverage 为 1。原始记录位于 `.scratch/background-yield/2026-11-30T15-17-40-228Z/`；临时凭据已清理，报告、trace 和会话不含令牌。两次测试接口不同，不作为模型速度或价格的对比基准。

### 测试家族速查

| 测试组 | 说明 |
| --- | --- |
| **settings 家族** | `settings-test.mjs`（端口 8931）：设置面板协议冒烟——settings_state 推送 / get_settings / set_settings / save_preset / apply_preset / delete_preset / 重连持久化 |
| **global-search 家族** | `global-search-test.mjs`（端口 8962）=search_files 协议冒烟；`global-search-ui-test.mjs`（端口 8963）=真 Chrome headless UI 测试 |
| **scm 家族** | `scm-features-test.mjs`=SCM v2 功能协议测试（懒加载 history / 远程分支 / git-dir watcher）；`scm-test.mjs`=SCM 面板 E2E（真 Chrome headless） |

**Playwright 脚本**：headless shell 路径写死在本机，CI/换机需要改 `HEADLESS` 常量。

**测试脚本里禁止在 try 块内直接 `process.exit`**：`process.exit` 会跳过 `finally`，spawn 的 server 永远不会被杀 → 每次运行泄漏一个进程，下次跑同端口测试报 "port busy — abort"（steer-queue-smoke 踩过，已修：设 ok 标志 + finally 里杀进程并等端口释放再 exit）。

原生上下文回归：`tests/new-chat-context-test.mjs` 在显式关闭可选 plan 的基线下，用本地模拟模型核对 WebUI 与独立 pi 会话的系统提示词和工具列表，并覆盖新建、恢复及浏览器切换。`tests/settings-test.mjs` 检查显示偏好持久化与旧提示词覆盖参数失效。节点浏览器回归只验证手动终端、SFTP 与节点隔离，不创建节点代理。

原生结果/运行状态回归：`extension-ui-test.mjs` 验证真实扩展的跨对话请求、重连、取消、reload 和内存设置（`--browser` 加测多行编辑、后台来源跳转及恢复阶段）；`tool-output-test.mjs` 验证真实 SDK 截断输出恢复、鉴权下载和路径限制；`recovery-service-test.mjs` 在宿主事件边界模拟压缩/529 退避、摘要取消、过期操作与元数据缓存。这三项均为零模型调用，纳入完整冒烟。

## SDK 升级契约检查

1.2.0 → 1.4.0 的变更映射、配置兼容和验证记录见 [Pi 1.4 升级说明](pi-1.4-upgrade.md)。新增 `pi-140-sdk-test.mjs` 验证跨会话 Codemode 排队、取消与 worker 释放、摘要指令和截断调用恢复；`native-tools-desktop-test.mjs` 同时验证图片分类、空引号模板和 transcript 工具集恢复。

1.5.2 的适配与实际验证见 [Pi 1.5 升级说明](pi-1.5-upgrade.md)。

SDK / pi-ai 当前精确锁定 1.7.0。适配与验证见 [Pi 1.7 升级说明](pi-1.7-upgrade.md)，保留 [1.6 历史记录](pi-1.6-upgrade.md)。升级前必须验证内部 prompt-templates 适配器：`tests/unit/prompt-delivery.test.ts` 覆盖 `$@`、位置参数、无占位符、带引号参数、空格/换行/Tab/CRLF 分隔、同名扩展优先级、input 钩子一次、原生两种队列模式及撤回；`tests/current-file-protocol-test.mjs --browser` 验证模型实际输入和冻结附件编辑。`tests/native-tools-desktop-test.mjs` 在普通 Node 和三平台打包产物中验证模块定位与展开契约。只有这些检查通过才能更新适配器版本保护；加载或版本不兼容时保留失败和草稿保护，禁止回退到独立 custom message 投递。

1.0.4 → 1.2.0 升级（2026-10-13）：`dist/core/prompt-templates.js`、`system-prompt.js`、`mcp-servers.js` 与 1.0.4 字节一致，两处版本保护随之改为 1.2.0。适配：`agent_settled.aborted` 为真时不触发未执行工具调用提醒；工具耗时优先使用 SDK 记录的 `durationMs`（`tool_execution_end` 与持久化的 toolResult，重载后保留，UiMessage 新增可选字段）；codemode 运行中显示经过时间；模型配置写回保留 `$schema` 等顶层字段。

附件围栏回归使用真实 buildAttachmentMessages → promptWithAttachments → parseUserAttachments 链路。工具输出回归包含 600 MiB 稀疏日志的清单及原字节流式校验，不把大文件读为完整字符串；单测覆盖扫描上限和跨块标记。

Pi 1.0.4 起的专项（1.4.0 继续适用，文件名保留 `pi-104-`）：`pi-104-prompt-contract-test.mjs` 核对 Codemode on/only 的模型请求、getter、隐藏规则和技能；`pi-104-upstream-fixes-test.mjs` 验证初始化中的 MCP 关闭、Codemode 内建对象修改后结算及 read 图片，均进入零 token 冒烟。资源基准与已知问题复现另见 [原生能力与资源审查](pi-native-resource-review.md)，不在 CI 中运行长时间性能场景。


内置扩展回归：`builtin-extensions-test.mjs` 纳入零 token 冒烟，验证按平台能力生成的清单、后台命令与桌面控制开关、浏览器管理入口、重载，以及子代理和转换／OKF 入口缺失。原生上下文基线关闭 plan 内置工具。`--browser` 额外覆盖设置界面、中英文与窄屏布局。

### Engineering Skills 回归

`npx vitest run tests/unit/engineering-skills.test.ts tests/unit/packaged-sdk-version.test.ts` 验证十三项原生资源、用户同名覆盖的实际路径、reload、Wiki/节点/Playground 隔离、引用闭包、固定版本记录及打包失败分支。构建后运行 `node tests/builtin-extensions-test.mjs` 和 `node tests/new-chat-context-test.mjs --protocol-only`，验证真实服务目录、显式 Skill 展开、参数、模型/工具及原生提示词一致性；测试隔离个人 Skills。

Knowledge Engine 的零 token 端到端回归运行 `node tests/knowledge-engine-test.mjs`，加 `--browser` 可检查证据预览。行为验收和包内测试见 [Knowledge Engine](architecture-knowledge.md)。

L1 还需从实际 npm 安装包、Docker 运行容器和可定位到十三项 Skills 的 Desktop 目录包加载资源；旧 Design First 的 `.app` 记录不能替代 V2 证据。L2 用真实模型分别验证 small-change、bug-fix、普通功能、核心接口、失败处理、恢复和手动 Reflect；只有 L1/L2 均通过才称为 M1 闭环验收。普通 Agent／Design First／V2 的完整 L3 A/B 是后续效果评测，不替代 L2，也不阻塞已通过的 M1。本地证据放在已忽略的 `.scratch/engineering-skills-v2/`，不提交过程报告。

历史 subagent 工具调用只做向后兼容：已移除的内置 Workspace 调查扩展不再注册工具、设置或协议类型，旧会话里的 `subagent` 卡片退化为通用工具卡；`acp_delegate` 的 ACP 分身处理保留。


### 长时间运行的 smoke 测试

`npm run test:smoke` 串行执行清单，每项输出 `[序号/总数] 名称`、结果与耗时；每 15 秒打印当前项的运行心跳。汇总分别统计通过、失败、超时、跳过和中断；序号表示执行位置，不表示此前测试全部通过。

默认单项超时 180 秒，可用 `npm run test:smoke -- --timeout-ms 300000` 覆盖，也可追加测试名只跑指定项。超时清理该项进程树，记为失败并继续；Ctrl+C 或 SIGTERM 清理当前项并停止整个队列。保留真实失败退出码。

同一真实工作目录的跑器通过本机 socket（Windows 使用 named pipe）互斥；第二次启动立即报告已有运行 PID 和目录，不重复执行。不同 worktree 不互斥，固定端口仍可能冲突。入口未覆盖直接运行单个测试脚本的情况。

直接运行以保留实时日志；需要保存日志时，在 Bash/Zsh 使用：

```bash
set -o pipefail
npm run test:smoke 2>&1 | tee /tmp/pi-smoke.log
```

不要将执行中的测试接到 `tail -4`：它等到输入结束才显示末尾行，且未启用 `pipefail` 时会掩盖 npm 的失败退出码。日志摘要应在运行结束后读取。

跑器回归：`node --test tests/smoke-runner-test.mjs`；命令卡浏览器回归：`node tests/bash-feedback-browser-test.mjs`。
