import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/omp-profile.mjs";

const base = mkdtempSync(join(tmpdir(), "pi-highlight-"));
const file = join(base, "note.md");
writeFileSync(file, "# Highlight test\n\nOriginal paragraph.\n\n> [!TIP]\n> A helpful tip.\n\n> [!WARNING]\n> A warning.\n\n> A regular quote.\n\nAnother paragraph.\n");
let server, browser;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: base, ...profileEnv(join(base, "data")) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, colorScheme: "light" });
	page.setDefaultTimeout(10000);
	await page.goto(`http://127.0.0.1:${server.port}`);
	const dialog = page.locator(".wiki-document-dialog[open]");
	const editor = dialog.locator(".wiki-prose .fp-rich-document");
	await page.locator(".workspace-files-toggle").click();
	const open = async () => {
		await page.locator('[data-tree-node="note.md"]').click();
		await editor.waitFor();
	};
	const save = async () => {
		await page.keyboard.press("ControlOrMeta+s");
		await dialog.locator(".fp-header-status", { hasText: "已保存" }).waitFor();
		return readFileSync(file, "utf8");
	};
	const highlight = editor.locator('blockquote[data-rich-highlight="note"]');
	await open();
	await editor.locator("p").first().evaluate(element => {
		element.closest("[contenteditable]").focus();
		const range = document.createRange();
		range.selectNodeContents(element);
		getSelection().removeAllRanges();
		getSelection().addRange(range);
	});
	await dialog.getByRole("toolbar", { name: "文档格式" }).getByRole("button", { name: "粗体", exact: true }).click();
	assert.equal(await editor.locator("strong, b").first().innerText(), "Original paragraph.");
	await editor.locator("p", { hasText: "Another paragraph." }).evaluate(element => {
		element.closest("[contenteditable]").focus();
		const range = document.createRange();
		range.selectNodeContents(element);
		range.collapse(false);
		getSelection().removeAllRanges();
		getSelection().addRange(range);
	});
	await page.keyboard.press("Enter");
	await page.keyboard.type("/highlight");
	await page.getByRole("option", { name: "高亮块", exact: true }).click();
	await highlight.waitFor();
	await page.keyboard.insertText("举个例子：这是高亮内容。");
	assert.match(await highlight.innerText(), /举个例子/);
	const saved = await save();
	assert(saved.includes("> [!NOTE]"), saved);
	assert(saved.includes("**Original paragraph.**"), saved);
	assert(saved.includes("> 举个例子：这是高亮内容。"), saved);
	assert(!saved.includes("data-rich-"), saved);
	await dialog.locator(".wiki-modal-header > button").last().click();
	await dialog.waitFor({ state: "detached" });
	await open();
	await highlight.waitFor();
	assert.match(await highlight.innerText(), /举个例子/);
	for (const [appearance, expected] of [
		["light", ["rgb(222, 236, 255)", "rgb(225, 247, 239)", "rgb(251, 240, 209)"]],
		["dark", ["rgb(35, 55, 76)", "rgb(32, 61, 52)", "rgb(68, 60, 36)"]],
	]) {
		await page.evaluate(mode => { document.documentElement.dataset.appearance = mode; }, appearance);
		const colors = await editor.evaluate(root => ["note", "tip", "warning"].map(kind =>
			getComputedStyle(root.querySelector(`blockquote[data-rich-highlight="${kind}"]`)).backgroundColor));
		assert.deepEqual(colors, expected, appearance);
		assert.equal(await editor.locator("blockquote:not([data-rich-highlight])").evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
	}
	await highlight.locator("p").fill("修改后的高亮内容");
	const edited = await save();
	assert(edited.includes("> 修改后的高亮内容"), edited);
	for (const kind of ["NOTE", "TIP", "WARNING"]) assert.equal(edited.split(`[!${kind}]`).length, 2);
	assert(edited.includes("> A regular quote."));
	assert(!edited.includes("data-rich-"));
	console.log("PASS Markdown callouts, ordinary quotes, light and dark colors, insertion, edits, disk and reopen");
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(base, { recursive: true, force: true, maxRetries: 10 });
}
