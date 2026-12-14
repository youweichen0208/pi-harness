import { testEnv } from "./lib/test-env.mjs";
import { profileEnv } from "./lib/omp-profile.mjs";
import assert from "node:assert/strict";
import { _electron as electron } from "playwright-core";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { companionSocket } from "../electron/wiki-companion.mjs";
const bundle = resolve(process.argv[2] || "release/wiki-dock-delivery/mac-arm64/pi.app");
const base = mkdtempSync(join(tmpdir(), "pi-wiki-cold-")), data = join(base, "data"), agent = join(base, "agent"), cwd = join(base, "work");
mkdirSync(cwd);
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; } };
// The host is Electron: SIGTERM leaves its browser helpers draining for a while.
// Teardown has to wait for the pid to actually disappear, escalate to SIGKILL, and
// only then remove the temp tree — otherwise rimraf races the dying helpers and
// throws ENOTEMPTY on data/host-browser (seen on the macOS CI runner).
async function reap(pid) {
	if (!pid || !alive(pid)) return;
	try { process.kill(pid, "SIGTERM"); } catch {}
	for (let i = 0; i < 150 && alive(pid); i++) await sleep(100);
	if (!alive(pid)) return;
	try { process.kill(pid, "SIGKILL"); } catch {}
	for (let i = 0; i < 50 && alive(pid); i++) await sleep(100);
}
let app, child, hostPid;
try {
	app = await electron.launch({
		executablePath: join(bundle, "Contents/Helpers/pi 知识库.app/Contents/MacOS/pi-wiki"),
		env: testEnv({ ...profileEnv(data, { home: agent, entries: ["chat", "wiki"] }), PI_WEB_CWD: cwd,
			PI_WEB_PKG_ROOT: join(bundle, "Contents/Resources/app"), PI_WEB_OMP_CACHE_DIR: join(base, "cache") }),
	});
	child = app.process();
	await app.evaluate(({ dialog }) => { dialog.showErrorBox = (title, message) => { console.error("Cold startup failed:", title, message); }; });
	child.stderr.on("data", data => { const text = data.toString(); if (text.includes("Cold startup failed")) console.error(text); });
	let page;
	for (let i = 0; i < 450; i++) { page = app.windows().find(page => page.url().includes("wiki-window=1")); if (page) break; await sleep(100); }
	assert(page, "cold launch opens Wiki using auto-started host");
	await page.getByRole("button", { name: /选择知识库文件夹|Choose library folder/ }).first().waitFor();
	const socketPath = companionSocket(data);
	const pids = execFileSync("lsof", ["-t", socketPath], { encoding: "utf8" }).trim().split(/\s+/).map(Number);
	hostPid = pids.find(pid => pid !== child.pid);
	assert(hostPid, "host owns private socket");
	const command = execFileSync("ps", ["-p", String(hostPid), "-o", "comm="], { encoding: "utf8" }).trim();
	assert.equal(command, join(bundle, "Contents/MacOS/pi"));
	await app.evaluate(({ app }) => app.quit());
	for (let i = 0; i < 100 && child.exitCode === null; i++) await sleep(100);
	assert.notEqual(child.exitCode, null);
	assert.doesNotThrow(() => process.kill(hostPid, 0));
	console.log("PASS: standalone Wiki cold-starts its enclosing host, no configured folder shows picker, independent quit leaves host alive");
} finally {
	if (child?.exitCode === null) child.kill("SIGKILL");
	if (!hostPid) {
		try { hostPid = execFileSync("lsof", ["-t", companionSocket(data)], { encoding: "utf8" }).trim().split(/\s+/).map(Number).find(pid => pid !== child?.pid); } catch {}
	}
	await reap(hostPid);
	// The host's Chromium helpers recreate files under data/host-browser while they
	// shut down, so removals must retry instead of assuming a settled tree. If they
	// still cannot settle, only warn: the temp tree lives in the runner's TMPDIR and
	// a cleanup hiccup must not turn a passing verification into a red job.
	try { rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
	catch (error) { console.warn(`WARN: left ${base} behind (${error.code}); assertions above passed`); }
}
