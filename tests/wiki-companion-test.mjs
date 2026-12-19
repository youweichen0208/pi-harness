import { openWorkbenchView } from "./lib/workbench-navigation.mjs";
import { testEnv } from "./lib/test-env.mjs";
// Real packaged macOS applications; only a local fixture model and isolated data.
import { profileEnv } from "./lib/pi-profile.mjs";
import { createServer } from "node:http";
import { listenIsolated } from "./lib/isolated-server.mjs";
import { configureKnowledge } from "./lib/open-knowledge.mjs";
import assert from "node:assert/strict";
import { _electron as electron } from "playwright-core";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const bundle = resolve(process.argv[2] || "release/wiki-dock-delivery/mac-arm64/pi.app");
const base = mkdtempSync(join(tmpdir(), "pi-companion-test-"));
const cwd = join(base, "work"); mkdirSync(cwd);
writeFileSync(join(cwd, "README.md"), "# Companion\n\nOriginal content.\n");

let host, companion, hostProcess, companionProcess;
const mock = createServer(async (req, res) => {
	for await (const chunk of req) { /* Drain fixture prompt. */ }
	res.writeHead(200, { "content-type": "text/event-stream" });
	for (const [delta, finish_reason] of [[{ role: "assistant", content: "Fixture history reply" }, null], [{}, "stop"]]) res.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
	res.end("data: [DONE]\n\n");
});
async function pageFor(app, fragment) {
	for (let i = 0; i < 300; i++) {
		const page = app.windows().find(page => page.url().includes(fragment));
		if (page) return page;
		await sleep(100);
	}
	throw Error("Window did not load: " + fragment);
}
try {
	const port = await listenIsolated(mock);
	const models = { providers: { local: {
		api: "openai-completions", baseUrl: "http://127.0.0.1:" + port, apiKey: "unused",
		models: [{ id: "unused", reasoning: false, input: ["text"], contextWindow: 32000, maxTokens: 4096 }],
	} } };
	const env = testEnv({ PI_WEB_CWD: cwd, PI_WEB_PKG_ROOT: join(bundle, "Contents/Resources/app"),
		...profileEnv(join(base, "data"), { entries: ["chat", "wiki"], models }) });
	host = await electron.launch({ executablePath: join(bundle, "Contents/MacOS/pi"), args: [`--user-data-dir=${join(base, "host-browser")}`], env });
	hostProcess = host.process();
	// Offline launch must not attempt the automatic release check. Intercept
	// it before the startup timer fires, even when no network is available.
	const checkMarker = join(base, "update-check");
	await host.evaluate(({ app }, marker) => {
		const require = process.getBuiltinModule("node:module").createRequire(app.getAppPath() + "/package.json");
		require("electron-updater").autoUpdater.checkForUpdates = async () => {
			require("node:fs").writeFileSync(marker, "checked");
		};
	}, checkMarker);
	const checkDeadline = Date.now() + 5500;
	const main = await pageFor(host, "127.0.0.1");
	await main.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
	await configureKnowledge(main, cwd);
	await main.evaluate(() => { localStorage.setItem("pi-harness:theme", "mist"); localStorage.setItem("pi-harness:bubble-color", "mint"); });
	companion = await electron.launch({ executablePath: join(bundle, "Contents/Helpers/pi 知识库.app/Contents/MacOS/pi-wiki"), env });
	companionProcess = companion.process();
	const wiki = await pageFor(companion, "wiki-window=1");
	await wiki.waitForLoadState("domcontentloaded");
	await wiki.locator(".wiki-prose .fp-rich-document").waitFor({ timeout: 30000 });
	assert.equal(await wiki.evaluate(() => localStorage.getItem("pi-harness:theme")), "mist");
	assert.equal(await wiki.evaluate(() => localStorage.getItem("pi-harness:bubble-color")), "mint");
	await wiki.evaluate(() => { window.__libraryMarker = 7; });
	await openWorkbenchView(main, "knowledge");
	await sleep(500);
	assert.equal(await wiki.evaluate(() => window.__libraryMarker), 7, "library entry focuses the current document without reload");
	assert.notEqual(await host.evaluate(({ app }) => app.getPath("userData")), await companion.evaluate(({ app }) => app.getPath("userData")));
	assert.equal(await companion.evaluate(({ app }) => app.getName()), "pi 知识库");
	assert.equal(await companion.evaluate(({ app }) => app.dock.isVisible()), true);
	assert.equal(await host.evaluate(({ app }) => app.dock.isVisible()), true);
	await companion.evaluate(({ shell }) => { shell.openPath = async path => { globalThis.openedWikiPath = path; return ""; }; });
	await wiki.evaluate(async () => {
		const params = new URL(location.href).searchParams;
		await window.electronAPI.openWikiFile({ clientId: params.get("client"), cwd: params.get("cwd"), path: "README.md" });
	});
	assert.equal(await companion.evaluate(() => globalThis.openedWikiPath), join(realpathSync(cwd), "README.md"));
	assert.equal(new URL(main.url()).origin, new URL(wiki.url()).origin);
	assert(!new URL(wiki.url()).searchParams.has("token"));
	await main.evaluate(cwd => window.open(`/?wiki-window=1&cwd=${encodeURIComponent(cwd)}&doc=README.md&client=test-wiki`, "pi-wiki"), cwd);
	await sleep(300);
	assert.equal(await wiki.evaluate(() => window.__libraryMarker), 7, "same file from a direct URL also focuses without reload");
	const editor = wiki.locator(".wiki-prose .fp-rich-document");
	await editor.waitFor({ timeout: 30000 }).catch(async error => { console.log("Wiki diagnostic", wiki.url(), (await wiki.locator("body").innerText()).slice(0, 2500)); throw error; });
	await wiki.evaluate(() => { window.__reuseMarker = 42; });
	await main.evaluate(cwd => window.open(`/?wiki-window=1&cwd=${encodeURIComponent(cwd)}&doc=README.md&client=another`, "pi-wiki"), cwd);
	await sleep(500);
	assert.equal(await wiki.evaluate(() => window.__reuseMarker), 42);
	assert.equal((await host.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.webContents.getURL()))).filter(url => url.includes("wiki-window=1")).length, 0);
	await wiki.locator(".wiki-ask-toggle").click();
	const floating = await pageFor(companion, "about:blank");
	await floating.locator(".inputbar textarea").fill("Preserve assistant draft");
	await floating.getByRole("button", { name: "收起对话面板", exact: true }).click();
	await wiki.locator(".wiki-ask-toggle[aria-expanded=false]").waitFor();
	await wiki.locator(".wiki-ask-toggle").click();
	assert.equal(await floating.locator(".inputbar textarea").inputValue(), "Preserve assistant draft");
	await floating.locator(".inputbar textarea").fill("Record fixture history");
	await floating.locator(".composer-action.send").click();
	await floating.getByText("Fixture history reply", { exact: true }).waitFor();
	await floating.getByRole("button", { name: "停止任务", exact: true }).waitFor({ state: "detached" });
	await floating.getByRole("button", { name: "收起对话面板", exact: true }).click();
	if (process.argv.includes("--hold")) {
		mkdirSync(".scratch/wiki-dock", { recursive: true });
		const marker = ".scratch/wiki-dock/hold.json";
		writeFileSync(marker, JSON.stringify({ base, hostPid: hostProcess.pid, companionPid: companionProcess.pid }));
		console.log("Ready for native Dock validation; remove " + marker + " to continue");
		const deadline = Date.now() + 20 * 60_000;
		while (existsSync(marker) && Date.now() < deadline) await sleep(200);
	}
	await wiki.evaluate(() => localStorage.setItem("pi-harness:theme", "sage"));
	await editor.locator("p").last().click();
	await wiki.keyboard.press("End"); await wiki.keyboard.type(" Saved across processes.");
	const originalMemory = await wiki.evaluate(() => JSON.parse(sessionStorage.getItem("pi-wiki-view")));
	await companion.evaluate(({ app }) => app.quit());
	for (let i = 0; i < 100 && companionProcess.exitCode === null; i++) await sleep(100);
	assert.notEqual(companionProcess.exitCode, null);
	assert.equal(hostProcess.exitCode, null);
	assert(readFileSync(join(cwd, "README.md"), "utf8").includes("Saved across processes."));
	companion = await electron.launch({ executablePath: join(bundle, "Contents/Helpers/pi 知识库.app/Contents/MacOS/pi-wiki"), env });
	companionProcess = companion.process();
	const reopened = await pageFor(companion, "wiki-window=1");
	const reopenedEditor = reopened.locator(".wiki-prose .fp-rich-document");
	await reopenedEditor.waitFor();
	const restoredMemory = await reopened.evaluate(() => JSON.parse(sessionStorage.getItem("pi-wiki-view")));
	assert(originalMemory?.sessionId, "document history must reference a session before quitting");
	assert.equal(restoredMemory.sessionId, originalMemory.sessionId, "document history restores its native session");
	assert.equal(await reopened.evaluate(() => localStorage.getItem("pi-harness:theme")), "sage");
	await sleep(Math.max(0, checkDeadline - Date.now()));
	assert(!existsSync(checkMarker), "PI_OFFLINE must suppress automatic release checks");
	await host.evaluate(async ({ app, dialog }, marker) => {
		const { createRequire } = process.getBuiltinModule("node:module");
		const require = createRequire(app.getAppPath() + "/package.json");
		const { autoUpdater } = require("electron-updater");
		dialog.showMessageBox = async () => ({ response: 1 });
		autoUpdater.quitAndInstall = () => { require("node:fs").writeFileSync(marker, "install"); app.quit(); };
		autoUpdater.emit("update-downloaded", { version: "99.0.0" });
	}, join(base, "install-marker"));
	await reopened.route(/\/api\/wiki(\?|$)/, route => route.request().postDataJSON()?.action === "write" ? route.fulfill({ status: 503, json: { error: "Simulated failure" } }) : route.continue());
	await reopenedEditor.locator("p").last().click();
	await reopened.keyboard.press("End"); await reopened.keyboard.type(" Preserve blocked quit.");
	await main.evaluate(() => window.electronAPI.appUpdate("install"));
	assert.equal(existsSync(join(base, "install-marker")), false);
	await reopened.getByRole("button", { name: "保存失败 · 重试", exact: true }).waitFor();
	await sleep(500);
	assert.equal(hostProcess.exitCode, null);
	assert.equal(companionProcess.exitCode, null);
	assert(!readFileSync(join(cwd, "README.md"), "utf8").includes("Preserve blocked quit."));
	await reopened.unrouteAll({ behavior: "ignoreErrors" });
	await reopened.getByRole("button", { name: "保存失败 · 重试", exact: true }).click();
	await reopened.locator(".wiki-save-status.saved").waitFor();
	// A renderer that fails to acknowledge saving must keep both processes alive.
	await companion.evaluate(({ ipcMain }) => {
		globalThis.savedCloseListeners = ipcMain.listeners("pi-window-close-result");
		ipcMain.removeAllListeners("pi-window-close-result");
	});
	await host.evaluate(({ app }) => app.quit());
	await sleep(31_000);
	assert.equal(hostProcess.exitCode, null);
	assert.equal(companionProcess.exitCode, null);
	await companion.evaluate(({ ipcMain }) => {
		for (const listener of globalThis.savedCloseListeners) ipcMain.on("pi-window-close-result", listener);
	});
	await main.evaluate(() => window.electronAPI.appUpdate("install")).catch(() => {});
	for (let i = 0; i < 150 && hostProcess.exitCode === null; i++) await sleep(100);
	assert.notEqual(hostProcess.exitCode, null);
	// The host quits first and the companion finishes its own teardown right after,
	// so poll instead of asserting the exit the instant the host is gone.
	for (let i = 0; i < 100 && companionProcess.exitCode === null; i++) await sleep(100);
	assert.notEqual(companionProcess.exitCode, null);
	assert.equal(readFileSync(join(base, "install-marker"), "utf8"), "install");
	assert(readFileSync(join(cwd, "README.md"), "utf8").includes("Preserve blocked quit."));
	console.log("PASS: packaged companion, shared service, isolated storage, target reuse, saved independent quit, failed save veto, timeout veto, coordinated quit");
} finally {
	for (const [app, child] of [[companion, companionProcess], [host, hostProcess]]) if (app && child?.exitCode === null) await Promise.race([app.close().catch(() => {}), sleep(5000).then(() => { if (child.exitCode === null) child.kill("SIGKILL"); })]);
	await new Promise(resolve => mock.close(resolve));
	rmSync(base, { recursive: true, force: true, maxRetries: 15 });
}
