/**
 * node-pty compatibility patches for Node `--watch` and Windows ConPTY.
 *
 * Node's `--watch` mode (the dev script runs `node --watch --import tsx`)
 * pushes `watch:require` / `watch:import` messages over the IPC channels of
 * spawned worker threads AND forked child processes to track module
 * dependencies. node-pty 1.1.0 does not recognize these and mishandles them in
 * two places:
 *
 *  · windowsConoutConnection.js — logs every unknown worker message via
 *    `console.warn`, producing hundreds of "Unexpected ConoutWorkerMessage"
 *    lines per terminal (the SCM panel's hidden query PTY triggers it on every
 *    git-view open).
 *  · windowsPtyAgent.js — the kill path's `_getConsoleProcessList()` treats ANY
 *    message from the forked console-list agent as its reply; a watch message
 *    has no `consoleProcessList` property, so `message.consoleProcessList` is
 *    undefined and the `.forEach` on it crashes the server.
 *
 * Both are benign protocol noise: the ConPTY worker only ever sends its READY
 * sentinel and the agent only sends `{ consoleProcessList }` — both of which
 * node-pty handles. These patches make node-pty ignore unrelated IPC traffic.
 * The console-list helper also needs to report an empty list when a shell has
 * already exited: node-pty 1.1.0 lets AttachConsole throw at module scope,
 * producing an uncaught stack trace and making its parent wait five seconds.
 *
 * IMPORTANT: this module MUST be imported before node-pty (see terminals.ts) —
 * it rewrites the installed copies on disk so the subsequently-compiled
 * node-pty modules contain the fixed handlers. Best-effort and idempotent
 * (checks before rewriting), mirroring the spawn-helper chmod self-heal; a
 * read-only node_modules or a different node-pty version just skips the patch
 * (the runtime console.warn filter in terminals.ts still guards the flood).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

/** Absolute path of the installed node-pty package root, or null. */
function ptyPackageDir(): string | null {
	try {
		// require.resolve("node-pty") → <pkg>/lib/index.js → package root is two up.
		return dirname(dirname(require.resolve("node-pty")));
	} catch {
		return null;
	}
}

/** Idempotently replace one code fragment in a node-pty source file. */
function patchFile(
	pkgDir: string,
	rel: string,
	find: string,
	replace: string,
): void {
	try {
		const file = join(pkgDir, rel);
		if (!existsSync(file)) return;
		const src = readFileSync(file, "utf8");
		if (src.includes(replace)) return; // already patched
		if (!src.includes(find)) return; // unexpected content — leave alone
		writeFileSync(file, src.replace(find, replace), "utf8");
	} catch {
		// best-effort — the runtime console.warn filter still guards the flood
	}
}

function applyPatches(): void {
	const pkgDir = ptyPackageDir();
	if (!pkgDir) return;
	// 1. ConoutConnection: ignore unknown worker messages instead of warning.
	patchFile(
		pkgDir,
		"lib/windowsConoutConnection.js",
		"console.warn('Unexpected ConoutWorkerMessage', message);",
		"break; // pi-harness: ignore Node --watch worker messages",
	);
	// 2. windowsPtyAgent kill path: only accept a real console-list reply
	//    (watch messages arrive first on the fork channel and carry no
	//    consoleProcessList — previously resolved undefined and crashed).
	patchFile(
		pkgDir,
		"lib/windowsPtyAgent.js",
		"agent.on('message', function (message) {\n                clearTimeout(timeout);\n                resolve(message.consoleProcessList);\n            });",
		[
			"            agent.on('message', function (message) {",
			"                // pi-harness: ignore Node --watch messages on the fork channel",
			"                if (message && Array.isArray(message.consoleProcessList)) {",
			"                    clearTimeout(timeout);",
			"                    resolve(message.consoleProcessList);",
			"                }",
			"            });",
		].join("\n"),
	);
	// 3. A shell may exit before the console-list helper attaches. Always reply
	//    to the parent so a normal terminal close cannot print an uncaught error
	//    or hold its cleanup path for the full five-second fallback timeout.
	patchFile(
		pkgDir,
		"lib/conpty_console_list_agent.js",
		"var consoleProcessList = getConsoleProcessList(shellPid);\nprocess.send({ consoleProcessList: consoleProcessList });",
		[
			"try {",
			"    var consoleProcessList = getConsoleProcessList(shellPid);",
			"    process.send({ consoleProcessList: consoleProcessList });",
			"} catch (error) {",
			"    if (!error || error.message !== 'AttachConsole failed') throw error;",
			"    // pi-harness: the console may already be gone during ConPTY teardown",
			"    process.send({ consoleProcessList: [] });",
			"}",
		].join("\n"),
	);
}

applyPatches();

// node-pty 1.1.0 drains a naturally exited ConPTY's output, then destroys
// its output socket. Its pipe worker still listens for connections and keeps
// Node alive. Release it after the final drain, including in read-only installs.
if (process.platform === "win32") {
	interface ConptyAgent {
		_useConptyDll: boolean;
		_inSocket: { destroy(): void };
		_conoutSocketWorker: { dispose(): void };
		_cleanUpProcess(): void;
	}
	const { WindowsPtyAgent } = require("node-pty/lib/windowsPtyAgent.js") as {
		WindowsPtyAgent: { prototype: ConptyAgent };
	};
	const cleanup = WindowsPtyAgent.prototype._cleanUpProcess;
	WindowsPtyAgent.prototype._cleanUpProcess = function () {
		cleanup.call(this);
		if (!this._useConptyDll) {
			this._inSocket.destroy();
			this._conoutSocketWorker.dispose();
		}
	};
}
