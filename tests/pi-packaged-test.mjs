/** Use only the shipped server, SDK and CLI. The provider is a loopback fixture. */
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { packagedEnv } from "./lib/packaged-env.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { scriptedProvider } from "./lib/pi-contract-provider.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import { terminal } from "./lib/pi-terminal.mjs";
import { connectWorkbench, requestToolNames, textOf } from "./lib/pi-workbench.mjs";

const [appArg, executableArg] = process.argv.slice(2);
assert(appArg && executableArg, "Pass the packaged Resources/app folder and Electron executable");
const root = await realpath(resolve(appArg));
const { desktopServerExecutable } = await import(pathToFileURL(join(root, "electron/agent-runtime-env.mjs")).href);
const executable = await realpath(desktopServerExecutable(resolve(executableArg)));
const sdk = join(root, "node_modules/@earendil-works");
const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
for (const name of ["pi-coding-agent", "pi-ai"]) {
	const path = await realpath(join(sdk, name, "package.json"));
	const inside = relative(root, path);
	assert(!isAbsolute(inside) && !inside.startsWith(".."), "Expected an SDK inside the application");
	assert.equal(manifest.dependencies["@earendil-works/" + name], "1.10.0");
	assert.equal(JSON.parse(await readFile(path, "utf8")).version, "1.10.0");
}
for (const file of ["dist/bundle/cli.js", "README.md", "docs/cli.md", "examples/README.md"]) {
	await access(join(sdk, "pi-coding-agent", file));
}
for (const obsolete of ["runtime", "dist/server/omp", "node_modules/@oh-my-pi"]) {
	await assert.rejects(access(join(root, obsolete)), { code: "ENOENT" });
}

const temp = await realpath(await mkdtemp(join(tmpdir(), "pi-packaged-")));
const cwd = join(temp, "Pi 测试"), data = join(temp, "data"), clientId = randomUUID();
const fixture = await scriptedProvider();
const wikiTools = ["wiki_list_documents", "wiki_read", "wiki_search", "wiki_write"];
let server, chat, wiki;
try {
	await mkdir(cwd);
	const env = packagedEnv(temp, root, executable, {
		...profileEnv(data, { models: fixture.models, settings: {
			lastChangelogVersion: "1.10.0", quietStartup: true, defaultThinkingLevel: "off",
		} }),
		PI_WEB_CWD: cwd,
	});
	const boot = () => startIsolatedHarness({
		executable, args: [join(root, "dist/server/index.js")], env, timeoutMs: 60000,
	});
	server = await boot();
	const health = await (await fetch("http://127.0.0.1:" + server.port + "/api/health")).json();
	assert.equal(health.piVersion, "1.10.0");
	chat = await connectWorkbench(server.port, { clientId, timeout: 45000 });
	await chat.ready("fixture-chat");
	const id = chat.id;
	assert(chat.state.tools.includes("read"));
	for (const name of ["task", "todo", "bash_task", "ask", "request_plan_mode"]) assert(!chat.state.tools.includes(name), name);
	fixture.reply = () => "desktop-answer";
	assert.equal(await chat.turn("Hello from Web"), "desktop-answer");
	assert.equal(fixture.requests.length, 1);
	// A shell echo of our input cannot satisfy this assertion. The marker
	// exists only on disk and must make the full trip back through the PTY.
	const marker = randomUUID(), terminalId = "installed-" + randomUUID();
	await writeFile(join(cwd, "pty.txt"), marker + "\n");
	await chat.request({ type: "terminal_create", terminalId, cwd, cols: 120, rows: 30 },
		m => m.type === "terminal_list" && m.terminals.some(t => t.id === terminalId && t.running));
	const command = process.platform === "win32"
		? 'powershell.exe -NoProfile -NonInteractive -Command "if (Get-Command -Name node,npm,pi -ErrorAction SilentlyContinue) { exit 1 }; Get-Content pty.txt"'
		: "if command -v node || command -v npm || command -v pi; then echo GLOBAL_RUNTIME_FOUND; else cat pty.txt; fi";
	chat.send({ type: "terminal_input", terminalId, data: command + "\r" });
	await chat.wait(() => {
		const output = chat.events.filter(m => m.type === "terminal_output" && m.terminalId === terminalId).map(m => m.data).join("");
		assert.doesNotMatch(output, /[\r\n]GLOBAL_RUNTIME_FOUND[\r\n]/, "terminal added a global runtime to PATH");
		return output.includes(marker);
	}, "installed terminal read/write");
	await chat.request({ type: "terminal_kill", terminalId }, m => m.type === "terminal_exit" && m.terminalId === terminalId);
	console.log("PASS installed terminal read/write with no global Node or Pi on PATH");
	const term = terminal(chat);
	await term.open();
	fixture.reply = () => "terminal-answer";
	await term.submit("Confirm handoff");
	await term.wait(() => term.output().includes("terminal-answer"), "official CLI round trip");
	await term.back();
	await chat.wait(() => textOf(chat.messages.at(-1)) === "terminal-answer", "terminal answer restored in Web");
	assert.equal(chat.id, id);
	assert.equal(fixture.requests.length, 2);
	wiki = await connectWorkbench(server.port, { wikiCwd: cwd, timeout: 45000 });
	await wiki.ready("fixture-chat");
	assert(wiki.state.wiki);
	assert.deepEqual(wiki.state.tools.toSorted(), wikiTools);
	fixture.reply = () => "wiki-answer";
	assert.equal(await wiki.turn("Review this wiki"), "wiki-answer");
	assert.deepEqual(requestToolNames(fixture.requests.at(-1)).toSorted(), wikiTools);
	assert.notEqual(wiki.state.sessionFile, chat.state.sessionFile);
	wiki.close();
	chat.close();
	await server.stop();
	server = await boot();
	chat = await connectWorkbench(server.port, { clientId, timeout: 45000 });
	await chat.ready("fixture-chat");
	assert.equal(chat.id, id);
	assert.equal(textOf(chat.messages.at(-1)), "terminal-answer");
	assert.equal(fixture.requests.length, 3, "A cold restart must not replay a turn");
	console.log("PASS bundled Pi Web, TUI, Wiki tool isolation and cold recovery", manifest.version, process.platform, process.arch);
} finally {
	wiki?.close();
	chat?.close();
	try { await server?.stop(); }
	finally { await fixture.close(); await rm(temp, { recursive: true, force: true, maxRetries: 8 }); }
}
