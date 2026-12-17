import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
// Exercise the runtime shipped in an unpacked Electron application without a network install.
import { removeOmpFixture, cachedOmp } from "./lib/remove-omp-fixture.mjs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, copyFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import WebSocket from "ws";
import lock from "../runtime/omp-runtime.lock.json" with { type: "json" };

const [rootArg, execArg] = process.argv.slice(2);
if (!rootArg || !execArg) throw Error("Pass the packaged Resources/app folder and Electron executable");
const pkg = resolve(rootArg), exec = resolve(execArg);
assert(!existsSync(join(pkg, "node_modules/@earendil-works")));
assert.equal((await readdir(join(pkg, "runtime", "bundled"))).length, 1);
const dir = await mkdtemp(join(tmpdir(), "omp-package-test-"));
let harness;
const sockets = new Set();
try {
	const profile = join(dir, "home", ".omp", "agent");
	await mkdir(profile, { recursive: true });
	await writeFile(join(profile, "models.yml"), JSON.stringify({ providers: { fixture: { baseUrl: "http://127.0.0.1:1", api: "openai-completions", apiKey: "offline", models: [{ id: "fixture", name: "Fixture", input: ["text"], maxTokens: 2048, contextWindow: 65536 }] } } }));
	harness = await startIsolatedHarness({ executable: exec, args: [join(pkg, "dist/server/index.js")], env: {
		ELECTRON_RUN_AS_NODE: "1", PI_WEB_OMP_HOME: join(dir, "home"), PI_WEB_OMP_CACHE_DIR: join(dir, "cold-cache"), PI_WEB_DATA_DIR: join(dir, "data"), PI_WEB_PKG_ROOT: pkg, PI_WEB_CWD: dir,
	}, timeoutMs: 60000 });
	assert.equal((await (await fetch("http://127.0.0.1:" + harness.port + "/api/health")).json()).ompVersion, lock.version);
	const wiki = join(dir, "data", "omp", "profiles", "wiki", ".omp", "agent");
	await mkdir(wiki, { recursive: true });
	await copyFile(join(profile, "models.yml"), join(wiki, "models.yml"));
	for (const entry of ["chat", "wiki"]) {
		const ws = new WebSocket("ws://127.0.0.1:" + harness.port + "/ws");
		sockets.add(ws);
		const state = await new Promise((ok, fail) => {
			const timer = setTimeout(() => fail(Error("Packaged " + entry + " session did not become ready")), 60000);
			ws.once("open", () => ws.send(JSON.stringify({ type: "hello", protocolVersion: PROTOCOL_VERSION, clientId: "packaged-" + entry, wikiCwd: entry === "wiki" ? dir : undefined })));
			ws.on("message", bytes => {
				const m = JSON.parse(bytes);
				if (m.state?.omp?.ready && m.state.model?.id === "fixture") { clearTimeout(timer); ok(m.state); }
			}); ws.once("error", fail);
		});
		if (entry === "wiki") assert.deepEqual(state.tools.toSorted(), ["wiki_list_documents","wiki_read","wiki_search","wiki_write"]);
		else assert(state.tools.includes("read"));
	}
	console.log("PASS packaged Electron server and offline OMP", lock.version, process.platform, process.arch);
} finally {
	for (const ws of sockets) ws.terminate();
	await harness?.stop();
	await removeOmpFixture(dir, [join(dir, "home"), join(dir, "data", "omp", "profiles", "wiki")], cachedOmp(join(dir, "cold-cache")));
}
