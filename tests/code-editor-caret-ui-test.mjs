import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
/** A pointer on a painted code line must place the native textarea caret on that line. */
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";

const cwd = mkdtempSync(join(tmpdir(), "code-editor-caret-"));
const lines = [
	"<!doctype html>", "<html>", "<head>", "<meta charset=\"utf-8\">", "<title>Test</title>",
	"<link rel=\"stylesheet\" href=\"../web/src/styles.css\">", "<style>",
	"  body { margin: 0; background: var(--bg); }", "  /* A comment above the selected line */",
	"  .bg-text {ddx", "    padding: 24px 10%;", "    color: var(--text-faint);", "  }", "</style>", "</head>", "</html>",
];
writeFileSync(join(cwd, "caret.html"), lines.join("\n"));
let server, browser;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...profileEnv(join(cwd, "data"), { models: { providers: {} } }) } });
	const { port } = server;
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
	await page.goto(`http://localhost:${port}`);
	const setupClose = page.locator(".setup-modal .modal-head > button");
	await setupClose.waitFor();
	await setupClose.click();
	await page.locator(".workspace-files-toggle").click();
	await page.locator(".file-name", { hasText: "caret.html" }).click();
	await page.locator(".fp-edit-line[data-line='10']").waitFor();
	await page.locator(".fp-code-editor").evaluate((node) => node.style.setProperty("--fp-zoom", "1.5"));
	assert.equal(await page.locator(".fp-editor").evaluate((node) => getComputedStyle(node).whiteSpace), "pre");
	const line10 = await page.locator(".fp-edit-line[data-line='10'] .fp-edit-text").boundingBox();
	await page.mouse.click(line10.x + 50, line10.y + line10.height / 2);
	const caretLine = await page.locator(".fp-editor").evaluate((node) => node.value.slice(0, node.selectionStart).split("\n").length);
	assert.equal(caretLine, 10, `clicking painted line 10 placed caret on line ${caretLine}`);
	await page.locator(".fp-code-editor").evaluate((node) => { node.classList.remove("no-wrap"); node.querySelector("textarea").wrap = "soft"; });
	const wrappedLine10 = await page.locator(".fp-edit-line[data-line='10'] .fp-edit-text").boundingBox();
	await page.mouse.click(wrappedLine10.x + 50, wrappedLine10.y + wrappedLine10.height / 2);
	const wrappedCaretLine = await page.locator(".fp-editor").evaluate((node) => node.value.slice(0, node.selectionStart).split("\n").length);
	assert.equal(wrappedCaretLine, 10, `clicking wrapped painted line 10 placed caret on line ${wrappedCaretLine}`);
	console.log("PASS code editor: painted line 10 and textarea caret stay aligned after zoom");
} finally {
	await browser?.close();
	await server?.stop();
}
