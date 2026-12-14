import { stopFixtureServer } from "./lib/isolated-server.mjs";
/** File-open workflow: explicit references, compact header, source/diff and external edits. */
import { profileEnv } from "./lib/omp-profile.mjs";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { portUp } from "./lib/port-utils.mjs";
import { testEnv } from "./lib/test-env.mjs";

const port = 8992;
const cwd = mkdtempSync(join(tmpdir(), "file-open-ux-"));
const path = join(cwd, "note.txt");
writeFileSync(path, "# Heading\n\nAlpha `beta`.\n");
writeFileSync(join(cwd, "code.ts"), "export const value = 1;\n");
execFileSync("git", ["init", "-q"], { cwd });
execFileSync("git", ["add", "code.ts"], { cwd });
execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "initial"], { cwd });
writeFileSync(join(cwd, "code.ts"), "export const value = 2;\nexport const extra = true;\n");
let server;
let browser;
try {
	assert.equal(await portUp(port), false);
	server = spawn(process.execPath, ["dist/server/index.js"], { env: { ...testEnv(), PORT: String(port), PI_WEB_CWD: cwd, ...profileEnv(join(cwd, "data")) }, stdio: ["ignore", "pipe", "pipe"] });
	let serverOutput = "";
	server.stderr.on("data", (chunk) => { serverOutput += chunk; });
	for (let i = 0; i < 100 && !await portUp(port); i++) await sleep(100);
	assert(await portUp(port), serverOutput);
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
	await page.goto(`http://localhost:${port}`);
	page.setDefaultTimeout(12000);
	await page.locator(".file-name", { hasText: "note.txt" }).click();
	const editor = page.locator(".fp-editor");
	await editor.waitFor();
	assert.equal(await page.locator(".attach-chip.reference").count(), 0, "opening a file must not attach a path reference");
	await page.locator(".inputbox .attach-chip.current-file").waitFor();
	const header = await page.locator(".fp-title-row").boundingBox();
	assert(header.height < 58, `header should occupy one row: ${header.height}`);
	assert.equal(await page.locator(".fp-foot").count(), 0);

	await page.locator(".fp-reference").click();
	assert.equal(await page.locator(".attach-chip.reference").count(), 1, "manual reference appears as an explicit attachment");
	await page.locator(".attach-chip.reference button").click();
	await editor.focus();
	await editor.evaluate(el => {const i=el.value.indexOf("Alpha");el.setSelectionRange(i,i)});
	await editor.press("Shift+ArrowRight");
	await page.locator(".fp-quote-selection").waitFor();
	const quote = await page.locator(".fp-quote-selection").boundingBox();
	const quoteStyle = await page.locator(".fp-quote-selection").evaluate((node) => { const style = getComputedStyle(node); return { position: style.position, left: style.left, right: style.right, top: style.top, bottom: style.bottom }; });
	assert(quote && quote.width < 360 && quote.height < 64, `selection quote must stay a compact button: ${JSON.stringify({ quote, quoteStyle })}`);
	await page.locator(".fp-quote-selection").click();
	await page.locator(".attach-chip.lines").waitFor();
	assert.match(await page.locator(".attach-chip.lines").textContent(), /note\.txt.*3/);
	await editor.fill("Heading updated\n");
	await page.locator(".fp-header-save").waitFor();
	assert.equal(readFileSync(path, "utf8"), "# Heading\n\nAlpha `beta`.\n", "preview edits should remain drafts until saved");
	await page.locator(".fp-header-save").click();
	await page.waitForFunction(() => document.querySelector(".fp-header-status")?.textContent?.includes("已保存"));
	assert.match(readFileSync(path, "utf8"), /Heading updated/, "save should write preview edits to disk");

	await page.locator(".fp-editor").fill("# Heading\n\nLocal draft.\n");
	await page.locator(".fp-header-save").waitFor();

	writeFileSync(path, "# Heading\n\nChanged by pi.\n");
	await page.locator(".fp-external-banner").waitFor({ timeout: 10000 });
	await page.locator(".fp-external-banner").getByRole("button", { name: "对比" }).click();
	await page.locator(".fp-external-comparison").waitFor();
	assert.match(await page.locator(".fp-external-comparison").textContent(), /Local draft/);
	assert.match(await page.locator(".fp-external-comparison").textContent(), /Changed by pi/);
	await page.getByRole("button",{name:"编辑",exact:true}).click();
	const handle = await page.locator(".layout > .resize-right").boundingBox();
	await page.mouse.move(handle.x + handle.width / 2, handle.y + 120);
	await page.mouse.down();
	await page.mouse.move(handle.x - 80, handle.y + 120);
	await page.mouse.up();
	const savedShare = await page.evaluate(() => Number(localStorage.getItem("pi-harness:editor-share")));
	assert(savedShare > 0.45 && savedShare < 0.7, "dragging left grows the editor");
	const separator = page.locator(".layout > .resize-right");
	await separator.press("ArrowRight");
	assert(await page.evaluate(() => Number(localStorage.getItem("pi-harness:editor-share"))) < savedShare);
	await separator.press("ArrowLeft");
	await page.locator(".fp-back").click();
	await page.locator(".fp-leave").getByRole("button", { name: "放弃修改" }).click();
	await page.reload();

	await page.locator(".file-name", { hasText: "note.txt" }).click();
	await editor.waitFor();
	const restoredShare = await page.evaluate(() => {
		const chat = document.querySelector(".view-pane:not(.hidden) .main").getBoundingClientRect().width;
		const editor = document.querySelector(".layout > .drawer-right").getBoundingClientRect().width;
		return editor / (chat + editor);
	});
	assert(Math.abs(restoredShare - savedShare) < 0.005);
	await page.locator(".fp-back").click();
	await page.locator(".file-name", { hasText: "code.ts" }).click();
	await page.locator(".fp-code-editor").waitFor();
	assert.equal(await page.locator(".fp-embedded").getAttribute("data-code-theme"), "light");
	assert(await page.locator(".fp-code-editor").evaluate((node) => getComputedStyle(node).backgroundColor) !== "rgb(31, 29, 26)");
	assert.equal(await page.locator(".fp-code-editor").evaluate((node) => node.classList.contains("no-wrap")), true);
	await page.locator(".fp-edit-marker.changed").first().waitFor();
	await page.locator(".fp-edit-marker.added").first().waitFor();

	await page.locator(".fp-header-action", { hasText: "改动 1" }).click();
	await page.locator(".fp-diff-view").waitFor();
	await page.getByRole("button", { name: "编辑", exact: true }).click();
	await page.locator(".fp-editor").waitFor();
	await page.getByRole("button", { name: "只读", exact: true }).click();
	await page.locator(".fp-code").waitFor();
	await page.locator(".fp-more summary").click();
	await page.getByRole("button", { name: "开启自动换行" }).click();
	assert.equal(await page.locator(".fp-code").evaluate((node) => node.classList.contains("no-wrap")), false);
	assert(await page.locator(".fp-code-text").first().evaluate((node) => parseFloat(getComputedStyle(node).textIndent)) < 0);
	// A persisted dark code theme also applies to a reopened source dialog.
	await page.keyboard.press("Escape");
	await page.locator(".code-workspace").waitFor({ state: "detached" });
	await page.evaluate(() => localStorage.setItem("pi-harness:code-theme", "dark"));
	await page.locator(".file-name", { hasText: "code.ts" }).click();
	await page.locator('.code-workspace [data-code-theme="dark"]').waitFor();
	console.log("PASS file-open UX: header, references, source, diff markers, code theme, wrap, external change banner");
} finally {
	await browser?.close();
	await stopFixtureServer(server);
	rmSync(cwd, { recursive: true, force: true, maxRetries: 10 });
}
