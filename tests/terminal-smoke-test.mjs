import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
/* Smoke test: boots the real (compiled) server and exercises the terminal +
 * commands protocol over WebSocket (no browser needed).
 * Run:  npm run build:server && node terminal-smoke-test.mjs */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { scrubHostEnv } from "./lib/test-env.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import { installPtyProbe, probeCommand, probeOutput } from "./lib/terminal-probe.mjs";

scrubHostEnv();

const PORT = 20000 + Math.floor(Math.random() * 10000);
const workdir = mkdtempSync(join(tmpdir(), "piweb-term-"));
const workspaceId = realpathSync.native(workdir);
installPtyProbe(workdir);
const dataDir = mkdtempSync(join(tmpdir(), "piweb-term-data-"));
const agentDir = join(dataDir, "omp");
process.env.PORT = String(PORT);
process.env.PI_WEB_CWD = workdir;
Object.assign(process.env, profileEnv(dataDir, { settings: { tools: { commands: false } } }));


// realpathSync: fnm multishell shim 路径可能失效；fileURLToPath: URL.pathname 在 Windows 下非法
const NODE = realpathSync(process.execPath);
const REPO = fileURLToPath(new globalThis.URL("../", import.meta.url));

const server = spawn(
	NODE,
	[join(REPO, "dist", "server", "index.js")],
	{
		cwd: REPO,
		stdio: ["ignore", "pipe", "pipe"],
		detached: true, // own process group so we can kill the whole tree
	},
);
server.on("error", (e) => console.error("[srv spawn error]", e));
server.on("exit", (code) => console.error(`[srv exited early: ${code}]`));
server.stdout.on("data", (d) => process.stdout.write(`[srv] ${d}`));
let serverStderr = "";
server.stderr.on("data", (d) => {
	serverStderr += d.toString();
	process.stdout.write(`[srv!] ${d}`);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return true;
		await sleep(50);
	}
	return Boolean(predicate());
}
let passed = 0;
const check = (name, cond) => {
	if (cond) {
		passed++;
		console.log(`  ✓ ${name}`);
	} else {
		console.log(`  ✗ FAIL: ${name}`);
		process.exitCode = 1;
	}
};

async function waitServer() {
	for (let i = 0; i < 120; i++) {
		try {
			const r = await fetch(`http://localhost:${PORT}/api/health`);
			if (r.ok && (await r.json()).pid === server.pid) return;
		} catch {
			/* not up yet */
		}
		await sleep(250);
	}
	throw new Error("server did not start");
}

const outputs = new Map(); // terminalId -> accumulated text
const exits = new Map(); // terminalId -> exitCode
let commandsReply = null;
let sessionsReply = null; // sessions list
let snapshotReply = null;
let terminalList = null; // latest terminal_list payload
const notices = []; // notice texts from the server
const probeRan = (id, marker) => (outputs.get(id) ?? "").includes(probeOutput(marker));
const isLive = id => terminalList?.terminals.some(item => item.id === id && item.running);

async function main() {
	await waitServer();
	console.log("server up");

	const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
	const open = new Promise((res, rej) => {
		ws.on("open", res);
		ws.on("error", rej);
	});
	ws.on("message", (data) => {
		let msg;
		try {
			msg = JSON.parse(data.toString());
		} catch {
			return;
		}
		if (msg.type === "terminal_output") {
			outputs.set(
				msg.terminalId,
				(outputs.get(msg.terminalId) ?? "") + msg.data,
			);
		}
		if (msg.type === "terminal_exit") exits.set(msg.terminalId, msg.exitCode);
		if (msg.type === "terminal_list") terminalList = msg;
		if (msg.type === "commands") commandsReply = msg;
		if (msg.type === "sessions") sessionsReply = msg.sessions;
		if (msg.type === "snapshot") snapshotReply = msg.state;
		if (msg.type === "snapshot_delta" && snapshotReply?.rev === msg.baseRev) snapshotReply = msg.state;
		if (msg.type === "notice") notices.push(msg.text);
	});
	const send = (m) => ws.send(JSON.stringify(m));

	await open;
	console.log("ws connected");

	send({ type: "hello", protocolVersion: PROTOCOL_VERSION, clientId: "smoke-test-client" });

	await new Promise((res, rej) => {
		const timer = setTimeout(
			() => rej(new Error("timed out waiting for ready")),
			30000,
		);
		ws.on("message", (d) => {
			try {
				if (JSON.parse(d.toString()).type === "ready") {
					clearTimeout(timer);
					res();
				}
			} catch {
				/* ignore */
			}
		});
	});
	console.log("ready received");
	check("Pi has bound the isolated model and read tool", await waitFor(() =>
		snapshotReply?.runtime?.ready && snapshotReply.model?.id === "unused" && snapshotReply.tools.includes("read"), 30000));
	check("agent has no WebUI terminal tools", !snapshotReply.tools.some(name => name.startsWith("terminal_")));
	check("native file tools are available", ["read", "edit", "write"].every(name => snapshotReply.tools.includes(name)));

	// -- commands: list (fresh dir -> empty), save, list again -----------------
	send({ type: "list_commands" });
	await waitFor(() => commandsReply !== null);
	check(
		"list_commands returns empty list",
		commandsReply?.commands?.length === 0,
	);
	check(
		"commands path is <cwd>/.pi/commands.json",
		commandsReply?.path === join(workdir, ".pi", "commands.json"),
	);

	send({
		type: "save_commands",
		commands: [
			{ name: "dev", command: "echo DEV && ls", cwd: "${pwd}" },
			{ name: "pwd-test", command: "pwd", cwd: "${pwd}/sub" },
		],
	});
	check("save_commands persisted", await waitFor(() => commandsReply?.commands?.length === 2));
	const { readFileSync, existsSync } = await import("node:fs");
	check(
		"commands.json written on disk",
		existsSync(join(workdir, ".pi", "commands.json")),
	);
	let onDisk = null;
	try {
		onDisk = JSON.parse(
			readFileSync(join(workdir, ".pi", "commands.json"), "utf8"),
		);
	} catch {
		onDisk = null;
	}
	check(
		"disk format is {commands:[...]}",
		onDisk !== null &&
			Array.isArray(onDisk.commands) &&
			onDisk.commands[0].name === "dev",
	);

	// Folder references are checked against the actual provider request in
	// slash-commands-test. A JSONL file inside the legacy data directory must be ignored.
	{
		const { writeFileSync, mkdirSync } = await import("node:fs");
		const safePath = `--${workdir.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
		const tuiDir = join(agentDir, "sessions", safePath);
		const tuiFile = join(
			tuiDir,
			"2026-08-04T00-00-00-000Z_tui-smoke-test.jsonl",
		);
		mkdirSync(tuiDir, { recursive: true });
		writeFileSync(
			tuiFile,
			[
				JSON.stringify({
					type: "session",
					version: 3,
					id: "tui-smoke-test",
					timestamp: "2026-08-04T00:00:00.000Z",
					cwd: workdir,
				}),
				JSON.stringify({
					type: "message",
					id: "m1",
					parentId: null,
					timestamp: "2026-08-04T00:00:01.000Z",
					message: {
						role: "user",
						content: [{ type: "text", text: "TUI 会话标题" }],
						timestamp: 1722700801000,
					},
				}),
			].join("\n") + "\n",
		);
		// Clean up the fabricated session on exit (best effort).
		process.on("exit", () => {
			try {
				rmSync(tuiFile, { force: true });
				rmSync(tuiDir, { recursive: true, force: true });
			} catch {
				/* ignore */
			}
		});
		sessionsReply = null;
		send({ type: "list_sessions" });
		await waitFor(() => sessionsReply !== null);
		check(
			"legacy history is isolated from Pi conversations",
			Array.isArray(sessionsReply) && !sessionsReply.some(
				(s) => s.path === tuiFile || s.firstMessage === "TUI 会话标题",
			),
		);
	}

	// -- plain terminal --------------------------------------------------------
	const t1 = "t-1";
	send({
		type: "terminal_create",
		terminalId: t1,
		cwd: workdir,
		cols: 80,
		rows: 24,
	});
	check("terminal_list identifies the canonical workspace and live terminal", await waitFor(() => terminalList?.workspaceId === workspaceId && isLive(t1)));
	send({ type: "terminal_input", terminalId: t1, data: probeCommand("manual") + "\r" });
	check(
		"input executes through PTY",
		await waitFor(() => probeRan(t1, "manual")),
	);

	send({ type: "terminal_resize", terminalId: t1, cols: 100, rows: 40 });
	await sleep(200);

	// -- run_command with ${pwd} ----------------------------------------------
	const t2 = "t-2";
	send({
		type: "run_command",
		terminalId: t2,
		command: { name: "dev", command: probeCommand("run"), cwd: "${pwd}" },
		cols: 80,
		rows: 24,
	});
	check(
		"run_command banner shown",
		await waitFor(() => (outputs.get(t2) ?? "").includes("> " + probeCommand("run"))),
	);
	check("${pwd} resolved to session cwd", await waitFor(() => probeRan(t2, "run")));

	// -- re-run: run_command on an existing terminal restarts it in place ------
	send({
		type: "run_command",
		terminalId: t2,
		command: { name: "dev", command: probeCommand("restart"), cwd: "${pwd}" },
		cols: 80,
		rows: 24,
	});
	check("re-run banner appears", await waitFor(() => (outputs.get(t2) ?? "").includes("> " + probeCommand("restart"))));
	check("re-run executed", await waitFor(() => probeRan(t2, "restart")));
	// The replacement shell must accept input (a live PTY, not the killed one).
	send({
		type: "terminal_input",
		terminalId: t2,
		data: probeCommand("interactive") + "\r",
	});
	check(
		"restarted shell accepts input",
		await waitFor(() => probeRan(t2, "interactive")),
	);

	// -- rename: user-facing tab label only, never restarts the PTY ------------
	send({ type: "terminal_rename", terminalId: t2, title: "  我的 终端  " });
	check(
		"terminal_rename updates the tab title (trimmed)",
		await waitFor(() => terminalList?.terminals?.some((item) => item.id === t2 && item.title === "我的 终端")),
	);
	const beforeRename = outputs.get(t2) ?? "";
	send({ type: "terminal_input", terminalId: t2, data: probeCommand("renamed") + "\r" });
	check(
		"renamed tab keeps the same live PTY",
		await waitFor(() => probeRan(t2, "renamed")) &&
			(outputs.get(t2) ?? "").startsWith(beforeRename),
	);
	send({ type: "terminal_rename", terminalId: t2, title: "   " });
	await sleep(400);
	check(
		"blank rename is ignored",
		terminalList?.terminals?.some((item) => item.id === t2 && item.title === "我的 终端") ?? false,
	);
	send({ type: "terminal_rename", terminalId: "does-not-exist", title: "x" });
	await sleep(300);
	check(
		"rename of an unknown terminal is a no-op",
		!terminalList?.terminals?.some((item) => item.id === "does-not-exist"),
	);

	// -- kill / exit -----------------------------------------------------------
	send({ type: "terminal_kill", terminalId: t1 });
	check("terminal_kill emits exit", await waitFor(() => exits.has(t1)));

	send({ type: "terminal_input", terminalId: t2, data: "exit\r" });
	check("shell exit emits terminal_exit", await waitFor(() => exits.get(t2) === 0));
	// Exited PTYs leave the live map: the same name can be created again and
	// accepts input, proving exited entries do not consume the terminal limit.
	send({
		type: "terminal_create",
		terminalId: t2,
		cwd: workdir,
		cols: 80,
		rows: 24,
	});
	send({ type: "terminal_input", terminalId: t2, data: probeCommand("reused") + "\r" });
	check("exited terminal name can be reused", await waitFor(() => probeRan(t2, "reused")));
	send({ type: "terminal_kill", terminalId: t2 });

	// The command-list spawn path must enforce the same live-terminal cap as
	// terminal_create; otherwise unique browser IDs could bypass the limit.
	const capIds = Array.from({ length: 16 }, (_, i) => `cap-${i}`);
	for (const id of capIds) {
		send({ type: "terminal_create", terminalId: id, cwd: workdir, cols: 40, rows: 12 });
	}
	check("all live slots are occupied before testing overflow", await waitFor(() => capIds.every(isLive)));
	const beforeOverflow = notices.length;
	send({
		type: "run_command",
		terminalId: "cap-overflow",
		command: { name: "overflow", command: "echo SHOULD_NOT_RUN", cwd: "${pwd}" },
		cols: 40,
		rows: 12,
	});
	check("run_command enforces terminal limit", await waitFor(() => notices.slice(beforeOverflow).some((text) => text.includes("终端数量已达上限"))));
	for (const id of capIds) send({ type: "terminal_kill", terminalId: id });

	// -- key encoding (pure + byte-exact) ------------------------------------
	// Named keys must NEVER fall back to Ctrl+<first letter> — the old bug
	// turned Ctrl+ArrowUp into Ctrl+A (0x01) and Ctrl+Enter into Ctrl+E (0x05).
	// Pin the exact escape sequences so a regression fails loudly.
	{
		const { encodeTerminalKey } = await import("../dist/server/terminals.js");
		const enc = (key, modifiers) => encodeTerminalKey(key, modifiers);
		const bytes = (r) => ("data" in r ? r.data : `ERROR:${r.error}`);
		check("Ctrl+ArrowUp = ESC[1;5A (not Ctrl+A)", bytes(enc("ArrowUp", { ctrl: true })) === "\x1b[1;5A");
		check("Ctrl+Enter = ESC[13;5u (not Ctrl+E)", bytes(enc("Enter", { ctrl: true })) === "\x1b[13;5u");
		check("Ctrl+ArrowRight = ESC[1;5C", bytes(enc("ArrowRight", { ctrl: true })) === "\x1b[1;5C");
		check("plain ArrowUp stays ESC[A", bytes(enc("ArrowUp")) === "\x1b[A");
		check("Alt+ArrowUp = ESC[1;3A", bytes(enc("ArrowUp", { alt: true })) === "\x1b[1;3A");
		check("Ctrl+Shift+ArrowUp = ESC[1;6A", bytes(enc("ArrowUp", { ctrl: true, shift: true })) === "\x1b[1;6A");
		check("Shift+Tab = ESC[9;2u", bytes(enc("Tab", { shift: true })) === "\x1b[9;2u");
		check("plain Enter stays CR", bytes(enc("Enter")) === "\r");
		check("Ctrl+C = 0x03", bytes(enc("c", { ctrl: true })) === "\x03");
		check("Alt+c = ESC c", bytes(enc("c", { alt: true })) === "\x1bc");
		check("unsupported key reports an error", "error" in enc("F20"));
		check("Ctrl on a non-letter reports an error", "error" in enc("ü", { ctrl: true }));
	}

	// -- id validation must apply to EVERY spawn path ------------------------
	// Both the browser terminal panel (terminal_create) and the command list
	// (run_command) share the same id rules — a bad id must be rejected with
	// the standard error notice on either path.
	{
		const before = notices.length;
		send({ type: "terminal_create", terminalId: "bad id!", cwd: workdir, cols: 40, rows: 12 });
		send({
			type: "run_command",
			terminalId: "bad id!",
			command: { name: "x", command: "echo NOPE", cwd: "${pwd}" },
			cols: 40,
			rows: 12,
		});
		await waitFor(() => notices.slice(before).filter((n) => n.includes("终端名称无效")).length >= 2);
		check(
			"terminal_create + run_command both reject an invalid id",
			notices.slice(before).filter((n) => n.includes("终端名称无效")).length >= 2,
		);
	}

	// -- the cap also holds for history (exited) ids at run_command ----------
	// 16 live terminals + an exited id in history: re-running the exited id must
	// be rejected — history does not reserve a slot (spawning would create a
	// 17th live PTY). This closes the "unique id spawns forever" hole on the
	// command-list path.
	{
		const histIds = Array.from({ length: 16 }, (_, i) => `hist-${i}`);
		for (const id of histIds) {
			send({ type: "terminal_create", terminalId: id, cwd: workdir, cols: 40, rows: 12 });
		}
		check("history fixture starts with 16 live terminals", await waitFor(() => histIds.every(isLive)));
		send({ type: "terminal_input", terminalId: "hist-0", data: probeCommand("history") + "\r" });
		check("history terminal accepts input at capacity", await waitFor(() => probeRan("hist-0", "history")));
		send({ type: "terminal_input", terminalId: "hist-0", data: "exit 0\r" }); // → history
		check("hist-0 exited and moved to history", await waitFor(() => exits.get("hist-0") === 0));
		send({ type: "terminal_create", terminalId: "hist-fill", cwd: workdir, cols: 40, rows: 12 }); // back to 16 live
		check("replacement refills the live slots", await waitFor(() => isLive("hist-fill") && histIds.slice(1).every(isLive)));
		const before = notices.length;
		send({
			type: "run_command",
			terminalId: "hist-0",
			command: { name: "hb", command: "echo HIST_BYPASS_SHOULD_NOT_RUN", cwd: "${pwd}" },
			cols: 40,
			rows: 12,
		});
		check(
			"run_command of an exited id at the cap is rejected",
			await waitFor(() => notices.slice(before).some((n) => n.includes("终端数量已达上限"))),
		);
		for (const id of histIds) send({ type: "terminal_kill", terminalId: id });
		send({ type: "terminal_kill", terminalId: "hist-fill" });
	}

	send({ type: "terminal_input", terminalId: "nope", data: "x" });
	send({ type: "terminal_resize", terminalId: "nope", cols: 10, rows: 10 });
	commandsReply = null;
	send({ type: "list_commands" });
	check("server answers a fresh request after bogus messages", await waitFor(() =>
		commandsReply?.commands?.length === 2 && commandsReply.commands[0].name === "dev"));
	check("ConPTY cleanup has no uncaught AttachConsole error", !serverStderr.includes("AttachConsole failed"));

	ws.close();
	await sleep(300);
	console.log(`\n${passed} checks passed`);
	process.exit(process.exitCode ?? 0);
}

process.on("unhandledRejection", (err) => {
	console.error("UNHANDLED REJECTION:", err);
	process.exitCode = 1;
});

main().catch((err) => {
	console.error("TEST ERROR:", err);
	process.exitCode = 1;
	process.exit(1);
});

// Ensure the spawned server dies even on early crashes.
process.on("exit", () => {
	try {
		const running = server.pid && server.exitCode === null && server.signalCode === null;
		if (running && process.platform === "win32") {
			// A lingering server holds ssh2's native cpu-features binding open and
			// makes Electron's subsequent rebuild fail to unlink cpufeatures.node.
			// taskkill waits for the complete child tree before this test returns.
			spawnSync("taskkill", ["/PID", String(server.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 10000 });
		} else if (running) {
			process.kill(-server.pid, "SIGKILL");
		}
	} catch {
		/* already gone */
	}
	try {
		rmSync(workdir, { recursive: true, force: true });
		rmSync(dataDir, { recursive: true, force: true });
	} catch {
		/* best effort */
	}
});
