/* Smoke test: chat-input slash commands.
 *   - slash_commands catalog arrives on attach and on get_commands (builtin +
 *     extension + prompt template + skill commands).
 *   - Native commands (/new /model /cwd /help …) are intercepted
 *     server-side in AgentService.prompt() and never hit the SDK.
 *   - Non-native slash text falls through to the SDK prompt (no interception).
 *
 * Run:  node slash-commands-test.mjs
 */
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

// fileURLToPath: URL.pathname 在 Windows 下是 /E:/... 形式，直接当 cwd 会失败
const REPO_ROOT = fileURLToPath(new globalThis.URL("../", import.meta.url));

// Unique per run — a persisted lastCwd from a previous run would restore /tmp
// on attach and change the /cwd assertions.
const CLIENT_ID = `slash-cmd-test-${Date.now()}`;
const PROJ = REPO_ROOT;

const NATIVE_NAMES = [
	"new",
	"model",
	"compact",
	"cwd",
	"resume",
	"reload",
	"help",
	"copy",
	"trace",
	"export",
	"trace-export",
];

function connect(port) {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
		const inbox = [];
		const waiters = [];
		ws.on("message", (d) => {
			let msg;
			try {
				msg = JSON.parse(d.toString());
			} catch {
				return;
			}
			const idx = waiters.findIndex((w) => w.pred(msg));
			if (idx >= 0) {
				const [w] = waiters.splice(idx, 1);
				w.resolve(msg);
			} else {
				inbox.push(msg);
			}
		});
		ws.on("open", () =>
			resolve({
				ws,
				send: (m) => ws.send(JSON.stringify(m)),
				wait: (pred, timeout = 30000) =>
					new Promise((res, rej) => {
						const i = inbox.findIndex(pred);
						if (i >= 0) {
							res(inbox.splice(i, 1)[0]);
							return;
						}
						const t = setTimeout(
							() => rej(new Error("timeout waiting for message")),
							timeout,
						);
						waiters.push({
							pred,
							resolve: (m) => {
								clearTimeout(t);
								res(m);
							},
						});
					}),
				close: () => ws.close(),
			}),
		);
		ws.on("error", reject);
	});
}

async function main() {
	// Build + boot the server on a dedicated port.
	try {
		execSync("npm run build", { cwd: PROJ, stdio: "ignore" });
	} catch {
		console.error("build failed");
		process.exit(1);
	}
	const root = mkdtempSync(join(tmpdir(), "piweb-slash-"));
	let harness;
	try {
		harness = await startIsolatedHarness({ env: { PI_WEB_CWD: REPO_ROOT, PI_WEB_DATA_DIR: join(root, "data"), PI_CODING_AGENT_DIR: join(root, "agent") } });
		await checkCommands(await connect(harness.port), root);
	} finally {
		await harness?.stop();
		rmSync(root, { recursive: true, force: true });
	}
}

async function checkCommands(c, root) {
	c.send({ type: "hello", clientId: CLIENT_ID });
	await c.wait((m) => m.type === "ready");

	// --- 1. catalog arrives on attach ---
	const cat = await c.wait((m) => m.type === "slash_commands");
	const names = new Set(cat.commands.map((x) => x.name));
	const missing = NATIVE_NAMES.filter((n) => !names.has(n));
	if (cat.commands.some(command => command.source === "builtin" && command.name === "thinking")) throw new Error("Retired thinking control is still advertised");
	if (missing.length > 0) {
		throw new Error(`FAIL: builtin commands missing: ${missing.join(", ")}`);
	}
	const bySource = {};
	for (const cmd of cat.commands) {
		bySource[cmd.source] = (bySource[cmd.source] ?? 0) + 1;
	}
	console.log(
		`[1] catalog on attach: ${cat.commands.length} commands`,
		JSON.stringify(bySource),
	);
	if (cat.commands.length < NATIVE_NAMES.length) {
		throw new Error("FAIL: catalog smaller than the native set");
	}

	// --- 2. get_commands re-request works ---
	c.send({ type: "get_commands" });
	const cat2 = await c.wait((m) => m.type === "slash_commands");
	if (cat2.commands.length !== cat.commands.length) {
		throw new Error(
			`FAIL: get_commands returned ${cat2.commands.length}, expected ${cat.commands.length}`,
		);
	}
	console.log(`[2] get_commands re-request: ${cat2.commands.length} commands`);

	c.send({ type: "prompt", text: "/thinking high" });
	await c.wait(m => m.type === "notice" && m.text.includes("手动思考档位已移除"), 6000);

	// --- 3. native /cwd (valid + invalid) --- 跨平台：用临时目录而非 mac 专属的 /tmp
	const TMP_CWD = mkdtempSync(join(root, "cwd-"));
	const norm = (p) => p.replace(/\\/g, "/");
	c.send({ type: "prompt", text: `/cwd ${TMP_CWD}` });
	// 协议 v2：动作后的快照可能是全量 snapshot，也可能是 snapshot_delta
	// （light state 同样携带 cwd）——两者都必须接受（见 conv-cwd-test 写法）。
	await c.wait(m => (m.type === "snapshot" || m.type === "snapshot_delta") &&
		norm(m.state?.cwd ?? "") === norm(TMP_CWD) && m.state.cwdEvents?.some(event => norm(event.cwd) === norm(TMP_CWD)));
	console.log(`[3] /cwd valid → ${TMP_CWD}`);

	c.send({ type: "prompt", text: "/cwd /nonexistent-zzz" });
	const cwdBad = await c.wait((m) => m.type === "notice" && m.text.includes("切换工作目录失败"), 6000);
	if (!cwdBad.text.includes("切换工作目录失败")) {
		throw new Error("FAIL: /cwd invalid path should notice an error");
	}
	console.log(`[4] /cwd invalid → ${cwdBad.text}`);

	// --- 4. native /model with no match ---
	c.send({ type: "prompt", text: "/model 这个模型必然不存在xyz" });
	const modelBad = await c.wait((m) => m.type === "notice" && m.text.includes("没有匹配到模型"), 6000);
	if (!modelBad.text.includes("没有匹配到模型")) {
		throw new Error("FAIL: /model no-match should notice an error");
	}
	console.log(`[5] /model no-match → ${modelBad.text}`);

	// --- 5. native /help is swallowed (no prompt-send failure) ---
	c.send({ type: "prompt", text: "/help" });
	const leak = await c.wait(
		(m) => m.type === "notice" && m.text.includes("提示发送失败"),
		3000,
	).catch(() => null);
	if (leak) {
		throw new Error("FAIL: /help leaked to the SDK prompt");
	}
	console.log("[6] /help intercepted, no SDK leak");

	// --- 6. /new resets the current conversation and emits its summary ---
	c.send({ type: "prompt", text: "/new", requestId: "new-command" });
	await c.wait(m => m.type === "prompt_result" && m.requestId === "new-command");
	const newChat = await c.wait((m) => m.type === "conversations", 6000);
	if (!newChat.activeId) {
		throw new Error("FAIL: /new did not emit the current conversation");
	}
	console.log(`[7] /new → active conversation ${newChat.activeId.slice(0, 8)}…`);

	// --- 8. /reload re-discovers resources and re-pushes the catalog ---
	// Like the browser, wait for the newly bound file's asynchronous validation
	// before issuing a command that can write settings/session entries.
	c.send({ type: "get_state" });
	await c.wait(m => (m.type === "snapshot" || m.type === "snapshot_delta") && norm(m.state?.cwd ?? "") === norm(TMP_CWD) && m.state?.tree?.verifying === false);
	const reloadRequestId = `reload-${Date.now()}`;
	c.send({ type: "prompt", text: "/reload", requestId: reloadRequestId });
	const running = await c.wait((m) => m.type === "reload_status" && m.requestId === reloadRequestId && m.phase === "running", 8000);
	if (!running.conversationId) throw new Error("FAIL: /reload running event lacks conversation identity");
	const catReloaded = await c.wait(
		(m) => m.type === "slash_commands",
		20000,
	);
	const done = await c.wait((m) => m.type === "reload_status" && m.requestId === reloadRequestId && m.phase === "done", 8000);
	if (done.conversationId !== running.conversationId || !Number.isFinite(done.durationMs) || !Number.isInteger(done.extensions) || !Number.isInteger(done.skills) || !Number.isInteger(done.prompts) || !Array.isArray(done.errors) || !Array.isArray(done.resources?.skills)) {
		throw new Error(`FAIL: /reload result incomplete: ${JSON.stringify(done)}`);
	}
	const namesAfterReload = new Set(catReloaded.commands.map((x) => x.name));
	const missingAfterReload = NATIVE_NAMES.filter((n) => !namesAfterReload.has(n));
	if (missingAfterReload.length > 0) {
		throw new Error(
			`FAIL: builtin commands missing after /reload: ${missingAfterReload.join(", ")}`,
		);
	}
	console.log(
		`[8] /reload → catalog re-pushed (${catReloaded.commands.length} commands), extensions=${done.extensions}, skills=${done.skills}, prompts=${done.prompts}, errors=${done.errors.length}`,
	);

	c.close();
	console.log("\n✅ SLASH-COMMAND CHECKS PASSED");
}

main().catch((e) => {
	console.error("❌", e.message);
	process.exit(1);
});
