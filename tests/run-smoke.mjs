#!/usr/bin/env node
/**
 * run-smoke.mjs — 零 token 协议冒烟测试聚合跑器（本地与 CI 共用）。
 *
 * 顺序执行一组自起 server 的 *-test.mjs 脚本（各自独立端口 + 临时 data-dir，
 * 结束时自行清理）。任何一个失败不中断后续，最后汇总并以非零码退出。
 *
 * 默认清单只使用本地夹具。已迁移扩展的浏览器测试也在清单内。打包应用、需已有服务的脚本与真实模型
 * 验收分开运行。SDK 公共契约另见 npm run test:pi-contract。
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
	"pi-tui-test", "pi-tui-trust-test", "pi-tui-browser-test",
	"pi-restricted-test", "pi-wiki-test", "wiki-assistant-test", "wiki-bootstrap-model-test",
	"wiki-chat-model-browser-test", "wiki-links-browser-test",
	"pi-tasks-test", "pi-job-safety-test", "pi-tasks-browser-test",
	"pi-subagent-test", "pi-task-control-test", "subagent-tabs-browser-test",
	"pi-plan-extension-test", "pi-plan-journal-test", "pi-plan-test",
	"pi-plan-browser-test", "pi-long-ask-browser-test", "pi-plan-review-browser-test",
	"pi-lifecycle-test", "pi-worker-test", "pi-diagnostics-test", "pi-request-monitor-test", "pi-request-monitor-browser-test", "pi-auth-test", "pi-relay-guard-test", "test-env-test",
	"test-integrity-test", "smoke-runner-test", "isolated-server-test",
	"model-config-preservation-test", "model-connectivity-test", "pi-workbench-test", "pi-stream-state-test",
	"session-export-protocol-test", "settings-test", "context-edit-contract-test",
	"extension-ui-test", "model-sources-protocol-test", "pi-extension-test",
	"client-eviction-test", "session-413-test", "switch-session-background-test",
	"system-prompt-test", "slash-commands-test", "tool-text-continue-test",
	"steer-queue-smoke", "left-panel-delete-test", "conv-cwd-test",
	"title-jsonl-test", "snapshot-delta-test", "file-upload-test",
	"image-paste-test", "projects-test", "commands-test",
	"edit-reask-test", "edit-attachments-test", "tool-status-test",
	"terminal-workspace-scope-test", "node-workbench-test", "node-terminal-pty-test",
	"notes-test", "playground-test", "playground-methods-test",
	"automatic-thinking-entries-test", "playground-chat-test", "playground-model-admission-test", "playground-shared-model-test",
	"playground-python-tools-test", "project-workspaces-test", "shared-workspaces-test",
	"app-updater-test", "desktop-server-auth-test", "ws-malformed-test",
	"security-headers-test", "token-env-leak-test", "embedded-browser-frames-test", "embedded-browser-test",
	"file-editor-protocol-test", "current-file-protocol-test", "plugin-cwd-test",
	"plugin-http-test", "plugin-settings-test", "plugin-test",
	"plugin-update-test", "preview-test", "quiesce-test",
	"recursive-watch-test", "restart-handoff-test", "scm-features-test",
	"node-agent-test", "pi-web-screenshot-test", "pi-host-tools-test", "pi-remote-test", "remote-node-picker-browser-test",
	"ssh-plugin-test", "terminal-smoke-test", "version-handshake-test",
	"vscode-editor-plugin-test",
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
