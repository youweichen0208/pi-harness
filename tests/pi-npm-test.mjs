/** Exercise an independent npm installation or an isolated production image. */
import assert from "node:assert/strict";
import { access, constants, mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { scriptedProvider } from "./lib/pi-contract-provider.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import { testEnv } from "./lib/test-env.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { connectWorkbench, textOf } from "./lib/pi-workbench.mjs";

assert(process.argv[2], "Pass the installation prefix or --container");
const container = process.argv[2] === "--container";
const root = await realpath(container ? "/app" : resolve(process.argv[2], "node_modules/@youweichen/pi-harness"));
if (container) {
	assert.equal(process.cwd(), root);
	assert.notEqual(process.getuid(), 0);
	assert.equal(process.env.PI_CODING_AGENT_DIR, "/data/pi/agent");
	assert.equal(process.env.PI_WEB_DATA_DIR, "/data/pi-harness");
	assert.equal(process.env.PI_WEB_CWD, "/workspace");
	for (const path of ["/data/pi/agent", "/data/pi-harness", "/workspace"]) await access(path, constants.W_OK);
	await assert.rejects(access(join(root, "node_modules", "electron")), { code: "ENOENT" });
} else {
	assert(!root.startsWith(process.cwd() + sep), "Expected an independent installation");
}
await access(join(root, ".github/release-notes/v3.0.0.md"));
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
assert.equal(pkg.version, JSON.parse(await readFile("package.json", "utf8")).version);
for (const name of ["pi-ai", "pi-coding-agent"]) assert.equal(pkg.dependencies["@earendil-works/" + name], "1.10.0");
for (const obsolete of ["runtime/ensure-omp.mjs", "runtime/omp-runtime.lock.json", "dist/server/omp"]) {
	await assert.rejects(access(join(root, obsolete)), { code: "ENOENT" });
}
const temp = await realpath(await mkdtemp(join(tmpdir(), "pi-npm-")));
const cwd = join(temp, "workspace"), data = join(temp, "data");
const fixture = await scriptedProvider(), clientId = randomUUID();
let server, wire;
try {
	await mkdir(cwd);
	const env = testEnv({ ...profileEnv(data, { models: fixture.models }), PI_WEB_CWD: cwd, PI_WEB_PKG_ROOT: root });
	const args = container ? [join(root, "dist/server/index.js")] : [join(root, "bin/pi-harness.mjs"), "--no-browser"];
	await assert.rejects(async () => {
		const unsafe = await startIsolatedHarness({ args, env: { ...env, PI_WEB_DATA_DIR: join(env.HOME, ".omp", "data") } });
		await unsafe.stop();
	}, /legacy data directory/);
	for (let boot = 0; boot < 2; boot++) {
		server = await startIsolatedHarness({ env, args });
		const url = "http://127.0.0.1:" + server.port;
		const health = await (await fetch(url + "/api/health")).json();
		assert(health.ok && !health.ompVersion && health.piVersion === "1.10.0");
		const html = await fetch(url);
		assert.match(html.headers.get("cache-control"), /no-store/);
		const bundle = (await html.text()).match(/src="([^"]+\.js)"/)?.[1];
		assert(bundle && (await fetch(new URL(bundle, url))).ok);
		wire = await connectWorkbench(server.port, { clientId });
		await wire.ready("fixture-chat");
		if (boot === 0) {
			assert.equal(await wire.turn("Cold start."), "ok");
			assert(wire.state.sessionFile.startsWith(env.PI_CODING_AGENT_DIR));
		} else {
			assert(wire.state.runtime.readOnly && !wire.state.runtime.runtimeId);
			assert.equal(textOf(wire.messages.at(-1)), "ok");
		}
		assert.equal(fixture.requests.length, 1);
		wire.close();
		await server.stop();
		assert(!/ensure-omp|omp-runtime|\.omp\/agent/i.test(server.logs));
	}
	assert(!(await readdir(temp, { recursive: true })).some(path => /(^|[\\/])\.?omp([\\/]|$)/.test(path)));
	console.log("PASS", container ? "container" : "npm CLI", pkg.version, process.version, "bundled Web, local SDK turn, lazy restart");
} catch (error) {
	console.error({ container, providerRequests: fixture.requests.length, exitCode: server?.child?.exitCode });
	throw error;
} finally {
	wire?.close();
	try { await server?.stop(); }
	finally { await fixture.close(); await rm(temp, { recursive: true, force: true, maxRetries: 8 }); }
}
