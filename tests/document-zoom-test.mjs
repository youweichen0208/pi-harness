// Measure rendered sizes in Chromium. Computed font sizes do not include CSS zoom.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { wikiFixtureEnv } from "./lib/omp-profile.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";

const base = mkdtempSync(join(tmpdir(), "document-zoom-"));
const cwd = join(base, "library");
mkdirSync(cwd);
const note = "---\ntags: [VeryLongTagWithoutBreaksForNarrowReadingWindows]\n---\n\n"
	+ "# 阅读指南\n\n第一段。\n\n## 示例\n\n```ts\nconst answer = 42;\n```\n\n"
	+ "跨屏段落。" + "连续缩放仍能找到这里。".repeat(160) + "\n\n"
	+ Array.from({ length: 30 }, (_, i) => "## 小节 " + i + "\n\n段落 " + i + "。" + "继续阅读。".repeat(20)).join("\n\n") + "\n";
writeFileSync(join(cwd, "README.md"), note);
writeFileSync(join(cwd, "sample.ts"), "export const answer = 42;\n");
writeFileSync(join(cwd, "cells.ipynb"), JSON.stringify({
	nbformat: 4, nbformat_minor: 5, metadata: {},
	cells: [{ id: "one", cell_type: "markdown", metadata: {}, source: "Markdown" }],
}));
copyFileSync("build/icon.png", join(cwd, "image.png"));

const desktop = { width: 1440, height: 930 };
const height = node => node.first().evaluate(el => el.getBoundingClientRect().height);
const near = (value, expected, label) => assert(Math.abs(value - expected) < 1, label + " " + value + " vs " + expected);
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
function controls(root) {
	const group = root.getByRole("group", { name: "文档缩放" });
	return {
		plus: group.getByRole("button", { name: "放大文档" }),
		minus: group.getByRole("button", { name: "缩小文档" }),
		level: group.getByRole("button", { name: /恢复到 100%/ }),
	};
}

async function checkReading(page, root) {
	const { plus, minus, level } = controls(root);
	const editor = root.locator(".fp-rich-document");
	await editor.waitFor();
	await page.evaluate(() => document.fonts.ready);
	await settle(page);
	const title = root.locator(".wiki-document-heading h1");
	const body = editor.locator("p").first();
	const code = editor.locator("pre").first();
	const toolbar = root.locator(".wiki-document-toolbar");
	const original = await Promise.all([title, body, code, toolbar].map(height));
	await body.evaluate(el => {
		el.closest("[contenteditable]").focus();
		const range = document.createRange();
		range.selectNodeContents(el);
		const selection = getSelection();
		selection.removeAllRanges();
		selection.addRange(range);
	});
	await plus.click();
	assert.equal(await level.innerText(), "110%");
	assert.equal(await page.evaluate(() => getSelection().toString()), "第一段。");
	for (const [i, node] of [title, body, code].entries()) near(await height(node), original[i] * 1.1, "single zoom");
	assert.equal(await height(toolbar), original[3]);
	await minus.click();
	await minus.click();
	assert.equal(await level.innerText(), "90%");
	near(await height(body), original[1] * 0.9, "zoom out");
	await level.click();
	assert.equal(await level.innerText(), "100%");
	assert.equal(await height(body), original[1]);

	const word = await editor.locator("p", { hasText: "跨屏段落。" }).evaluateHandle(el => {
		const range = document.createRange();
		range.setStart(el.firstChild, 900);
		const scroll = el.closest(".wiki-scroll");
		scroll.scrollTop += range.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 18;
		return range;
	});
	const wordY = () => word.evaluate(range => range.getBoundingClientRect().top);
	const start = await wordY();
	for (let i = 0; i < 4; i++) await plus.click();
	assert(Math.abs(await wordY() - start) < 50, "zoom keeps the same passage within a line");
	await level.click();
	assert(Math.abs(await wordY() - start) < 2, "reset returns to the same word");
	await word.dispose();

	const paragraph = editor.locator("p", { hasText: "段落 15。" });
	await paragraph.evaluate(el => {
		getSelection().collapse(el, 0);
		el.scrollIntoView({ block: "start" });
	});
	await settle(page);
	const y = await paragraph.evaluate(el => el.getBoundingClientRect().top);
	await plus.click();
	await settle(page);
	near(await paragraph.evaluate(el => el.getBoundingClientRect().top), y, "reading position");
	await root.locator(".wiki-scroll").evaluate(el => el.scrollTop = el.scrollHeight);
	await plus.click();
	assert(await root.locator(".wiki-scroll").evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop < 2));
	await root.locator(".wiki-scroll").evaluate(el => el.scrollTop = 0);
}

let server, browser;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...wikiFixtureEnv(join(base, "data")) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const main = await browser.newPage({ viewport: desktop, reducedMotion: "reduce" });
	main.context().setDefaultTimeout(10000);
	const errors = [];
	main.context().on("weberror", event => errors.push(event.error().message));
	await main.goto("http://127.0.0.1:" + server.port);
	await main.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
	await main.locator('.workspace-files-toggle').click();
	await main.locator('[data-tree-node="README.md"]').click();
	const dialog = main.locator(".wiki-document-dialog[open]");
	const md = controls(dialog);
	assert.equal(await md.level.innerText(), "100%");
	const chat = dialog.locator(".wiki-assistant-header");
	const chatHeight = await height(chat);
	await checkReading(main, dialog);
	assert.equal(await height(chat), chatHeight);
	await dialog.locator(".wiki-width-toggle").click();
	assert.equal(await md.level.innerText(), "120%");
	await main.setViewportSize({ width: 320, height: 700 });
	for (let i = 0; i < 8; i++) await md.plus.click();
	assert.equal(await md.level.innerText(), "200%");
	assert(await md.plus.isDisabled());
	await settle(main);
	assert(await dialog.locator(".wiki-document-toolbar, .wiki-unified-toolbar, .wiki-scroll").evaluateAll(nodes =>
		nodes.every(el => el.scrollWidth <= el.clientWidth + 1)), "no horizontal overflow at 320px");
	await md.level.click();
	for (let i = 0; i < 5; i++) await md.minus.click();
	assert.equal(await md.level.innerText(), "50%");
	assert(await md.minus.isDisabled());
	await md.level.click();
	await md.plus.focus();
	await main.keyboard.press("Enter");
	await main.setViewportSize(desktop);
	await dialog.locator(".wiki-window-close").click();
	await dialog.waitFor({ state: "detached" });
	assert.equal(readFileSync(join(cwd, "README.md"), "utf8"), note);

	const popup = main.waitForEvent("popup");
	await openKnowledge(main, cwd, "README.md");
	const wiki = await popup;
	await wiki.setViewportSize(desktop);
	const view = wiki.locator(".wiki-workbench");
	const library = controls(view);
	assert.equal(await library.level.innerText(), "110%", "new Wiki window uses the saved reading preference");
	await library.level.click();
	await checkReading(wiki, view);
	const open = name => view.locator('.wiki-tree-main[title="' + name + '"]').click();
	await open("sample.ts");
	const line = view.locator(".fp-edit-line");
	const enlarged = await height(line);
	const frame = await height(view.locator(".fp-code-editor"));
	assert.equal(await library.level.innerText(), "120%");
	await library.level.click();
	near(enlarged, await height(line) * 1.2, "code");
	near(await height(view.locator(".fp-code-editor")), frame, "code viewport stays fixed");
	await open("cells.ipynb");
	const cell = view.locator(".nb-editor section .md");
	const normal = await height(cell);
	const tools = await height(view.locator(".nb-toolbar"));
	await library.plus.click();
	near(await height(cell), normal * 1.1, "notebook");
	assert.equal(await height(view.locator(".nb-toolbar")), tools);
	await open("image.png");
	await view.locator(".wiki-image").waitFor();
	assert.equal(await library.level.count(), 0, "images keep their own viewer");
	assert.equal(readFileSync(join(cwd, "README.md"), "utf8"), note);
	assert.deepEqual(errors, []);
	console.log("PASS document zoom in Markdown and Wiki, bounds, reset, reading position, selection and file safety");
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(base, { recursive: true, force: true, maxRetries: 10 });
}
