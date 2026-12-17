import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { profileEnv } from "./pi-profile.mjs";
import { startIsolatedHarness } from "./isolated-server.mjs";
import { rm } from "node:fs/promises";
import { testEnv } from "./test-env.mjs";
export async function playgroundFixture(extra = {}) {
	const root = mkdtempSync(join(tmpdir(), "pi-python-test-"));
	const dataDir = join(root, "data"); mkdirSync(dataDir);
	writeFileSync(join(dataDir, "playground-scratch.json"), JSON.stringify({ content: "public class Legacy {}", updatedAt: 1 }));
	const token = "python-fixture-token";
	const env = testEnv({ PI_WEB_CWD: root, ...profileEnv(dataDir), PI_WEB_TOKEN: token, ...extra });
	const harness = await startIsolatedHarness({ env });
	const base = `http://127.0.0.1:${harness.port}`;
	const api = (path, body, method = "POST", extras = {}) => fetch(`${base}/api/playground/${path}?token=${token}`, { method: body === undefined ? "GET" : method, headers: { "Content-Type": "application/json", "x-pi-client": "playground-test" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...extras });
	const run = async (code, tests, options = {}) => {
		const response = await api("run", { code, ...(tests ? { tests } : {}) }, "POST", options);
		assert.equal(response.status, 200, await (response.status === 200 ? Promise.resolve("") : response.text()));
		return (await response.text()).split("\n\n").filter(x => x.startsWith("data: ")).map(x => JSON.parse(x.slice(6)));
	};
	async function stop() {
		await harness.stop();
		await rm(root, { recursive: true, force: true, maxRetries: 8 });
	}
	return { root, dataDir, base, token, api, run, stop };
}
export const end = events => events.find(e => e.type === "end");
export const stdout = events => events.filter(e => e.type === "out" && e.stream === "stdout").map(e => e.text).join("");
