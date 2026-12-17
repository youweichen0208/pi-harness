#!/usr/bin/env node
/**
 * run-smoke.mjs — 零 token 协议冒烟测试聚合跑器（本地与 CI 共用）。
 *
 * 顺序执行一组自起 server 的 *-test.mjs 脚本（各自独立端口 + 临时 data-dir，
 * 结束时自行清理）。任何一个失败不中断后续，最后汇总并以非零码退出。
 *
 * 默认清单只使用本地夹具。浏览器、打包应用、需已有服务的脚本与真实模型
 * 验收分开运行。OMP 的各个入口见 package.json 中的 test:omp-* 脚本。
 *
 * 用法：node tests/run-smoke.mjs [name1 name2 …]   # 无参 = 全量
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { acquireSmokeLock, parseSmokeArgs, runSmokeTest } from "./lib/smoke-runner.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// Windows 本机已知失败（非逻辑问题，ubuntu CI 正常）：
//   - terminal-smoke-test：node-pty 在 ConPTY 下 shell 退出事件/控制台列表 agent
//     （AttachConsole failed）行为差异，导致退出检测类检查超时；
//   - restart-handoff-test：所有断言通过后 libuv 在命名管道关闭时触发
//     win\\async.c 断言崩溃（退出码 127），属 libuv 关闭时序问题。
const WIN32_KNOWN_ENV_FAIL = new Set(["terminal-smoke-test", "restart-handoff-test"]);

const ALL = [
	"test-env-test", "test-integrity-test", "smoke-runner-test", "isolated-server-test",
	"model-config-preservation-test", "model-connectivity-test",
	"omp-relay-guard-test", "omp-evidence-test", "session-export-protocol-test", "handoff-runtime-test",
	"settings-test", "omp-todo-test", "context-edit-contract-test", "extension-ui-test",
	"model-sources-protocol-test", "automatic-thinking-entries-test", "omp-mcp-recovery-test", "omp-task-control-test",
	"omp-native-input-test", "omp-activity-stream-test", "omp-interactive-test", "omp-modes-presets-test",
	"client-eviction-test", "session-413-test", "switch-session-background-test", "system-prompt-test", "slash-commands-test",
	"omp-knowledge-boundary-test", "tool-text-continue-test", "steer-queue-smoke", "left-panel-delete-test",
	"conv-cwd-test", "title-jsonl-test", "snapshot-delta-test",
	"file-upload-test", "image-paste-test", "projects-test", "commands-test",
	"edit-reask-test", "edit-attachments-test", "tool-status-test", "terminal-workspace-scope-test",
	"omp-workbench-test", "playground-chat-test", "playground-model-admission-test", "playground-shared-model-test",
	"node-workbench-test", "node-agent-test", "node-terminal-pty-test",
	"notes-test", "playground-test", "playground-methods-test", "playground-python-tools-test",
	"project-workspaces-test", "shared-workspaces-test", "app-updater-test",
	"desktop-server-auth-test", "ws-malformed-test", "security-headers-test", "token-env-leak-test",
	"embedded-browser-frames-test", "omp-web-extension-test", "file-editor-protocol-test", "current-file-protocol-test",
	"plugin-cwd-test", "plugin-http-test", "plugin-settings-test", "plugin-test", "plugin-update-test",
	"preview-test", "quiesce-test", "recursive-watch-test", "restart-handoff-test",
	"scm-features-test", "ssh-plugin-test", "terminal-smoke-test", "version-handshake-test", "vscode-editor-plugin-test",
];

async function main() {
	const { targets, defaultSelection, timeoutMs } = parseSmokeArgs(process.argv.slice(2), ALL);
	const release = await acquireSmokeLock(dirname(here));
	const controller = new AbortController();
	let interruptedCode = 0;
	const interrupt = signal => { interruptedCode ||= signal === "SIGINT" ? 130 : 143; controller.abort(); };
	const onInt = () => interrupt("SIGINT"), onTerm = () => interrupt("SIGTERM");
	process.on("SIGINT", onInt); process.on("SIGTERM", onTerm);
	const results = [];
	try {
		for (const [index, name] of targets.entries()) {
			if (controller.signal.aborted) break;
			const label = `[${index + 1}/${targets.length}] ${name}`;
			if (process.platform === "win32" && WIN32_KNOWN_ENV_FAIL.has(name) && defaultSelection) {
				results.push({ name, status: "skipped", durationMs: 0 });
				console.log(`${label} skipped — Windows known environment issue`);
				continue;
			}
			console.log(`\n▶ ${label}`);
			const result = await runSmokeTest({ file: join(here, `${name}.mjs`), cwd: dirname(here), timeoutMs, signal: controller.signal, label });
			results.push({ name, ...result });
			console.log(`${label} ${result.status} · ${(result.durationMs / 1000).toFixed(1)}s`);
		}
		console.log("\n===== 冒烟汇总 =====");
		for (const result of results) console.log(`${result.status === "passed" ? "✓" : result.status === "skipped" ? "⏭" : "✗"} ${result.name} — ${result.status} · ${(result.durationMs / 1000).toFixed(1)}s`);
		const count = status => results.filter(result => result.status === status).length;
		console.log(`\n${count("passed")} passed, ${count("failed")} failed, ${count("timeout")} timed out, ${count("skipped")} skipped, ${count("interrupted")} interrupted; ${results.length}/${targets.length} processed`);
		return interruptedCode || (results.some(result => !["passed", "skipped"].includes(result.status)) ? 1 : 0);
	} finally {
		process.removeListener("SIGINT", onInt); process.removeListener("SIGTERM", onTerm);
		await release();
	}
}
try { process.exitCode = await main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
