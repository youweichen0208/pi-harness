import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
// Exercise a consumer installation from the actual npm tarball in an empty prefix.
import { removeOmpFixture, cachedOmp } from "./lib/remove-omp-fixture.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import WebSocket from "ws";
import lock from "../runtime/omp-runtime.lock.json" with { type: "json" };
import { startIsolatedHarness } from "./lib/isolated-server.mjs";

const npm = process.env.npm_execpath;
assert(npm, "Run npm run test:omp-npm so the test uses the same npm CLI");
const root = await mkdtemp(join(tmpdir(), "omp-npm-consumer-"));
const prefix = join(root, "consumer"), home = join(root, "home"), profile = join(home, ".omp", "agent");
const cwd = join(root, "workspace"), data = join(root, "data"), cache = join(root, "cache");
let harness, ws;
try {
	await Promise.all([prefix, profile, cwd].map(path => mkdir(path, { recursive: true })));
	const [pack] = JSON.parse(execFileSync(process.execPath, [npm, "pack", "--pack-destination", root, "--json"], { encoding: "utf8" }));
	assert(pack.files.some(f => f.path === "runtime/omp-chat-extension.mjs"), "Pack the interactive OMP extension");
	assert(pack.files.some(f => f.path === "runtime/omp-web-extension.mjs"), "Pack the desktop Web image adapter");
	execFileSync(process.execPath, [npm, "install", "--prefix", prefix, "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org", join(root, pack.filename)], { stdio: "inherit" });
	const pkg = join(prefix, "node_modules", "@youweichen", "pi-harness");
	const metadata = JSON.parse(await readFile(join(pkg, "package.json"), "utf8"));
	const bin = join(pkg, metadata.bin["pi-harness"]);
	assert(execFileSync(process.execPath, [bin, "--version"], { encoding: "utf8" }).includes(pack.version));
	const model = { id: "local-fixture", name: "Package fixture", reasoning: false, input: ["text"], maxTokens: 512, contextWindow: 4096 };
	await writeFile(join(profile, "models.yml"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "fixture", models: [model] } } }));
	harness = await startIsolatedHarness({
		args: [bin, "--no-browser"], env: { PI_WEB_PKG_ROOT: pkg, PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: data, PI_WEB_OMP_HOME: home, PI_WEB_OMP_CACHE_DIR: cache },
	});
	ws = new WebSocket("ws://127.0.0.1:" + harness.port + "/ws");
	const native = await new Promise((resolve, reject) => {
		const deadline = setTimeout(() => reject(Error("Installed CLI failed its first OMP startup")), 600000);
		ws.once("open", () => ws.send(JSON.stringify({ type: "hello", protocolVersion: PROTOCOL_VERSION, clientId: "consumer" })));
		ws.once("error", error => { clearTimeout(deadline); reject(error); });
		ws.once("close", () => { clearTimeout(deadline); reject(Error("Installed CLI closed the connection")); });
		ws.on("message", raw => {
			const { state } = JSON.parse(raw);
			if (state?.errorMessage) { clearTimeout(deadline); reject(Error(state.errorMessage)); }
			if (state?.omp?.ready && state.model?.id === model.id) { clearTimeout(deadline); resolve(state.omp); }
		});
	});
	assert.equal(native.version, lock.version);
	const platform = basename(dirname(native.executable));
	assert.equal(dirname(native.executable), join(cache, lock.tag, platform));
	assert.equal((await stat(native.executable)).size, lock.platforms[platform].size);
	await new Promise((resolve, reject) => {
		const requestId = randomUUID();
		const deadline = setTimeout(() => reject(Error("Installed CLI did not enter Plan mode")), 45000);
		ws.on("message", raw => {
			const msg = JSON.parse(raw);
			if (msg.state?.errorMessage || msg.type === "prompt_result" && msg.requestId === requestId && !msg.ok) {
				clearTimeout(deadline);
				reject(Error(msg.state?.errorMessage ?? "Installed CLI rejected /plan"));
			}
			if (msg.state?.omp?.interactive?.modes.plan === "active") {
				clearTimeout(deadline);
				resolve();
			}
		});
		ws.send(JSON.stringify({ type: "prompt", requestId, text: "/plan" }));
	});
	console.log("PASS installed npm CLI", pack.version, "cold-started OMP", native.version, platform);
} finally {
	ws?.terminate();
	await harness?.stop();
	await removeOmpFixture(root, [home], cachedOmp(cache));
}
