import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
// Exercise the shipped server with the shipped Electron runtime, without using
// the checkout's node_modules. No model calls or user configuration are needed.
import assert from "node:assert/strict";
import { fork, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, rmSync, realpathSync } from "node:fs";
import WebSocket from "ws";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { relative, isAbsolute } from "node:path";
import { testEnv } from "./lib/test-env.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";

const [executable, appRoot] = process.argv.slice(2).map((p) => realpathSync(resolve(p)));
assert(executable && appRoot, "Usage: node tests/packaged-server-start-test.mjs <executable> <resources/app>");
assert(existsSync(join(appRoot, ".github/release-notes/v3.0.0.md")), "Missing the offline upgrade and rollback guide");
assert(!existsSync(join(appRoot, "extensions")), "Desktop must not ship application extensions");
assert(!existsSync(join(appRoot, ".context-eval")), "Desktop must not ship local evaluation data");
for (const directory of [".claude", ".playwright-mcp", ".scratch", ".pi", ".pi-web", ".pi-web-desktop", ".omp", ".env", "tests"]) {
	assert(!existsSync(join(appRoot, directory)), `Desktop must not ship local development directory ${directory}`);
}
assert(!JSON.parse(readFileSync(join(appRoot, "package.json"), "utf8")).pi?.extensions?.length, "Desktop must not declare application extensions");
// A checkout-local package can otherwise hide missing runtime dependencies by
// resolving them from the repository's parent node_modules directory.
const packagedRequire = createRequire(join(appRoot, "package.json"));
for (const name of ["unified", "remark-parse", "@vscode/ripgrep", "@lezer/python", "typescript"]) {
	const resolved = packagedRequire.resolve(name);
	const inside = relative(appRoot, resolved);
	assert(!isAbsolute(inside) && inside !== ".." && !inside.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`), `${name} must resolve inside the packaged app: ${resolved}`);
}
for (const name of ["pi-ai", "pi-coding-agent"]) {
	const sdk = join(appRoot, "node_modules", "@earendil-works", name);
	assert.equal(JSON.parse(readFileSync(join(sdk, "package.json"), "utf8")).version, "1.10.0");
}
const ptyFiles = ["windowsConoutConnection.js", "windowsPtyAgent.js", "conpty_console_list_agent.js"];
const ptyContents = () => ptyFiles.map(name => readFileSync(join(appRoot, "node_modules/node-pty/lib", name), "utf8"));
const before = ptyContents();
if (process.platform === "win32") {
	for (const text of before) assert.match(text, /pi-harness:/, "ConPTY helpers must be patched at build time");
}
const playgroundMethods = pathToFileURL(join(appRoot, "dist/server/playground-methods.js")).href;
execFileSync(executable, ["--input-type=module", "--eval", `
	import assert from 'node:assert/strict';
	const { discoverPythonMethods } = await import(${JSON.stringify(playgroundMethods)});
	const { methods } = discoverPythonMethods('def add(a: int, b: int):\\n    return a + b\\n');
	assert.equal(methods.length, 1);
	assert.equal(methods[0].id, 'add(a,b)');
`], {
	env: { ...testEnv(), ELECTRON_RUN_AS_NODE: "1", NODE_PATH: "", NODE_OPTIONS: "" },
	timeout: 30000,
	stdio: "pipe",
});
console.log("PASS packaged Python function discovery runs in the shipped runtime");
const { rgPath } = packagedRequire("@vscode/ripgrep");
const rgRelative = relative(appRoot, rgPath);
assert(existsSync(rgPath) && !isAbsolute(rgRelative) && !rgRelative.startsWith(".."), "ripgrep binary must be shipped inside the app");
assert.match(execFileSync(rgPath, ["--version"], { encoding: "utf8", timeout: 10000 }), /ripgrep/);
console.log("PASS packaged ripgrep binary runs without a system installation");
const { agentRuntimeEnvironment, desktopPythonEnvironment, desktopServerExecutable } = await import(pathToFileURL(join(appRoot, "electron/agent-runtime-env.mjs")).href);
const serverExecutable = desktopServerExecutable(executable);
assert.equal(agentRuntimeEnvironment(appRoot, "", serverExecutable).PI_WEB_NODE_RUNTIME, serverExecutable);
if (process.platform === "win32") {
	const subsystem = file => {
		const bytes = readFileSync(file);
		return bytes.readUInt16LE(bytes.readUInt32LE(0x3c) + 24 + 68);
	};
	assert.equal(subsystem(executable), 2, "The desktop launcher must remain a GUI application");
	assert.equal(subsystem(serverExecutable), 3, "The TUI must inherit console handles from ConPTY");
}
const runtime = desktopPythonEnvironment(resolve(appRoot, ".."), "");
execFileSync(executable, ["--input-type=module", "--eval", `
	import assert from 'node:assert/strict';
	import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
	import { tmpdir } from 'node:os';
	import { join } from 'node:path';
	import { notebookKernels } from './dist/server/notebook-kernel.js';
	const dir = mkdtempSync(join(tmpdir(), 'pi bundled notebook '));
	const kernels = notebookKernels(dir);
	try {
		const run = code => kernels.request('first', join(dir, 'example.md'), 'notebook-run', code);
		await run('answer = 6 * 7');
		assert.equal((await run('answer')).outputs[0].data['text/plain'], '42');
		const result = await run('import sys; print(sys.executable)');
		assert.equal(realpathSync(result.outputs[0].text.trim()), realpathSync(process.env.PI_WEB_PYTHON));
	} finally {
		await kernels.close();
		rmSync(dir, { recursive: true, force: true });
	}
`], {cwd:appRoot,env:{...testEnv(),...runtime,ELECTRON_RUN_AS_NODE:"1"},timeout:90000,stdio:"inherit"});
console.log("PASS fresh packaged Jupyter cells share the bundled interpreter");

// Jedi starts another Python process. Its cache must not change the sealed
// resources in the installed app, even when the current user owns the bundle.
const bytecode = () => readdirSync(resolve(appRoot, "../python"), { recursive: true }).filter(name => name.endsWith(".pyc")).sort();
const initialBytecode = bytecode();
execFileSync(executable, ["--input-type=module", "--eval", `
	import assert from 'node:assert/strict';
	import { analyzePython } from './dist/server/playground-python-language.js';
	const code = 'message = "hello"\\nmessage.upp';
	const python = { command: process.env.PI_WEB_PYTHON, args: [] };
	const result = await analyzePython(python, code, code.length, 'completion', new AbortController().signal);
	assert(result.items.some(item => item.label === 'upper'));
`], {
	cwd: appRoot, env: { ...testEnv(), ...runtime, ELECTRON_RUN_AS_NODE: "1", PYTHONDONTWRITEBYTECODE: "" },
	timeout: 60000, stdio: "inherit",
});
assert.deepEqual(bytecode(), initialBytecode, "Jedi must leave the installed Python tree unchanged");
console.log("PASS bundled Python completion without bytecode writes");
if (process.platform === "win32") {
	const helper = readFileSync(join(appRoot, "node_modules/node-pty/lib/conpty_console_list_agent.js"), "utf8");
	assert.match(helper, /pi-harness: the console may already be gone during ConPTY teardown/);
	console.log("PASS packaged node-pty includes the ConPTY cleanup patch");
}
const temp = mkdtempSync(join(tmpdir(), "pi-packaged-start-"));
const workspace = join(temp, "workspace");
mkdirSync(workspace);
// Use the packaged runtime and worker, not the checkout's SQLite reader.
const databasePath = join(workspace, "graph.db");
const database = new DatabaseSync(databasePath);
database.exec("CREATE TABLE nodes(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO nodes VALUES(1, 'packaged-sqlite')");
database.close();
await new Promise((resolve, reject) => {
	let settled = false;
	let workerOutput = "";
	const worker = fork(join(appRoot, "dist/server/sqlite-worker.js"), [], {
		execPath: executable, execArgv: [],
		env: { ...testEnv(), ELECTRON_RUN_AS_NODE: "1", NODE_PATH: "", NODE_OPTIONS: "" },
		stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "json",
	});
	const finish = (error) => {
		if (settled) return;
		settled = true;
		clearTimeout(timer);
		worker.kill();
		if (error) reject(new Error(`${error.message}\n${workerOutput}`)); else resolve();
	};
	const timer = setTimeout(() => finish(new Error("Packaged SQLite worker timed out")), 10000);
	worker.stderr.on("data", (chunk) => { workerOutput = (workerOutput + chunk).slice(-8000); });
	worker.once("error", finish);
	worker.once("exit", (code, signal) => finish(new Error(`Packaged SQLite worker exited: ${code ?? signal}`)));
	worker.once("message", (message) => {
		try {
			assert.equal(message.error, undefined);
			assert.equal(message.data.table, "nodes");
			assert.equal(message.data.rows[0][1].value, "packaged-sqlite");
			finish();
		} catch (error) { finish(error); }
	});
	worker.send({ absolute: databasePath, offset: 0 }, (error) => { if (error) finish(error); });
});
console.log("PASS packaged SQLite worker: table and row data");
const server = await startIsolatedHarness({
	executable: serverExecutable, cwd: workspace, args: [join(appRoot, "dist/server/index.js")], ipc: true, timeoutMs: 30000,
	env: {
		PI_WEB_NODE_RUNTIME: agentRuntimeEnvironment(appRoot, join(temp, "data"), serverExecutable).PI_WEB_NODE_RUNTIME,
		NODE_PATH: "",
		NODE_OPTIONS: "",
		ELECTRON_RUN_AS_NODE: "1",
		PI_WEB_CWD: workspace,
		PI_WEB_DATA_DIR: join(temp, "data"),
		PI_CODING_AGENT_DIR: join(temp, "home"),
		PI_WEB_PKG_ROOT: appRoot,
		PI_WEB_NO_BROWSER: "1",
		// An explicitly configured unavailable interpreter still reports an error.
		PI_WEB_PYTHON: join(temp, "missing-python"),
	},
});
const { port } = server;
try {
	const page = await fetch(`http://127.0.0.1:${port}/`);
	assert.equal(page.status, 200);
	assert.match(await page.text(), /<div id="root">/);
	const formatted = await fetch(`http://127.0.0.1:${port}/api/playground/format`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code: "def add(a, b):\n    return a + b\n" }),
		signal: AbortSignal.timeout(15000),
	});
	assert.equal(formatted.status, 503, "missing host Python must report unavailability without crashing the packaged server");
	assert.equal(typeof (await formatted.json()).error, "string");
	console.log("PASS packaged Python formatter reports missing host runtime");
	const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
	try {
		await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("Packaged session startup timed out")), 15000);
			ws.on("error", error => { clearTimeout(timer); reject(error); });
			ws.on("open", () => ws.send(JSON.stringify({ type: "hello", protocolVersion: PROTOCOL_VERSION, clientId: "packaged-local-extensions" })));
			ws.on("message", data => { if (JSON.parse(data).type === "snapshot") { clearTimeout(timer); resolve(); } });
		});
	} finally { ws.terminate(); }
	console.log(`PASS packaged server: ${appRoot}`);
} catch (error) {
	console.error(server.logs);
	throw error;
} finally {
	await server.stop();
	rmSync(temp, { recursive: true, force: true, maxRetries: 10 });
}

// Run the ordinary and restricted Wiki handshakes with the bundled Pi SDK.
execFileSync(process.execPath, [resolve("tests/pi-packaged-test.mjs"), appRoot, executable], {
	env: testEnv(), timeout: 180000, stdio: "inherit",
});
assert.deepEqual(ptyContents(), before, "Runtime must leave the signed application unchanged");
