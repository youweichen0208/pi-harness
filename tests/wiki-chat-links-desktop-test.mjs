import { testEnv } from "./lib/test-env.mjs";
import { workspaceFixture } from "./lib/workbench-navigation.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";
// Real Electron, local streaming model, isolated data. Run after npm run build.
// Desktop-only regression: chat links must not navigate the Wiki renderer to /file.md.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { _electron as electron } from "playwright-core";
import { listenIsolated } from "./lib/isolated-server.mjs";
import { disposeElectronFixture, electronWindow } from "./lib/electron-window.mjs";
const base = realpathSync(mkdtempSync(join(tmpdir(), "wiki-chat-links-")));
const cwd = join(base, "work");
const second = join(base, "second"), empty = join(base, "empty");
mkdirSync(second); mkdirSync(empty);
writeFileSync(join(second, "README.md"), "# Second workspace\n\nOther folder content.\n");
mkdirSync(cwd);
writeFileSync(join(cwd, "README.md"), "# Starting document\n\nOriginal content.\n");
writeFileSync(join(cwd, "other.md"), "# Other document\n\nTarget content.\n");
writeFileSync(join(cwd, "reference notes.txt"), "Notes from the same workspace.\n");

const fixtureModels = port => ({ providers: { local: {
	api: "openai-completions", baseUrl: `http://127.0.0.1:${port}`, apiKey: "unused",
	models: [{ id: "unused", reasoning: false, input: ["text"], contextWindow: 32000, maxTokens: 4096 }],
} } });

const replies = [];
const mock = createServer(async (req, res) => {
	if (req.method === "GET") {
		res.writeHead(200, { "content-type": "application/json" });
		res.end('{"data":[]}');
		return;
	}
	for await (const chunk of req) { /* Drain the local prompt. */ }
	res.writeHead(200, { "content-type": "text/event-stream" });
	const emit = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
		id: "local", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }],
	})}\n\n`);
	const target = replies.length === 0 ? "other.md" : "README.md";
	replies.push({
		append: text => emit({ content: text }),
		finish: () => { emit({}, "stop"); res.end("data: [DONE]\n\n"); },
	});
	// No blank line yet: the link starts in the active streaming tail.
	emit({ role: "assistant", content: `[Open document](${target}) [Open text](./reference%20notes.txt#L1)` });
});
let app, wiki;
const errors = [];
try {
	const port = await listenIsolated(mock);
	app = await electron.launch({ args: [".", `--user-data-dir=${join(base, "profile")}`], env: {
		...testEnv(), ...workspaceFixture(join(base, "data"), [cwd], { entries: ["chat", "wiki"], models: fixtureModels(port) }),
	} });
	// Record external opens instead of launching the user's real browser.
	await app.evaluate(({ shell, BrowserWindow }) => {
		globalThis.wikiLinkExternal = [];
		shell.openExternal = async url => { globalThis.wikiLinkExternal.push(url); };
		for (const window of BrowserWindow.getAllWindows()) window.setSize(1440, 1000);
	});
	const main = await electronWindow(app);
	await main.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
	// This suite exercises docked chat; native floating coverage lives in wiki-assistant-window-test.
	await main.evaluate(() => localStorage.setItem("pi-wiki-assistant-docked", "true"));
	await openKnowledge(main, cwd, "README.md");
	wiki = await electronWindow(app, "wiki-window=1");
	wiki.on("pageerror", error => errors.push(error.message));
	const editor = wiki.locator(".wiki-prose .fp-rich-document");
	await editor.waitFor();
	const original = new URL(wiki.url());
	const client = original.searchParams.get("client");
	const navigations = [];
	wiki.on("request", request => { if (request.isNavigationRequest()) navigations.push(request.url()); });
	const checkWindow = async (path, expectedCwd = original.searchParams.get("cwd")) => {
		const url = new URL(wiki.url());
		assert.equal(url.searchParams.get("wiki-window"), "1");
		assert.equal(url.searchParams.get("client"), client);
		assert.equal(url.searchParams.get("cwd"), expectedCwd);
		assert.equal(url.searchParams.get("doc"), path);
		assert.equal(await wiki.locator(".wiki-view:not(.hidden)").count(), 1);
		assert.equal(await main.locator(".wiki-view:not(.hidden)").count(), 0);
		assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 2);
		assert.deepEqual(await app.evaluate(() => globalThis.wikiLinkExternal), []);
		assert.deepEqual(navigations, [], "file clicks never reload the document window");
	};
	const showChat = async () => {
		if (!await wiki.locator(".wiki-assistant").isVisible()) await wiki.getByRole("button", { name: "问 pi-harness", exact: true }).click();
		await wiki.locator(".wiki-assistant .chip-model", { hasText: "unused" }).waitFor({ timeout: 35000 });
	};
	const send = async () => {
		const before = replies.length;
		const input = wiki.locator(".inputbar textarea");
		await input.fill("Show document link");
		// Click the enabled button: native focus can remain on the document after navigation.
		await wiki.locator(".wiki-assistant .composer-action.send:enabled").click();
		for (let i = 0; i < 200 && replies.length === before; i++) await sleep(50);
		assert.equal(replies.length, before + 1, await wiki.locator("body").innerText());
		await wiki.locator(".wiki-agent-chat a", { hasText: "Open document" }).last().waitFor();
	};
	const picker = wiki.getByRole("dialog", { name: "更换知识库文件夹", exact: true });
	const pickFolder = async target => {
		if (!await picker.isVisible()) {
			if (!await wiki.locator(".wiki-sidebar").isVisible()) await wiki.getByRole("button", { name: "打开目录" }).click();
			await wiki.locator(".wiki-sidebar").getByRole("button", { name: "更换知识库文件夹", exact: true }).click();
		}
		await picker.locator("input").fill(target);
		await picker.getByRole("button", { name: "更换知识库文件夹", exact: true }).click();
	};

	const link = wiki.locator(".wiki-agent-chat a", { hasText: "Open document" }).last();
	const interrupt = wiki.getByRole("dialog", { name: "对话任务仍在运行", exact: true });
	await showChat(); await send();
	// Active tail: cancel must leave both the document and running reply intact.
	await wiki.locator(".wiki-agent-chat a", { hasText: "Open text" }).click();
	await interrupt.getByRole("button", { name: "取消", exact: true }).click();
	await checkWindow("README.md");
	await link.click(); await interrupt.waitFor();
	const confirmStyle = await interrupt.getByRole("button", { name: "中断并继续", exact: true }).evaluate(button => ({ background: getComputedStyle(button).backgroundColor, color: getComputedStyle(button).color }));
	assert.notEqual(confirmStyle.background, "rgba(0, 0, 0, 0)", "interrupt confirmation needs a visible background outside Wiki token scope (#122)");
	await interrupt.getByRole("button", { name: "取消", exact: true }).click();
	await checkWindow("README.md");
	// Folder switches use the same explicit interruption guard.
	await pickFolder(second); await interrupt.waitFor();
	await interrupt.getByRole("button", { name: "取消", exact: true }).click();
	await checkWindow("README.md");
	// Cancelling the interrupt keeps the pending folder choice editable.
	await picker.getByTitle("取消", { exact: true }).click();
	await picker.waitFor({ state: "detached" });
	// Freeze that same link by appending another paragraph. This failed before the fix.
	replies[0].append("\n\nContinuing reply.");
	await wiki.locator(".wiki-agent-chat .msg-text", { hasText: "Continuing reply." }).waitFor();
	await link.click(); await interrupt.waitFor();
	await interrupt.getByRole("button", { name: "取消", exact: true }).click();
	await checkWindow("README.md");
	await link.click(); await interrupt.waitFor();
	await interrupt.getByRole("button", { name: "中断并继续", exact: true }).click();
	await wiki.waitForFunction(() => new URL(location.href).searchParams.get("doc") === "other.md");
	await editor.getByText("Target content.", { exact: true }).waitFor();
	await checkWindow("other.md");

	// Settled reply: switching must still flush edits and preserve a failed save.
	await showChat(); await send(); replies[1].finish();
	await wiki.waitForFunction(() => document.querySelector(".wiki-prose .fp-rich-document")?.getAttribute("contenteditable") === "true");
	await wiki.route(/\/api\/wiki(?:\?|$)/, route => route.request().postDataJSON().action === "write"
		? route.fulfill({ status: 503, json: { error: "Simulated save failure" } }) : route.continue());
	await editor.locator("p").last().evaluate(element => {
		element.closest("[contenteditable]").focus();
		const range = document.createRange(); range.selectNodeContents(element); range.collapse(false);
		const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
	});
	await wiki.keyboard.type(" Preserve this draft.");
	await wiki.getByRole("button", { name: "保存失败 · 重试", exact: true }).waitFor();
	await link.click();
	const unsaved = wiki.locator(".wiki-confirm"); await unsaved.waitFor();
	await checkWindow("other.md");
	assert((await editor.innerText()).includes("Preserve this draft."));
	assert(!readFileSync(join(cwd, "other.md"), "utf8").includes("Preserve this draft."));
	await unsaved.getByRole("button", { name: "取消", exact: true }).click();
	await wiki.unrouteAll({ behavior: "ignoreErrors" });
	await link.click();
	await wiki.waitForFunction(() => new URL(location.href).searchParams.get("doc") === "README.md");
	await editor.getByText("Original content.", { exact: true }).waitFor();
	assert(readFileSync(join(cwd, "other.md"), "utf8").includes("Preserve this draft."));
	await checkWindow("README.md");
	// Failed directory validation preserves the current Wiki and permits retry.
	await pickFolder(join(base, "missing"));
	await picker.getByRole("alert").waitFor();
	await checkWindow("README.md");
	await picker.getByTitle("取消", { exact: true }).click();
	// A failed save blocks folder navigation, then a retry flushes the same draft.
	await wiki.route(/\/api\/wiki(?:\?|$)/, route => route.request().postDataJSON().action === "write"
		? route.fulfill({ status: 503, json: { error: "Simulated folder save failure" } }) : route.continue());
	await editor.locator("p").last().evaluate(element => {
		element.closest("[contenteditable]").focus();
		const range = document.createRange(); range.selectNodeContents(element); range.collapse(false);
		const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
	});
	await wiki.keyboard.type(" Saved before changing folders.");
	await wiki.getByRole("button", { name: "保存失败 · 重试", exact: true }).waitFor();
	await pickFolder(second);
	await wiki.locator(".wiki-confirm").waitFor();
	await checkWindow("README.md");
	await wiki.locator(".wiki-confirm").getByRole("button", { name: "取消", exact: true }).click();
	await wiki.unrouteAll({ behavior: "ignoreErrors" });
	await pickFolder(second);
	await editor.getByText("Other folder content.", { exact: true }).waitFor();
	await wiki.waitForFunction(() => new URL(location.href).searchParams.get("doc") === "README.md");
	await checkWindow("README.md", second);
	assert(readFileSync(join(cwd, "README.md"), "utf8").includes("Saved before changing folders."));
	await main.locator('.workspace-files-toggle').click();
	// The panel mounts before the server returns the directory listing.
	await main.locator('[data-tree-node="other.md"]').waitFor();
	assert.equal(await main.locator('[data-tree-node=""]').getAttribute("title"), cwd);
	assert.equal(await main.locator('[data-tree-node="other.md"]').count(), 1, "main project is unchanged");
	await wiki.reload(); await editor.getByText("Other folder content.", { exact: true }).waitFor();
	navigations.length = 0; // The explicit reload above is intentional.
	await checkWindow("README.md", second);
	// Confirm interrupt while changing folders; empty directories remain usable.
	await showChat(); await send();
	await pickFolder(empty); await interrupt.waitFor();
	await interrupt.getByRole("button", { name: "中断并继续", exact: true }).click();
	await wiki.waitForFunction(target => new URL(location.href).searchParams.get("cwd") === target, empty);
	await wiki.locator(".wiki-empty").waitFor();
	await checkWindow(null, empty);
	if (!await wiki.locator(".wiki-sidebar").isVisible()) {
		await wiki.locator(".wiki-empty").getByRole("button", { name: "浏览或新建文档" }).click();
	}
	await wiki.locator(".wiki-sidebar.open").waitFor();
	assert.equal(await wiki.locator(".wiki-sidebar.open").count(), 1);
	assert(await wiki.locator(".wiki-tree-actions .wiki-tree-new > button").isEnabled());

	assert.deepEqual(errors, []);
	console.log("PASS Electron Wiki chat links: active/frozen/settled, cancel/interrupt, save failure/retry, folder switching/reload/empty/invalid, same window and client");
} catch (error) {
	if (wiki && !wiki.isClosed()) console.error({
		url: wiki.url(),
		editor: await wiki.locator(".wiki-prose .fp-rich-document").allTextContents(),
		dialogs: await wiki.getByRole("dialog").allTextContents(),
		save: await wiki.locator(".wiki-save-status, .wiki-error, .wiki-confirm").allTextContents(),
	});
	throw error;
} finally {
	await wiki?.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
	// End only this test's model streams and Electron process, including failure paths.
	mock.closeAllConnections();
	await disposeElectronFixture(app);
	mock.closeAllConnections();
	await new Promise(resolve => mock.close(resolve));
	// The last Pi session write can race cleanup of the isolated data directory.
	rmSync(base, { recursive: true, force: true, maxRetries: 10 });
}
