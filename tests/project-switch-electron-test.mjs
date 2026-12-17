import { execFileSync } from "node:child_process";
import { openWorkbenchView, workspaceFixture } from "./lib/workbench-navigation.mjs";
import { electronWindow } from "./lib/electron-window.mjs";
import { testEnv } from "./lib/test-env.mjs";
// Real Electron shell, isolated backend and Chromium profile. No provider calls.
import { _electron as electron } from "playwright-core";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
const base = mkdtempSync(join(tmpdir(), "pi-switch-electron-"));
const workspace = join(base, "workspace");
mkdirSync(workspace);
let app;
try {
	execFileSync("git", ["init", "-q"], { cwd: workspace });
	app = await electron.launch({ args: [".", `--user-data-dir=${join(base, "profile")}`], env: testEnv(workspaceFixture(join(base, "data"), [workspace])) });
	const page = await electronWindow(app);
	const errors = [];
	page.on("pageerror", error => errors.push(error.message));
	await page.locator(".project-item.active").waitFor();
	await openWorkbenchView(page, "terminal");
	await page.locator(".terminal-view").waitFor();
	if (!await page.locator(".term-tab").count()) await page.locator(".term-new-row").click();
	await page.locator(".xterm-screen").waitFor();
	const terminal = await page.locator(".xterm-screen").elementHandle();
	for (let n = 0; n < 5; n++) {
		await openWorkbenchView(page, "review");
		await page.locator(".changes-panel").waitFor();
		await openWorkbenchView(page, "chat");
		await page.locator(".inputbox textarea").waitFor();
		await openWorkbenchView(page, "terminal");
		await page.locator(".term-tab-main").waitFor();
		assert(await page.locator(".xterm-screen").evaluate((screen, original) => screen === original, terminal));
	}
	assert.equal(await page.locator(".term-tab").count(), 1);
	assert.deepEqual(errors, []);
	console.log("PASS Electron: native shell starts, Chat/Review/terminal switch, one retained terminal");
} finally {
	await app?.close();
	rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
