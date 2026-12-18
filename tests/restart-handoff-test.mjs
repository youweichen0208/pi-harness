// The restart child must wait for its own predecessor, then serve the same port.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { startIsolatedHarness, stopFixtureServer } from "./lib/isolated-server.mjs";
import { testEnv } from "./lib/test-env.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";

const root = await mkdtemp(join(tmpdir(), "handoff-"));
const env = { PI_WEB_CWD: root, PI_WEB_HOST: "127.0.0.1", ...profileEnv(join(root, "data")) };
let first, next;
try {
	first = await startIsolatedHarness({ env });
	const health = async () => {
		try {
			const response = await fetch("http://127.0.0.1:" + first.port + "/api/health", { signal: AbortSignal.timeout(1200) });
			return response.ok ? (await response.json()).pid : undefined;
		} catch { return undefined; }
	};
	assert.equal(await health(), first.child.pid);
	let stderr = "";
	next = spawn(process.execPath, ["dist/server/index.js"], {
		env: testEnv({ ...env, PORT: String(first.port), PI_WEB_RESTART_CHILD: "1" }), stdio: ["ignore", "ignore", "pipe"],
	});
	next.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-3000); });
	await delay(2500);
	assert.equal(next.exitCode, null, stderr);
	assert.equal(next.signalCode, null);
	assert.equal(await health(), first.child.pid);
	await first.stop();
	const deadline = Date.now() + 15000;
	while (Date.now() < deadline && next.exitCode === null && await health() !== next.pid) await delay(150);
	assert.equal(await health(), next.pid);
	assert.equal(next.exitCode, null);
	console.log("PASS restart waited for the old listener and the new PID answered health");
} finally {
	await stopFixtureServer(next);
	await first?.stop();
	await rm(root, { recursive: true, force: true, maxRetries: 10 });
}
