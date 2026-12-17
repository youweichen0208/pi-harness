import assert from "node:assert/strict";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/omp-profile.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = mkdtempSync(join(tmpdir(), "pi-notes-api-"));
const token = "notes-test-only";
let server, browser, base;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function start() {
	server = await startIsolatedHarness({ env: {
		PI_WEB_TOKEN: token, PI_WEB_CWD: root, ...profileEnv(join(root, "data")),
	} });
	base = "http://127.0.0.1:" + server.port;
}
async function api(path = "", method = "GET", body, headers = {}) { return fetch(`${base}/api/notes${path}${path.includes("?") ? "&" : "?"}token=${token}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined }); }
async function until(test) { for (let i = 0; i < 100; i++) { if (await test()) return; await sleep(100); } throw new Error("Condition timeout"); }
async function sourceEditor(page) {
	const source = page.getByRole("button", { name: "Markdown 源码", exact: true });
	if (await source.count()) await source.click();
	return page.getByLabel("小记正文", { exact: true });
}
try {
	await start();
	assert.equal((await fetch(`${base}/api/notes`)).status, 401);
	assert.equal((await api("", "GET", undefined, { Origin: "https://evil.example" })).status, 403);
	assert.equal((await api("", "POST", { title: 3 })).status, 400);
	const note = (await (await api("", "POST", { title: "API", body: "searchable body", pinned: false })).json()).note;
	assert.equal((await (await api("?q=SEARCHABLE")).json()).notes.length, 1);
	const update = { ...note, body: "retained" };
	const responses = await Promise.all([api(`/${note.id}`, "PUT", update), api(`/${note.id}`, "PUT", update)]);
	assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
	assert.equal((await api(`/${note.id}`, "DELETE", { version: 1 })).status, 409);
	await server.stop(); await start();
	assert.equal((await (await api(`/${note.id}`)).json()).note.body, "retained");
	assert.equal((await api(`/${note.id}`, "DELETE", { version: 2 })).status, 200);
	console.log("PASS notes API: auth, origin, validation, search, concurrent conflict, restart and deletion");
	if (process.argv.includes("--browser")) {
		const { chromium } = await import("playwright-core");
		const { CHROME_PATH } = await import("./lib/chrome.mjs");
		browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
		const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
		const page = await context.newPage();
		const outgoing = [];
		page.on("websocket", socket => socket.on("framesent", ({ payload }) => outgoing.push(JSON.parse(String(payload)))));
		await page.goto(`${base}/?token=${token}`);
		const chatInput = page.locator(".inputbox textarea");
		await chatInput.fill("chat draft survives notes");
		await page.getByRole("button", { name: "小记", exact: true }).click();
		await page.getByRole("button", { name: "新建小记", exact: true }).first().click();
		await page.getByLabel("小记标题", { exact: true }).fill("Personal");
		await page.getByRole("button", { name: "Markdown 源码", exact: true }).click();
		await (await sourceEditor(page)).fill("- [ ] test task\n\n## Heading\n\nprivate note body");
		await until(async () => (await (await api()).json()).notes[0]?.body.includes("private note body"));
		const style = async selector => page.locator(selector).evaluate(el => {
			const heading = getComputedStyle(el.querySelector("h2"));
			const task = getComputedStyle(el.querySelector("li")), list = getComputedStyle(el.querySelector("ul"));
			const paragraph = getComputedStyle(el.querySelector("p"));
			return {
				title: [heading.fontSize, heading.lineHeight, heading.marginTop],
				marker: task.listStyleType, spacing: [list.margin, list.padding, task.margin, task.padding, paragraph.margin, paragraph.lineHeight],
			};
		});
		await page.locator(".notes-modes button").first().click();
		const rich = await style(".notes-editor .fp-rich-document");
		assert.equal(rich.marker, "none", "a task already has a checkbox");
		assert(parseFloat(rich.title[2]) > 0, "the heading is separated from the previous block");
		await page.getByRole("button", { name: "预览", exact: true }).click();
		assert.deepEqual(await style(".notes-preview"), rich, "consistent note typography across modes");
		await page.locator(".notes-preview input[type=checkbox]").check();
		await until(async () => (await (await api()).json()).notes[0]?.body.match(/^-\s+\[x\]/));
		await page.getByRole("button", { name: "置顶", exact: true }).click();
		await until(async () => (await (await api()).json()).notes[0]?.pinned);
		await page.getByRole("button", { name: "对话", exact: true }).click();
		assert.equal(await chatInput.inputValue(), "chat draft survives notes");
		await page.getByRole("button", { name: "小记", exact: true }).click();
		if (await page.getByRole("button", { name: "编辑", exact: true }).count()) await page.getByRole("button", { name: "编辑", exact: true }).click();
		const saved = (await (await api()).json()).notes[0];
		const second = await context.newPage();
		await second.goto(`${base}/?token=${token}`);
		await second.getByRole("button", { name: "小记", exact: true }).click();
		await second.locator(".note-list-item").first().click();
		await second.getByLabel("小记标题", { exact: true }).fill("Remote winner");
		await until(async () => (await (await api(`/${saved.id}`)).json()).note.title === "Remote winner");
		await (await sourceEditor(page)).fill("local conflict draft");
		await page.getByText("小记已在其他窗口修改或删除。", { exact: false }).waitFor();
		assert.equal(await (await sourceEditor(page)).inputValue(), "local conflict draft");
		await page.getByRole("button", { name: "另存为新小记", exact: true }).click();
		await until(async () => (await (await api()).json()).notes.length === 2);
		await page.locator(".notes-error").waitFor({ state: "detached" });
		await page.route("**/api/notes/*", route => route.request().method() === "PUT" ? route.abort() : route.continue());
		await (await sourceEditor(page)).fill("offline preserved draft");
		await page.locator(".notes-error").waitFor();
		await page.getByRole("button", { name: "对话", exact: true }).click();
		await page.getByRole("button", { name: "小记", exact: true }).click();
		assert.equal(await (await sourceEditor(page)).inputValue(), "offline preserved draft");
		assert.equal(await page.evaluate(() => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }), true);
		await page.unroute("**/api/notes/*");
		await page.locator(".notes-error").getByRole("button", { name: "重试", exact: true }).click();
		await until(async () => (await (await api()).json()).notes.some(note => note.body === "offline preserved draft"));
		// Keep typing after the server commits but before the response reaches the editor.
		await page.route("**/api/notes/*", async route => {
			if (route.request().method() !== "PUT") { await route.continue(); return; }
			const response = await route.fetch(); await sleep(700); await route.fulfill({ response });
		});
		await (await sourceEditor(page)).fill("first in flight");
		await until(async () => (await (await api()).json()).notes.some(note => note.body === "first in flight"));
		await (await sourceEditor(page)).fill("newer edit survives response");
		await until(async () => (await (await api()).json()).notes.some(note => note.body === "newer edit survives response"));
		await page.getByRole("status").filter({ hasText: "已保存" }).waitFor();
		await page.unroute("**/api/notes/*");
		await page.getByLabel("搜索标题与正文", { exact: true }).fill("not present");
		await page.getByText("没有找到匹配的小记", { exact: true }).waitFor();
		await page.getByLabel("搜索标题与正文", { exact: true }).fill("");
		assert.equal(await page.locator(".global-navigation").evaluate(el => Math.round(el.getBoundingClientRect().width)), 232);
		assert.equal(await page.locator(".global-navigation .workspace-directory").count(), 1);
		await page.locator(".project-panel-toggle").click();
		await page.evaluate(() => document.activeElement?.blur());
		await page.mouse.move(800, 400);
		await page.locator(".workspace-directory").waitFor({ state: "hidden" });
		assert.equal(await page.locator(".drawer-left").evaluate(el => el.getBoundingClientRect().width), 56);
		await page.locator(".project-panel-toggle").click();
		await page.locator(".workspace-directory").waitFor();
		await page.screenshot({ path: join(tmpdir(), "pi-notes-desktop.png") });
		await page.evaluate(() => { localStorage.setItem("pi-harness:theme", "graphite"); window.dispatchEvent(new StorageEvent("storage", { key: "pi-harness:theme" })); });
		await page.locator('html[data-appearance="dark"]').waitFor({ state: "attached" });
		await page.screenshot({ path: join(tmpdir(), "pi-notes-dark.png") });
		page.once("dialog", dialog => dialog.accept());
		await page.getByRole("button", { name: "删除小记", exact: true }).click();
		await until(async () => (await (await api()).json()).notes.length === 1);
		await second.close();
		await page.setViewportSize({ width: 390, height: 844 });
		await page.locator(".topbar .brand .panel-toggle").click();
		await page.waitForFunction(() => Math.abs(document.querySelector(".drawer-left.open")?.getBoundingClientRect().x ?? -1000) < 1);
		assert.equal(await page.locator(".drawer-left.open").evaluate(el => el.getBoundingClientRect().width), 240);
		await page.screenshot({ path: join(tmpdir(), "pi-notes-mobile.png") });
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
		assert.equal(outgoing.filter(message => ["prompt", "new_chat", "set_cwd"].includes(message.type)).length, 0, "notes never create agent work or change cwd");
		console.log("PASS notes browser: autosave, task checkbox, pins, chat draft, conflict copy, offline retry, leave protection, search and responsive layout");
	}
} finally { await browser?.close(); await server?.stop(); rmSync(root, { recursive: true, force: true, maxRetries: 10 }); }
