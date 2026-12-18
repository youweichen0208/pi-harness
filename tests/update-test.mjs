// The footer shows the running package. Check both registry outcomes through
// the production WebSocket, without contacting npm or installing an update.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { openBrowser } from "./lib/pi-browser.mjs";

const { version: current } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const latest = (Number(current.split(".")[0]) + 1) + ".0.0";
const latestPublishedAt = "2026-01-02T03:04:05.000Z";
const registry = `const original = globalThis.fetch;
let checks = 0;
globalThis.fetch = (input, options) => {
	if (String(input) !== "https://registry.npmjs.org/@youweichen%2fpi-harness") return original(input, options);
	if (++checks > 1) return Promise.resolve(new Response(null, { status: 503 }));
	return Promise.resolve(Response.json(${JSON.stringify({ "dist-tags": { latest }, time: { [latest]: latestPublishedAt } })}));
};`;

const root = await mkdtemp(join(tmpdir(), "pi-update-"));
let harness, browser;
try {
	const cwd = join(root, "work");
	await mkdir(cwd);
	harness = await startIsolatedHarness({
		env: { PI_WEB_CWD: cwd, PI_CODING_AGENT_DIR: join(root, "home"), PI_WEB_DATA_DIR: join(root, "data") },
		args: ["--import", "data:text/javascript," + encodeURIComponent(registry), "dist/server/index.js"],
	});
	browser = await openBrowser("http://127.0.0.1:" + harness.port);
	const { page, wire } = browser;
	const version = page.locator(".statusbar .status-version");
	const result = after => wire.wait(() => wire.events.slice(after).find(m => m.type === "update_status"), "update status");
	assert.deepEqual(await result(0), { type: "update_status", current, latest, latestPublishedAt, upToDate: false });
	await version.waitFor();
	assert.equal(await version.textContent(), "v" + current);
	assert.equal(await version.getAttribute("title"), "pi-harness v" + current);
	const before = wire.events.length;
	await page.reload();
	const failed = await result(before);
	assert.equal(failed.current, current);
	assert.equal(failed.latest, null);
	assert.equal(failed.upToDate, false);
	assert.match(failed.error, /HTTP 503/);
	assert.equal(await version.textContent(), "v" + current);
	assert.equal(wire.sent.filter(m => m.type === "check_update").length, 2);
	console.log("PASS package version and update check on first connection and registry error on reload");
} finally {
	await browser?.close();
	await harness?.stop();
	await rm(root, { recursive: true, force: true });
}
