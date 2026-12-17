import { workspaceFixture } from "./lib/workbench-navigation.mjs";
import { disposeElectronFixture, electronWindow } from "./lib/electron-window.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";
// Real Electron, local streaming model, isolated data. Run after npm run build.
// Desktop-only regression: chat links must not navigate the Wiki renderer to /file.md.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { _electron as electron } from "playwright-core";
import { listenIsolated } from "./lib/isolated-server.mjs";
import { testEnv } from "./lib/test-env.mjs";

const base = realpathSync(mkdtempSync(join(tmpdir(), "wiki-assistant-window-")));
const cwd = join(base, "work");
mkdirSync(cwd);
writeFileSync(join(cwd, "README.md"), "# Starting document\n\nOriginal content.\n");
writeFileSync(join(cwd, "other.md"), "# Other document\n\nTarget content.\n");
const fixtureModels = port => ({ providers: { local: {
	api: "openai-completions", baseUrl: `http://127.0.0.1:${port}`, apiKey: "unused",
	models: [{ id: "unused", name: "Local fixture", reasoning: false, input: ["text"], contextWindow: 32000, maxTokens: 4096 }],
} } });

const replies = [];
const copyCode = "SELECT 你好;\nSELECT 2;";
const mock = createServer(async (req, res) => {
	if (req.method === "GET") { res.writeHead(200, { "content-type": "application/json" }); res.end('{"data":[{"id":"unused"}]}'); return; }
	let raw = ""; for await (const chunk of req) raw += chunk;
	res.writeHead(200, { "content-type": "text/event-stream" });
	const emit = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
		id: "local", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }],
	})}\n\n`);
	if (!raw.includes("Keep this draft") && !raw.includes("Keep running")) {
		emit({ role: "assistant", content: "Wiki" });
		emit({}, "stop");
		res.end("data: [DONE]\n\n");
		return;
	}
	const target = replies.length === 0 ? "other.md" : "README.md";
	replies.push({
		append: text => emit({ content: text }),
		finish: () => { emit({}, "stop"); res.end("data: [DONE]\n\n"); },
	});
	// No blank line yet: the link starts in the active streaming tail.
	emit({ role: "assistant", content: `[Open document](${target})\n\n\x60\x60\x60sql\n${copyCode.slice(0, -4)}` });
});
let app, wiki;
const errors = [];
async function verifyWindow() {
	const port = await listenIsolated(mock);
	const env = workspaceFixture(join(base, "data"), [cwd], { entries: ["chat", "wiki"], models: fixtureModels(port) });
	app = await electron.launch({ args: [".", `--user-data-dir=${join(base, "profile")}`], env: testEnv(env) });
	// Record external opens instead of launching the user's real browser.
	await app.evaluate(({ shell, BrowserWindow }) => {
		globalThis.wikiLinkExternal = [];
		shell.openExternal = async url => { globalThis.wikiLinkExternal.push(url); };
		for (const window of BrowserWindow.getAllWindows()) window.setSize(1440, 1000);
	});
	const main = await electronWindow(app);
	await main.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
	await openKnowledge(main, cwd, "README.md");
	wiki = await electronWindow(app, "wiki-window=1");
	wiki.on("pageerror", error => errors.push(error.message));
	const editor = wiki.locator(".wiki-prose .fp-rich-document");
	await editor.waitFor();

	if (process.argv.includes("--fullscreen")) {
		const entered = await app.evaluate(async ({ BrowserWindow }) => {
			const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes("wiki-window=1"));
			win.show();
			win.focus();
			if (win.isFullScreen()) return true;
			return new Promise(resolve => {
				const done = () => { clearTimeout(timer); resolve(win.isFullScreen()); };
				const timer = setTimeout(() => {
					win.off("enter-full-screen", done);
					resolve(false);
				}, 15000);
				win.once("enter-full-screen", done);
				win.setFullScreen(true);
			});
		});
		assert(entered, "Wiki did not enter native fullscreen");
	}
	await wiki.locator(".wiki-ask-toggle").click();
	let floating;
	for (let i = 0; i < 100; i++) {
		floating = app.windows().find(page => page.url() === "about:blank");
		if (floating) break;
		await sleep(100);
	}
	assert(floating, "assistant opens a native window");
	await floating.locator(".wiki-assistant").waitFor();
	assert.equal(await floating.title(), "问 pi-harness");
	const bounds = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "about:blank"); return { ...w.getBounds(), fullscreen: w.isFullScreen() }; });
	assert(!bounds.fullscreen && bounds.width < 700, `assistant must open as a compact window: ${JSON.stringify(bounds)}`);
	if (process.argv.includes("--window-only")) {
		console.log("PASS Electron first-launch Wiki document and detached OMP assistant title");
		return;
	}
	await floating.locator(".inputbar textarea").fill("Keep this draft across windows");
	await floating.getByRole("button", { name: "收起对话面板", exact: true }).click();
	await wiki.locator(".wiki-ask-toggle[aria-expanded=false]").waitFor();
	const afterCollapse = await app.evaluate(({ BrowserWindow }) => {
		const windows = BrowserWindow.getAllWindows();
		return { assistantVisible: windows.find(w => w.webContents.getURL() === "about:blank").isVisible(), wikiVisible: windows.find(w => w.webContents.getURL().includes("wiki-window=1")).isVisible() };
	});
	assert.deepEqual(afterCollapse, { assistantVisible: false, wikiVisible: true }, "collapse hides the assistant and keeps Wiki visible");
	await editor.getByText("Original content.", { exact: true }).waitFor();
	await wiki.screenshot({ path: join(base, "pi-wiki-after-collapse.png") });
	await wiki.locator(".wiki-ask-toggle").click();
	await floating.locator(".inputbar textarea").waitFor();
	assert.equal(await floating.locator(".inputbar textarea").inputValue(), "Keep this draft across windows");
	await app.evaluate(({ BrowserWindow }) => {
		const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "about:blank");
		win.setPosition(50, 80); win.setSize(520, 780);
	});
	assert.equal(await floating.evaluate(() => innerWidth), 520);
	await floating.screenshot({ path: join(base, "pi-native-assistant.png") });
	await floating.locator(".wiki-assistant-header button").nth(0).click();
	await wiki.locator(".wiki-assistant.is-docked").waitFor();
	assert.equal(await wiki.locator(".inputbar textarea").inputValue(), "Keep this draft across windows");
	await wiki.locator(".wiki-assistant-header button").nth(0).click();
	for (let i = 0; i < 100; i++) {
		floating = app.windows().find(page => page.url() === "about:blank");
		if (floating) break;
		await sleep(100);
	}
	await floating.locator(".inputbar textarea").waitFor();
	assert.equal(await floating.locator(".inputbar textarea").inputValue(), "Keep this draft across windows");
	await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === "about:blank").close());
	await wiki.locator(".wiki-ask-toggle[aria-expanded=false]").waitFor();
	await wiki.locator(".wiki-ask-toggle").click();
	for (let i = 0; i < 100; i++) {
		floating = app.windows().find(page => page.url() === "about:blank");
		if (floating) break;
		await sleep(100);
	}
	await floating.locator(".inputbar textarea").waitFor();
	assert.equal(await floating.locator(".inputbar textarea").inputValue(), "Keep this draft across windows");
	await floating.locator(".chip-model", { hasText: "Local fixture" }).waitFor({ timeout: 30000 });

	await floating.locator(".inputbar textarea").press("Enter");
	for (let i = 0; i < 100 && replies.length === 0; i++) await sleep(100);
	assert.equal(replies.length, 1, "detached composer sends through the existing Wiki session");
	// Keep writes in this renderer by default. The native clipboard regression
	// replaces the user's clipboard and needs an explicit --system-clipboard.
	const isolated = !process.argv.includes("--system-clipboard") || process.argv.includes("--isolated-clipboard");
	if (isolated) await floating.evaluate(() => {
		navigator.clipboard.writeText = async text => { globalThis.copied = text; };
		const execute = document.execCommand.bind(document);
		document.execCommand = (name, ...args) => {
			if (name !== "copy") return execute(name, ...args);
			const input = document.activeElement;
			if (!(input instanceof HTMLTextAreaElement)) return false;
			globalThis.copied = input.value.slice(input.selectionStart, input.selectionEnd);
			return true;
		};
	});
	const resetClipboard = value => isolated ? floating.evaluate(text => { globalThis.copied = text; }, value)
		: app.evaluate(({ clipboard }, text) => clipboard.writeText(text), value);
	const copiedText = () => isolated ? floating.evaluate(() => globalThis.copied)
		: app.evaluate(({ clipboard }) => clipboard.readText());
	// Model Chromium refusing clipboard access from the unfocused portal owner.
	await wiki.evaluate(() => { navigator.clipboard.writeText = async () => { throw new DOMException('Document is not focused.', 'NotAllowedError'); }; });
	await resetClipboard('before-copy');
	await floating.bringToFront();
	const codeCopy = floating.locator(".codeblock .copy-btn:visible").first();
	await floating.locator(".codeblock pre code").filter({ hasText: "SEL" }).waitFor();
	assert(await codeCopy.isDisabled(), "the first token is not a complete code block");
	replies[0].append(copyCode.slice(-4) + "\n");
	await floating.locator(".codeblock pre code").filter({ hasText: "SELECT 2;" }).waitFor();
	assert(await codeCopy.isDisabled(), "wait for the closing fence, including the final newline");
	assert.equal(await copiedText(), "before-copy");
	replies[0].append("\x60\x60\x60\n\n");
	await floating.locator(".codeblock .copy-btn:visible:enabled").first().waitFor();
	await codeCopy.click();
	await sleep(300);
	assert.equal(await copiedText(), `${copyCode}\n`, 'detached assistant copies complete code from the focused window');
	await floating.evaluate(() => { navigator.clipboard.writeText = async () => { throw new DOMException('Clipboard unavailable', 'NotAllowedError'); }; });
	await resetClipboard('before-fallback');
	await floating.locator('.codeblock .copy-btn:visible').first().click();
	await sleep(300);
	assert.equal(await copiedText(), `${copyCode}\n`, 'focused-window selection fallback copies the whole code');
	assert.equal(await floating.locator('.clipboard-copy-fallback').count(), 0, 'temporary selection target is removed');
	await floating.evaluate(() => { globalThis.originalExecCommand = document.execCommand; document.execCommand = () => false; });
	await floating.locator('.codeblock .copy-btn:visible').first().click();
	await floating.getByRole('button', { name: '复制失败，请重试', exact: true }).waitFor();
	await floating.evaluate(() => { document.execCommand = globalThis.originalExecCommand; });

	await floating.getByRole("button", { name: "停止任务", exact: true }).click();
	await floating.getByRole("button", { name: "停止任务", exact: true }).waitFor({ state: "detached" });
	await wiki.waitForFunction(() => document.querySelector(".wiki-prose .fp-rich-document")?.getAttribute("contenteditable") === "true");
	await floating.getByRole("link", { name: "Open document", exact: true }).waitFor();
	await floating.locator(".wiki-assistant-context").click();
	await floating.locator("dialog[open]").waitFor();
	await floating.keyboard.press("Escape");
	await floating.locator("dialog[open]").waitFor({ state: "detached" });

	await resetClipboard('before-reply-copy');
	await floating.locator('.reply-actions button').first().click();
	await sleep(300);
	assert((await copiedText()).includes(copyCode), 'whole-reply copy also works in the detached window with clipboard fallback');

	const nextContext = wiki.waitForResponse(response => response.url().includes("/api/wiki") && response.request().postDataJSON()?.action === "chat-context" && response.ok());
	await floating.getByRole("link", { name: "Open document", exact: true }).click();
	await wiki.waitForURL(url => url.searchParams.get("doc") === "other.md");
	await nextContext;
	await floating.locator(".attach-chip.current-file").filter({ hasText: "other.md" }).waitFor();
	// Native title-bar close follows the same interrupt/operation contract.
	await floating.bringToFront();
	await floating.locator(".inputbar textarea").fill("Keep running until close is confirmed");
	await floating.locator(".composer-action.send").click();
	for (let i = 0; i < 100 && replies.length < 2; i++) await sleep(100);
	assert.equal(replies.length, 2);
	const closeWiki = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes("wiki-window=1")).close());
	await closeWiki();
	await wiki.getByRole("dialog", { name: "对话任务仍在运行" }).waitFor();
	await wiki.getByRole("button", { name: "取消", exact: true }).click();
	assert.equal(wiki.isClosed(), false);
	await floating.getByRole("button", { name: "停止任务", exact: true }).waitFor();
	await closeWiki();
	await wiki.getByRole("dialog", { name: "对话任务仍在运行" }).waitFor();
	await Promise.all([
		wiki.waitForEvent("close"),
		wiki.getByRole("button", { name: "中断并继续", exact: true }).click({ noWaitAfter: true }).catch(error => { if (!wiki.isClosed()) throw error; }),
	]);
	assert.equal(main.isClosed(), false);
	assert.deepEqual(errors, []);
	console.log("PASS native assistant: independent window, resize, picker, dock, draft, close/reopen and guarded native close");
}
try { await verifyWindow(); } finally {
	mock.closeAllConnections();
	try { await disposeElectronFixture(app); }
	finally {
		await new Promise(resolve => mock.close(resolve));
		rmSync(base, { recursive: true, force: true, maxRetries: 15 });
	}
}
