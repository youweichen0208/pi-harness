import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { wikiFixtureEnv } from "./lib/pi-profile.mjs";
import { openKnowledge } from "./lib/open-knowledge.mjs";
/** Explicit evidence links work without index membership and open read-only. No model calls. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";

const base = realpathSync(mkdtempSync(join(tmpdir(), "doc-evidence-")));
const cwd = join(base, "workspace");
mkdirSync(join(cwd, "knowledge/evidence/source"), { recursive: true });
writeFileSync(join(cwd, "README.md"), "# Knowledge entry\n\n[原始资料](./knowledge/evidence/source/original.md)\n");
writeFileSync(join(cwd, "knowledge/manifest.json"), JSON.stringify({ kind: "pi-harness-knowledge", version: 1, evidenceDirectory: "evidence" }));
const rawPath = join(cwd, "knowledge/evidence/source/original.md"), raw = "# Archived evidence\n\n原始文件内容应保持不变。\n";
writeFileSync(rawPath, raw);

const server = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...wikiFixtureEnv(join(base, "data")) } });
const { port } = server;
let browser;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	let page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	page.setDefaultTimeout(15000);
	const errors = []; page.on("pageerror", error => errors.push(error.message));
	await page.goto(`http://127.0.0.1:${port}`);
	await page.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
	const popup = page.waitForEvent("popup");
	await openKnowledge(page, cwd, "README.md");
	page = await popup;
	page.setDefaultTimeout(15000);
	page.on("pageerror", error => errors.push(error.message));
	await page.locator(".wiki-document-heading h1", { hasText: "Knowledge entry" }).waitFor();
	await page.locator(".wiki-prose a", { hasText: "原始资料" }).click();
	await page.locator(".wiki-document-heading h1", { hasText: "Archived evidence" }).waitFor();
	assert.equal(await page.locator(".wiki-prose [contenteditable=true]").count(), 0);
	assert.equal(readFileSync(rawPath, "utf8"), raw);
	assert.deepEqual(errors, []);
	console.log("PASS explicit unindexed evidence navigation and read-only document rendering");
} catch (error) { console.error(server.logs.slice(-6000)); throw error; }
finally {
	await browser?.close();
	await server.stop();
	rmSync(base, { recursive: true, force: true, maxRetries: 10 });
}
