import { openKnowledge } from "./lib/open-knowledge.mjs";
import { wikiInsert } from "./lib/wiki-toolbar.mjs";
/** Locked OMP, isolated workspace and local model: Wiki mode contracts (ADR-0003 独立窗口). */
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { portUp } from "./lib/port-utils.mjs";
import { testEnv } from "./lib/test-env.mjs";

const port = 9270;
assert.equal(await portUp(port), false, "isolated port must be free");
assert.equal(await portUp(port + 1), false);
const base = realpathSync(mkdtempSync(join(tmpdir(), "doc-evidence-")));
const cwd = join(base, "workspace"), home = join(base, "home"), data = join(base, "data");
mkdirSync(join(cwd, "knowledge/evidence/source"), { recursive: true });
writeFileSync(join(cwd, "README.md"), "# Knowledge entry\n\nSelected exact passage.\n\n[Other](./other.md)\n\n" + Array.from({length: 80}, (_, i) => `Paragraph ${i}.\n\n`).join(""));
writeFileSync(join(cwd, "knowledge/manifest.json"), JSON.stringify({ kind: "pi-harness-knowledge", version: 1, evidenceDirectory: "evidence" }));
const rawPath = join(cwd, "knowledge/evidence/source/original.md"), raw = "# Archived evidence\n\n原始文件内容应保持不变。\n";
writeFileSync(rawPath, raw);
writeFileSync(join(cwd, "background.txt"), "export const background = true;\n");
writeFileSync(join(cwd, "other.md"), "# Other document\n\nOther text.\n");
let releaseReply;
let responseGate = new Promise(resolve => { releaseReply = resolve; });
const mock = createServer(async (req, res) => {
	if (req.method === "GET") { res.writeHead(200, { "content-type": "application/json" }); res.end('{"data":[{"id":"unused"}]}'); return; }
	let raw = ""; for await (const chunk of req) raw += chunk;
	res.writeHead(200, { "content-type": "text/event-stream" });
	const isTitleGen = /concise title|session title|short title/i.test(raw);
	if (isTitleGen) {
		for (const [delta, finish_reason] of [[{role: "assistant", content: "Wiki"}, null], [{}, "stop"]]) res.write(`data: ${JSON.stringify({id: "local", object: "chat.completion.chunk", choices: [{index: 0, delta, finish_reason}]})}\n\n`);
		res.end("data: [DONE]\n\n");
		return;
	}
	await Promise.race([responseGate, new Promise(resolve => res.once("close", resolve))]);
	if (res.destroyed || res.writableEnded) return;
	for (const [delta, finish_reason] of [[{role: "assistant", content: Array.from({length: 50}, (_, i) => `Reply paragraph ${i}.\n\n`).join("")}, null], [{}, "stop"]]) res.write(`data: ${JSON.stringify({id: "local", object: "chat.completion.chunk", choices: [{index: 0, delta, finish_reason}]})}\n\n`);
	res.end("data: [DONE]\n\n");
});
await new Promise(r => mock.listen(port + 1, "127.0.0.1", r));
const modelsYml = JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: `http://127.0.0.1:${port + 1}`, apiKey: "unused", models: [{ id: "unused", name: "Unused local model", input: ["text"], contextWindow: 32000, maxTokens: 4096 }] } } });
for (const dir of [join(home, ".omp", "agent"), join(data, "omp", "profiles", "wiki", ".omp", "agent")]) {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "models.yml"), modelsYml);
}
const server = spawn(process.execPath, ["dist/server/index.js"], { env: { ...testEnv(), PORT: String(port), PI_WEB_TOKEN: "", PI_WEB_HOST: "127.0.0.1", PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: data, PI_WEB_OMP_HOME: home }, stdio: ["ignore", "pipe", "pipe"] });
let log = "", browser;
const errors = [];
server.stdout.on("data", data => { log += data; }); server.stderr.on("data", data => { log += data; });
try {
	for (let i = 0; i < 150 && !await portUp(port); i++) {
		assert.equal(server.exitCode, null, log);
		await new Promise(resolve => setTimeout(resolve, 100));
	}
	const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
	assert.equal(health.pid, server.pid);
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	page.setDefaultTimeout(15000);
	// 每个窗口自己的 WebSocket 上跟踪最新快照会话、发送的 prompt 与切会话导航。
	const states = new Map();
	// Conversation ids ("c2"…) are only unique WITHIN one ClientSession — every
	// window counts its own. Qualify snapshots with the window's URL client id
	// so cross-window comparisons (main vs Wiki, reused window vs before) are valid.
	const clientOf = target => { try { return new URL(target.url()).searchParams.get("client") ?? "main"; } catch { return "main"; } };
	const track = target => {
		const state = { conversation: undefined, prompts: [], navigation: [] };
		states.set(target, state);
		target.on("pageerror", error => errors.push(error.message));
		target.on("websocket", ws => {
			ws.on("framereceived", ({payload}) => { const message = JSON.parse(String(payload)); if (message.type === "snapshot" || message.type === "snapshot_delta") { state.conversation = `${clientOf(target)}:${message.state.conversationId}`; state.lastState = { id: message.state.conversationId, ready: message.state.omp?.ready, model: message.state.model?.id, err: message.state.errorMessage, isStreaming: message.state.isStreaming }; } });
			ws.on("framesent", ({payload}) => { const message = JSON.parse(String(payload)); if (message.type === "switch_conversation") state.navigation.push(message); if (message.type === "prompt") state.prompts.push(message); });
		});
		return state;
	};
	const main = track(page);
	let failWrites = false, delayWrites = false, holdDocument = null;
	const actions = [];
	// Context 级路由：主页面与 Wiki 弹窗的 /api/wiki 都经过这里。
	await page.context().route("**/api/wiki", async route => {
		const body = route.request().postDataJSON(); actions.push(body.action);
		if (body.action === "chat-document" && holdDocument) { await holdDocument; return route.continue(); }
		if (body.action === "write" && failWrites) return route.fulfill({status: 503, json: {error: "Save unavailable"}});
		if (body.action === "write" && delayWrites) { const response = await route.fetch(); await new Promise(r => setTimeout(r, 600)); return route.fulfill({response}); }
		return route.continue();
	});
	await page.goto(`http://127.0.0.1:${port}`);
	await page.locator(".conn-dot.ok").first().waitFor({state: "attached"});
	await page.locator(".inputbar .chip-model", { hasText: "Unused local model" }).waitFor({ timeout: 30000 });
	const input = page.locator(".inputbar textarea");
	/** @type {import("playwright-core").Page | null} */
	let wikiPage = null, wiki;
	const wireWiki = target => {
		wikiPage = target;
		target.setDefaultTimeout(20000);
		wiki = {
			page: target,
			state: track(target),
			view: target.locator(".wiki-view:not(.hidden)"),
			editor: target.locator(".wiki-prose .fp-rich-document"),
			input: target.locator(".inputbar textarea"),
		};
	};
	/** 从主窗口文件树进入 Wiki：打开（或复用）独立 Wiki 窗口，主窗口保持 normal 视图。 */
	const open = async () => {
		const reuse = wikiPage && !wikiPage.isClosed();
		const popupPromise = reuse ? null : page.context().waitForEvent("page");
		await openKnowledge(page, cwd, "README.md");
		if (!reuse) wireWiki(await popupPromise);
		await wiki.view.waitFor(); await wiki.editor.waitFor();
		for (const key of ["model", "thinking"]) assert.equal(new URL(wiki.page.url()).searchParams.has(key), false);
	};
	/** The close event is authoritative: Chromium can close before click resolves. */
	const clickToClose = async button => {
		const target = wiki.page;
		await Promise.all([
			target.waitForEvent("close"),
			button.click({noWaitAfter: true}).catch(error => {
				// Only tolerate the expected closed-target race, never a timeout,
				// missing control, failed save, or an unrelated browser error.
				if (!target.isClosed() || !error.message.includes("Target page, context or browser has been closed")) throw error;
			}),
		]);
		assert(target.isClosed(), "Wiki exit must actually close its window");
	};
	const close = () => clickToClose(wiki.page.getByRole("button", {name: "退出 Wiki 模式", exact: true}));

	const select = async () => { await wiki.editor.locator("p").first().evaluate(el => { el.closest("[contenteditable]").focus(); const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }); await wiki.page.locator(".wiki-ask-selection").waitFor(); };
	const append = async text => { await wiki.editor.locator("p").first().evaluate(el => { el.closest("[contenteditable]").focus(); const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }); await wiki.page.keyboard.type(text); };
	const saved = () => wiki.page.locator(".wiki-save-status.saved").waitFor();
	const showChat = async () => {
		if (!await wiki.page.locator(".wiki-agent-host").isVisible()) await wiki.page.getByRole("button", {name: "问 pi-harness", exact: true}).click();
		await wiki.page.locator(".wiki-agent-host").waitFor();
	};

	await input.fill("local background reply"); await input.press("Enter");
	const original = main.conversation;

	// Entering Wiki opens a separate window: the main window keeps the normal
	// conversation (running or not), the Wiki window boots a fresh ephemeral one.
	await open();
	assert.equal(wiki.page.url().includes("wiki-window=1"), true, "Wiki runs in a detached window");
	assert.equal(main.conversation, original, "the main window never leaves its conversation");
	assert.notEqual(wiki.state.conversation, original, "the Wiki window runs a fresh ephemeral conversation");
	const ephemeral = wiki.state.conversation;
	assert.equal(await wiki.editor.getAttribute("contenteditable"), "true");
	assert.equal(await wiki.page.locator(".wiki-outline-panel").isVisible(), true, "outline is the default");
	assert.equal(await wiki.page.locator(".wiki-agent-host").isVisible(), false);
	assert.equal(await wiki.page.locator(".workspace-column > .topbar").count(), 0, "the detached Wiki no longer renders the main app topbar");
	assert.equal(await wiki.page.locator(".statusbar").count(), 0, "the detached Wiki no longer renders the main Git statusbar");
	assert(await wiki.page.locator(".wiki-window-header").isVisible());
	assert.equal(await wiki.page.locator(".wiki-chat-panel, .wiki-composer-area").count(), 0);
	assert.equal(await wiki.page.locator(".inputbar").count(), 1);
	await wiki.page.locator(".wiki-sidebar .file-search-trigger").first().waitFor();
	assert(await wiki.page.locator(".wiki-sidebar").isVisible(), "directory stays open by default");
	assert.equal(await wiki.page.locator(".wiki-toolbar-actions").getByRole("button", { name: "目录", exact: true }).count(), 0);
	await wiki.page.setViewportSize({width: 1440, height: 900});
	await wiki.page.screenshot({path: "tests/scratch/wiki-window-1440.png"});
	// Opening chat shows the EMPTY ephemeral conversation, not the main window's.
	await wiki.page.setViewportSize({width: 1100, height: 800});
	await showChat();
	assert(!(await wiki.page.locator(".messages").innerText()).includes("Reply paragraph"));
	await wiki.page.screenshot({path: "tests/scratch/wiki-window-ask-1100.png"});
	// The Wiki window has no project tree. Files are opt-in in the main window.
	assert.equal(await wiki.page.locator(".file-list-host").isVisible(), false);
	assert.equal(await page.locator(".file-list-host").isVisible(), false);
	await page.locator(".workspace-files-toggle").click();
	await page.locator(".file-list-host").waitFor();
	// The background reply completes in the main window's conversation.
	releaseReply();
	await page.locator(".messages", {hasText: "Reply paragraph 49"}).waitFor();
	const menuModels = async target => {
		const trigger = target.locator(".input-tools .dropdown").filter({has: target.locator(".chip-model")}).getByRole("button").first();
		await trigger.click();
		const menu = target.locator(".dd-menu-model");
		await menu.locator(".dd-item").first().waitFor();
		const items = await menu.locator(".dd-item").allTextContents();
		await trigger.click();
		return items.map(item => item.trim());
	};
	assert.deepEqual(await menuModels(wiki.page), await menuModels(page), "Wiki and normal chat use the same model catalog");
	// Wiki chat carries the open document as its automatic current-file chip.
	assert.equal(await wiki.page.locator(".wiki-agent-chat .attach-chip.current-file").count(), 1, "Wiki chat must attach the open document");
	assert((await wiki.page.locator(".attach-chip.current-file").innerText()).includes("README.md"));
	// Nested search consumes Escape; the workbench stays open.
	await wiki.page.getByRole("button", {name: "搜索文件和正文", exact: true}).click(); await wiki.page.locator(".wiki-search-modal").waitFor();
	await wiki.page.keyboard.press("Escape"); await wiki.page.locator(".wiki-search-modal").waitFor({state: "detached"});
	assert(await wiki.view.isVisible());
	const documentWidth = await wiki.page.locator(".wiki-main").evaluate(el => Math.round(el.getBoundingClientRect().width));
	await wiki.page.getByRole("button", {name: "最近改动", exact: true}).click();
	await wiki.page.locator(".wiki-changes").waitFor();
	assert.equal(await wiki.page.locator(".wiki-changes").evaluate(el => getComputedStyle(el).position), "absolute");
	assert.equal(await wiki.page.locator(".wiki-main").evaluate(el => Math.round(el.getBoundingClientRect().width)), documentWidth, "recent changes overlay instead of squeezing the document");
	await wiki.page.screenshot({path: "tests/scratch/wiki-window-changes-1100.png"});
	await wiki.page.locator(".wiki-changes > header > button").click();
	await wiki.page.locator(".wiki-changes").waitFor({state: "detached"});
	if (await wiki.page.locator(".wiki-agent-host").isVisible()) { await wiki.page.getByRole("button", {name: "收起对话面板", exact: true}).click(); await wiki.page.locator(".wiki-agent-host").waitFor({state: "hidden"}); }
	await wikiInsert(wiki.page, '插入表格');
	await wiki.page.locator(".wiki-table-popover").waitFor();
	await wiki.page.keyboard.press("Escape"); await wiki.page.locator(".wiki-table-popover").waitFor({state: "detached"});
	assert(await wiki.view.isVisible());

	// Exiting closes the Wiki window; the main window never moved and keeps no Wiki chip.
	await close();
	assert.equal(main.conversation, original, "the main window stays on its conversation");
	assert.equal(main.navigation.length, 0, "detached Wiki never drives switch_conversation on the main window");
	assert.equal(await page.locator(".attach-chip.current-file").count(), 0, "the main window never gets a Wiki chip");

	// The main window keeps its draft, attachment and scroll across the Wiki detour.
	await input.fill("Existing draft");
	await page.locator('.inputbar input[type=file]').first().setInputFiles({name: "attachment.txt", mimeType: "text/plain", buffer: Buffer.from("keep attachment")});
	await page.locator(".attach-chip.file").waitFor();
	// Park the transcript with a real wheel gesture: a synthetic scroll event does not
	// leave follow mode (only wheel/pointer intent does), so a hand-set scrollTop would
	// be re-pinned by the next re-render and the check below would prove nothing.
	await page.evaluate(() => document.fonts.ready);
	await page.locator(".messages").hover();
	const range = await page.locator(".messages").evaluate(el => el.scrollHeight - el.clientHeight);
	assert(range > 400, "fixture needs room for a parked reading position");
	await page.mouse.wheel(0, -Math.floor(range / 2));
	await page.waitForFunction(() => {
		const el = document.querySelector(".messages");
		return el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop > 200;
	});
	const chatScroll = await page.locator(".messages").evaluate(el => {
		const max = el.scrollHeight - el.clientHeight;
		return { offset: el.scrollTop, max, distance: max - el.scrollTop };
	});
	assert(chatScroll.offset > 0, `fixture must park above the fold: ${JSON.stringify(chatScroll)}`);
	assert(chatScroll.distance > 200, `fixture must park away from the end: ${JSON.stringify(chatScroll)}`);
	await open();
	assert.notEqual(wiki.state.conversation, ephemeral, "re-entering the same document reuses nothing: a fresh conversation is created");
	// The ephemeral chat composer starts empty — it never inherits main-window drafts.
	assert.equal(await wiki.input.inputValue(), "");
	assert.equal(await wiki.page.locator(".wiki-agent-chat .attach-chip.file").count(), 0);
	// Quotes go to the ephemeral conversation's composer, never the main window.
	await select();
	const quoted = await wiki.page.evaluate(() => getSelection().toString());
	await wiki.page.locator(".wiki-ask-selection").click();
	await wiki.page.waitForFunction(value => document.querySelector(".inputbar textarea")?.value.includes(value), quoted.slice(0, 20));
	assert.equal(await wiki.input.inputValue(), `README.md\n\n> ${quoted}\n\n`);
	await wiki.input.fill("");
	await close();
	assert.equal(await input.inputValue(), "Existing draft"); assert.equal(await page.locator(".attach-chip.file").count(), 1);
	// Restoring the main transcript's scroll is async; sample once it settles instead
	// of racing the first frame after the Wiki window closes.
	await page.waitForFunction(offset => document.querySelector(".messages")?.scrollTop === offset, chatScroll.offset, { timeout: 5000 });
	assert.equal(await page.locator(".messages").evaluate(el => el.scrollTop), chatScroll.offset);

	// Immediate close joins the autosave and flushes pending edits.
	await open();
	await append(" Saved on close.");
	await close();
	assert(readFileSync(join(cwd, "README.md"), "utf8").includes("Saved on close."));

	// Failed saves keep the window open and offer explicit choices.
	await open();
	await wiki.page.getByRole("button", {name: "最近改动", exact: true}).click();
	await wiki.page.locator(".wiki-revision-card").first().waitFor();
	assert.equal(await wiki.page.locator(".wiki-revision-card").first().locator(".wiki-revision-actions").count(), 0, "a single-file revision has one restore control");
	await wiki.page.locator(".wiki-revision-card").first().locator("summary").first().click();
	assert.equal(await wiki.page.locator(".wiki-revision-card").first().locator(".wiki-diff-label").allInnerTexts().then(labels => labels.join("/")), "修改前/修改后");
	await wiki.page.screenshot({path: "tests/scratch/wiki-window-changes-expanded.png"});
	await wiki.page.locator(".wiki-changes > header > button").click();
	failWrites = true; await append(" Unsaved text.");
	await select(); await wiki.page.locator(".wiki-ask-selection").click();
	await wiki.page.locator(".wiki-save-status.failed").waitFor();
	assert(await wiki.view.isVisible());
	await wiki.page.locator(".wiki-view-header > button").last().click(); await wiki.page.locator(".wiki-confirm").waitFor();
	assert(await wiki.page.locator(".wiki-confirm").evaluate(el => el.contains(document.activeElement)));
	await wiki.page.keyboard.press("Escape"); await wiki.page.locator(".wiki-confirm").waitFor({state: "detached"});
	assert(await wiki.view.isVisible(), "Escape cancels the leave guard");
	await wiki.page.locator(".wiki-view-header > button").last().click();
	await clickToClose(wiki.page.getByRole("button", {name: "放弃修改", exact: true}));
	failWrites = false;
	assert(!readFileSync(join(cwd, "README.md"), "utf8").includes("Unsaved text."));

	// First transition wins while its HTTP response is delayed; sending stays blocked.
	await open(); await showChat();
	let releaseDocument; holdDocument = new Promise(resolve => { releaseDocument = resolve; });
	const beforeTransitions = actions.filter(action => action === "chat-document").length;
	const beforePrompts = wiki.state.prompts.length;
	await wiki.page.locator('.wiki-tree-row[title="other.md"]').click();
	for (let i = 0; i < 100 && actions.filter(action => action === "chat-document").length === beforeTransitions; i++) await new Promise(resolve => setTimeout(resolve, 20));
	await wiki.page.locator('.wiki-tree-row[title="README.md"]').click();
	await wiki.input.fill('Retained during transition'); await wiki.input.press('Enter');
	assert.equal(wiki.state.prompts.length, beforePrompts);
	assert.equal(actions.filter(action => action === "chat-document").length, beforeTransitions + 1);
	releaseDocument(); holdDocument = null;
	await wiki.page.locator('.wiki-document-heading h1', { hasText: 'Other document' }).waitFor();
	await wiki.page.locator('.wiki-tree-row[title="README.md"]').click();
	await wiki.page.locator('.wiki-document-heading h1', { hasText: 'Knowledge entry' }).waitFor();
	assert.equal(await wiki.input.inputValue(), 'Retained during transition');
	await wiki.input.fill(''); await close();

	// CAS conflict retains the editor until resolved.
	await open(); await append(" My version."); writeFileSync(join(cwd, "README.md"), "# External\n\nDisk version.\n");
	await select(); await wiki.page.locator(".wiki-ask-selection").click(); await wiki.page.locator(".wiki-conflict").waitFor();
	assert(await wiki.view.isVisible());
	await wiki.page.getByRole("button", {name: "保留我的版本", exact: true}).click(); await saved();

	// The clicked selection is immutable while an asynchronous save completes.
	delayWrites = true; await append(" Quoted change."); await select();
	const selected = await wiki.page.evaluate(() => getSelection().toString());
	await wiki.page.locator(".wiki-ask-selection").click();
	await wiki.page.evaluate(() => getSelection().removeAllRanges());
	await wiki.page.waitForFunction(value => document.querySelector(".inputbar textarea")?.value.includes(value), "Quoted change."); delayWrites = false;
	assert(await wiki.view.isVisible());
	assert.equal(await wiki.input.inputValue(), `README.md\n\n> ${selected}\n\n`);

	// Sending from the Wiki chat prompts the ephemeral conversation, flushing
	// document edits first and attaching the editor snapshot.
	await append(" Saved before panel prompt.");
	failWrites = true;
	await wiki.input.press("Enter"); await wiki.page.locator(".wiki-save-status.failed").waitFor();
	assert.equal(await wiki.editor.getAttribute("contenteditable"), "true");
	failWrites = false;
	responseGate = new Promise(resolve => { releaseReply = resolve; });
	await wiki.input.press("Enter");
	await wiki.page.waitForFunction(() => document.querySelector(".wiki-prose [contenteditable=false]"));
	// Navigation locks the editor while the save is in flight. Wait for actual prompt delivery.
	for (let i = 0; i < 200 && wiki.state.prompts.length === beforePrompts; i++) await wiki.page.waitForTimeout(25);
	assert.equal(wiki.state.prompts.length, beforePrompts + 1);
	assert(readFileSync(join(cwd, "README.md"), "utf8").includes("Saved before panel prompt."));
	const attachment = wiki.state.prompts.at(-1).attachments.find(a => a.path === "README.md");
	assert.equal(attachment.editorSnapshot.text, readFileSync(join(cwd, "README.md"), "utf8"));
	assert.equal(attachment.editorSnapshot.dirty, false);
	assert(attachment.editorSnapshot.version);
	const wikiConversation = wiki.state.conversation;
	assert.notEqual(wikiConversation, original);

	// Switching documents while the Wiki conversation runs asks before
	// interrupting; the interrupted conversation is deleted (Q8/Q13).
	await wiki.editor.locator("a", {hasText: "Other"}).click();
	await wiki.page.locator(".wiki-confirm", {hasText: "对话任务仍在运行"}).waitFor();
	await wiki.page.getByRole("button", {name: "取消", exact: true}).click();
	assert(await wiki.view.isVisible());
	await wiki.editor.locator("a", {hasText: "Other"}).click();
	await wiki.page.getByRole("button", {name: "中断并继续", exact: true}).click();
	await wiki.page.locator(".wiki-document-heading h1", {hasText: "Other document"}).waitFor();
	assert.notEqual(wiki.state.conversation, wikiConversation, "switching documents opens its own Wiki conversation");
	assert.equal(await wiki.page.locator(".wiki-assistant").isVisible(), true, "a new document preserves the open panel");
	await showChat();
	assert((await wiki.page.locator(".attach-chip.current-file").innerText()).includes("other.md"));
	assert.equal(await wiki.page.locator(".attach-chip.current-file .attach-remove").count(), 0, "the bound document cannot be dismissed");

	// The file tree keeps creation and deletion actions without a reference shortcut.
	await wiki.page.locator(".wiki-sidebar .file-search-trigger").first().waitFor();
	const folder = wiki.page.locator('.wiki-tree-row[title="knowledge"]');
	await folder.waitFor();
	assert.equal(await wiki.page.locator(".file-reference-action").count(), 0);

	// A page refresh re-enters Wiki mode and reattaches the SAME ephemeral
	// conversation (Q15); the chat transcript survives the reload.
	await showChat();
	try { await wiki.page.locator(".wiki-assistant .chip-model", { hasText: "Unused local model" }).waitFor({ timeout: 20000 }); }
	catch (e) { console.error("DIAG 351:", wiki.state.lastState, await wiki.page.locator(".wiki-assistant").innerText()); throw e; }
	responseGate = new Promise(resolve => { releaseReply = resolve; });
	await wiki.input.fill("Wiki only question"); await wiki.input.press("Enter");
	await wiki.page.waitForFunction(() => document.querySelector(".wiki-prose [contenteditable=false]"));
	const inactiveTreeActions = await wiki.page.locator(".wiki-tree-row .wiki-entry-menu:disabled").evaluateAll(buttons => buttons.filter(button => !button.closest(".wiki-tree-row")?.matches(":hover, :focus-within")).map(button => getComputedStyle(button).opacity));
	assert(inactiveTreeActions.length > 0 && inactiveTreeActions.every(opacity => opacity === "0"), "sending must not reveal disabled actions in every Wiki folder row");
	releaseReply();
	await wiki.page.locator(".messages", {hasText: "Wiki only question"}).waitFor();
	const beforeReload = wiki.state.conversation;
	await wiki.page.reload();
	await wiki.page.locator(".wiki-window-header").waitFor();
	await wiki.view.waitFor(); await wiki.editor.waitFor();
	try { await wiki.page.locator(".messages", {hasText: "Wiki only question"}).waitFor({timeout: 8000}); } catch (e) {
		console.error("[dbg-reload] url:", wiki.page.url());
		console.error("[dbg-reload] messages:", (await wiki.page.locator(".messages").innerText().catch(() => "(none)")).slice(0, 300));
		console.error("[dbg-reload] conversation:", wiki.state.conversation, "beforeReload:", beforeReload);
		console.error("[dbg-reload] wiki-confirm:", await wiki.page.locator(".wiki-confirm").count(), "conflict:", await wiki.page.locator(".wiki-conflict").count());
		throw e;
	}
	assert.equal(wiki.state.conversation, beforeReload, "refresh reattaches the same ephemeral conversation");

	// Reusing the open window with a different document boots that document
	// instead of reattaching the stale one (named-window navigation).
	await openKnowledge(page, cwd, "other.md");
	await wiki.page.locator(".wiki-document-heading h1", {hasText: "Other document"}).waitFor();
	for (let i = 0; i < 100 && wiki.state.conversation === beforeReload; i++) await new Promise(r => setTimeout(r, 100));
	assert.notEqual(wiki.state.conversation, beforeReload, "navigating the reused window replaces the conversation");

	// Exiting deletes the ephemeral conversation by closing the window; the main
	// window's conversation and navigation history are untouched throughout.
	await close();
	assert.equal(main.conversation, original);
	assert.equal(main.navigation.length, 0, "exit never switches the main window");

	// Main chat file links now use the single-document modal and main conversation.
	await page.evaluate(() => window.dispatchEvent(new CustomEvent("pi-harness:open-tool-file", {detail: {path: "README.md"}})));
	await page.locator(".single-document-editor").waitFor();
	assert.equal(page.context().pages().length, 1);
	await page.keyboard.press("Escape");
	await page.locator(".single-document-editor").waitFor({ state: "detached" });
	await page.locator(".messages", {hasText: "local background reply"}).waitFor();

	// A background preview on the main window keeps its own context; the Wiki
	// window carries its own chip and closing it leaves the preview untouched.
	await page.evaluate(() => window.dispatchEvent(new CustomEvent("pi-harness:open-tool-file", {detail: {path: "background.txt"}})));
	await page.locator(".attach-chip.current-file", {hasText: "background.txt"}).waitFor();
	await page.locator(".fp-editor, .fp-code-editor, .fp-markdown").first().waitFor();
	await open();
	await showChat();
	await wiki.page.locator(".attach-chip.current-file", {hasText: "README.md"}).waitFor();
	const knowledgeRow = wiki.page.locator('.wiki-tree-main[title="knowledge"]').locator('..');
	await knowledgeRow.hover();
	await knowledgeRow.getByRole("button", {name: "更多操作 · knowledge"}).click();
	await knowledgeRow.getByRole("button", {name: "文件夹", exact: true}).click();
	const folderDraft = wiki.page.locator(".wiki-tree-create-row");
	await folderDraft.waitFor();
	assert.equal(await folderDraft.locator(".tree-icon-folder").count(), 1, "new folder is named in its tree row");
	await folderDraft.locator("input").fill("inline-created");
	await folderDraft.locator("input").press("Enter");
	const newFolderRow = wiki.page.locator('.wiki-tree-main[title="knowledge/inline-created"]').locator('..');
	await newFolderRow.waitFor();
	assert.equal(realpathSync(join(cwd, "knowledge/inline-created")), join(cwd, "knowledge/inline-created"));
	await newFolderRow.hover();
	await newFolderRow.getByRole("button", {name: "更多操作 · inline-created"}).click();
	await newFolderRow.getByRole("button", {name: /Markdown/}).click();
	const fileDraft = wiki.page.locator(".wiki-tree-create-row");
	await fileDraft.waitFor();
	assert.equal(await fileDraft.locator(".tree-icon-document").count(), 1, "new file is named in its tree row");
	await fileDraft.locator("input").fill("inline-note.md");
	await wiki.page.screenshot({path: "tests/scratch/wiki-inline-create.png"});
	await fileDraft.locator("input").press("Enter");
	await wiki.page.locator('.wiki-tree-main[title="knowledge/inline-created/inline-note.md"]').waitFor();
	assert.equal(readFileSync(join(cwd, "knowledge/inline-created/inline-note.md"), "utf8"), "");
	await newFolderRow.hover();
	await newFolderRow.getByRole("button", { name: "更多操作 · inline-created" }).click();
	await newFolderRow.getByRole("button", { name: "删除文件夹", exact: true }).click();
	await wiki.page.getByRole("dialog", { name: "删除文件夹" }).getByRole("button", { name: "取消" }).click();
	assert(existsSync(join(cwd, "knowledge/inline-created/inline-note.md")), "cancel keeps the folder contents");
	await newFolderRow.hover();
	await newFolderRow.getByRole("button", { name: "更多操作 · inline-created" }).click();
	await newFolderRow.getByRole("button", { name: "删除文件夹", exact: true }).click();
	await wiki.page.getByRole("dialog", { name: "删除文件夹" }).getByRole("button", { name: "删除", exact: true }).click();
	await newFolderRow.waitFor({ state: "detached" });
	assert.equal(existsSync(join(cwd, "knowledge/inline-created")), false);
	// Removing the tree row precedes the asynchronous fallback-document switch.
	// Wait for navigation admission to reopen before testing the exit action.
	await wiki.page.waitForFunction(() => {
		const folder = document.querySelector(".wiki-view .file-search-trigger");
		return folder && !folder.disabled && !new URL(location.href).searchParams.get("doc")?.includes("inline-created/");
	});
	await wiki.editor.waitFor();
	await close();
	await page.locator(".attach-chip.current-file", {hasText: "background.txt"}).waitFor();

	// Mobile: the Wiki window's chat panel is an overlay toggled from the view header.
	await open();
	if (await wiki.page.locator(".wiki-agent-host").isVisible()) { await wiki.page.getByRole("button", {name: "收起对话面板", exact: true}).click(); await wiki.page.locator(".wiki-agent-host").waitFor({state: "hidden"}); }
	await wiki.page.setViewportSize({width: 720, height: 800});
	await wiki.page.reload();
	await wiki.page.locator(".wiki-window-header").waitFor();
	await wiki.view.waitFor(); await wiki.editor.waitFor();
	assert.equal(await wiki.page.locator(".wiki-assistant").isVisible(), false);
	assert(await wiki.page.locator(".wiki-window-header").evaluate(el => el.scrollWidth <= el.clientWidth), "720px titlebar stays inside the window");
	await wiki.page.screenshot({path: "tests/scratch/wiki-window-720.png"});
	await wiki.page.setViewportSize({width: 390, height: 844});
	assert(await wiki.page.locator(".wiki-window-header").evaluate(el => el.scrollWidth <= el.clientWidth), "390px titlebar stays inside the window");
	await wiki.page.screenshot({path: "tests/scratch/wiki-window-390.png"});
	await wiki.page.getByRole("button", {name: "问 pi-harness", exact: true}).click();
	assert(await wiki.page.locator(".wiki-assistant").isVisible());
	await wiki.page.getByRole("button", {name: "收起对话面板", exact: true}).click();
	assert.equal(await wiki.page.locator(".wiki-assistant").isVisible(), false);
	await close();
	assert.deepEqual(errors, []);
	console.log("PASS wiki mode: detached window, persistent Wiki conversations, main-window isolation, interrupt confirm, window reuse, refresh restore, save/conflict/quote, explorer and mobile");
} catch (error) { console.error("pageerrors:", errors); console.error(log.slice(-6000)); throw error; }
finally {
	releaseReply();
	await browser?.close();
	await new Promise(r => mock.close(r));
	if (server.exitCode === null && server.signalCode === null) { const stopped = once(server, "exit"); server.kill(); await stopped; }
	rmSync(base, { recursive: true, force: true, maxRetries: 10 });
}
