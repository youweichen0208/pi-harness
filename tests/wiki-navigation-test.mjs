// Measure text readiness separately from native session binding and the link index.
import { openKnowledge } from "./lib/open-knowledge.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { wikiFixtureEnv } from "./lib/pi-profile.mjs";
import assert from 'node:assert/strict';

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from './lib/chrome.mjs';

const base = mkdtempSync(join(tmpdir(), 'wiki-navigation-')), cwd = join(base, 'work'), other = join(base, 'other');
mkdirSync(other); writeFileSync(join(other, 'README.md'), '# Other workspace\n\nDifferent content.');
mkdirSync(cwd);

for (let i = 0; i < 500; i++) writeFileSync(join(cwd, `doc-${String(i).padStart(3, '0')}.md`), `# Document ${i}\n\n## Introduction\n\n${(i < 2 ? ('Ordinary document text about reading and editing. '.repeat(4) + 'See [[doc-000]] for references.\n\n').repeat(430) : 'Ordinary document text with [[doc-000]] references.\n\n'.repeat(20))}`);
const server = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...wikiFixtureEnv(join(base, 'data')) } });
let browser, page, lastSnapshot;
const errors = [], created = [], durations = [];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const holdIndex = Promise.withResolvers();
let intercept = null;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const main = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	const context = main.context();
	context.on("weberror", e => errors.push(e.error().message));
	context.on("page", popup => popup.on("websocket", socket => socket.on("framereceived", ({ payload }) => {
		const event = JSON.parse(String(payload));
		if (event.type === "snapshot" || event.type === "snapshot_delta") lastSnapshot = event.state;
	})));
	let fail = false, indexing = true;
	await context.route("**/api/wiki", async route => {
		const body = route.request().postDataJSON(), start = performance.now();
		if (body.action === "chat-document") {
			created.push(body.path);
			if (fail) { fail = false; return route.fulfill({ status: 400, json: { error: "Simulated initialization failure" } }); }
		}
		if (indexing && body.action === "document-references") await holdIndex.promise;
		try {
			const response = await route.fetch();
			if (body.action === "document-content") {
				durations.push(performance.now() - start);
				if (intercept && body.path === intercept.path) {
					const gate = intercept;
					intercept = null;
					gate.started.resolve();
					await gate.release.promise;
				}
			}
			await route.fulfill({ response });
		} catch { await route.abort().catch(() => {}); }
	});
	const path = n => "doc-" + String(n).padStart(3, "0") + ".md";
	const select = n => page.locator('.wiki-tree-main[title="' + path(n) + '"]').click();
	const editable = n => page.waitForFunction(n => document.querySelector('.wiki-document-heading h1')?.textContent === "Document " + n &&
		document.querySelector('.wiki-prose [contenteditable=true]')?.getClientRects().length, n);
	const sessionReady = async () => {
		for (let i = 0; i < 1200 && !lastSnapshot?.runtime?.ready; i++) await wait(25);
		assert(lastSnapshot?.wiki && lastSnapshot.runtime.ready && lastSnapshot.sessionId, "bound Wiki Pi session");
		return lastSnapshot.conversationId;
	};
	const delayContent = n => {
		const gate = intercept = { path: path(n), started: Promise.withResolvers(), release: Promise.withResolvers() };
		return {
			async started() {
				const timer = setTimeout(() => gate.started.reject(Error("Missing delayed body")), 10000);
				try { await gate.started.promise; } finally { clearTimeout(timer); }
			},
			release: gate.release.resolve,
		};
	};
	await main.goto("http://127.0.0.1:" + server.port);
	await main.locator(".conn-dot.ok").first().waitFor({ state: "attached" });
	const popup = main.waitForEvent("popup");
	await openKnowledge(main, cwd, path(0));
	page = await popup;
	page.setDefaultTimeout(20000);
	await editable(0);
	const editor = page.locator(".wiki-prose .fp-rich-document");
	assert.match(await page.locator(".wiki-document-meta").innerText(), /引用加载中/);
	await editor.locator("p").first().click();
	await page.keyboard.press("End");
	await page.keyboard.type(" kept draft");
	await page.locator(".wiki-ask-toggle").click();
	const input = page.locator(".wiki-agent-host .inputbar textarea");
	await input.fill("question draft");
	indexing = false;
	holdIndex.resolve();
	await page.getByText("引用加载中").waitFor({ state: "hidden" });
	const first = await sessionReady();
	assert.match(await editor.innerText(), /kept draft/);
	assert.equal(await input.inputValue(), "question draft");
	await page.keyboard.press("ControlOrMeta+s");
	await page.locator(".wiki-save-status.saved").waitFor();
	await select(1);
	await editable(1);
	assert.notEqual(await sessionReady(), first);
	assert.equal(await input.inputValue(), "", "per-document drafts");

	// A late body from B must not replace C or reset the draft saved for A.
	await select(0);
	await editable(0);
	assert.equal(await sessionReady(), first);
	assert.equal(await input.inputValue(), "question draft");
	const before = created.length;
	const delayed = delayContent(1);
	await select(1);
	await delayed.started();
	await select(2);
	await editable(2);
	delayed.release();
	await sessionReady();
	await editable(2);
	assert.deepEqual(created.slice(before), [path(1), path(2)]);
	await input.fill("retry keeps this");
	fail = true;
	await select(3);
	await page.getByText("Simulated initialization failure", { exact: true }).first().waitFor();
	await editable(2);
	assert.equal(await input.inputValue(), "retry keeps this");
	await select(3);
	await editable(3);
	await sessionReady();
	assert.deepEqual(created.slice(-2), [path(3), path(3)]);
	await select(2);
	await editable(2);
	assert.equal(await input.inputValue(), "retry keeps this");
	// Measure click -> actual editable article; placeholders never qualify.
	const count = Number(process.env.WIKI_NAV_SAMPLES ?? 20);
	assert(Number.isSafeInteger(count) && count > 0);
	const p95 = times => Math.round([...times].sort((a,b) => a - b)[Math.ceil(times.length * .95) - 1]);
	const editorTimes = [], sessionTimes = [];
	for (const scenario of ["switch", "return", "reload"]) {
		editorTimes.length = sessionTimes.length = 0;
		for (let i = 0; i < count; i++) {
			if (scenario === "return") { await select(2); await editable(2); await sessionReady(); }
			if (scenario === "reload") lastSnapshot = undefined;
			const start = performance.now(), n = scenario === "reload" ? (count - 1) % 2 : i % 2;
			if (scenario === "reload") await page.reload();
			else await select(n);
			await editable(n);
			editorTimes.push(performance.now() - start);
			await sessionReady();
			sessionTimes.push(performance.now() - start);
		}
		console.log(scenario, "editor P95 ms", p95(editorTimes), "session P95 ms", p95(sessionTimes), "samples", count);
		assert(p95(editorTimes) <= 1000, scenario + " editor P95 <= 1s");
	}
	console.log("content request P95 ms", p95(durations));
	await select(3); await editable(3); await sessionReady();
	// Paragraphs contain navigable Wiki links. Place the caret on plain text.
	await editor.locator("p").first().evaluate(p => {
		p.closest("[contenteditable]").focus();
		getSelection().collapse(p.firstChild, 1);
	});
	await page.keyboard.type(" unsaved");
	writeFileSync(join(cwd, "doc-003.md"), "# External version\n\nChanged on disk.");
	await page.keyboard.press("ControlOrMeta+s");
	await page.locator(".wiki-conflict").waitFor();
	assert.match(await editor.innerText(), /unsaved/);
	await select(4);
	await page.getByRole("button", { name: "放弃修改", exact: true }).click();
	await editable(4);
	await select(3);
	await page.locator(".wiki-document-heading h1", { hasText: "External version" }).waitFor();
	assert.match(await editor.innerText(), /Changed on disk/);
	const old = delayContent(1);
	await select(1);
	await old.started();
	await page.locator(".wiki-sidebar").getByRole("button", { name: "更换知识库文件夹" }).click();
	const picker = page.getByRole("dialog", { name: "更换知识库文件夹" });
	await picker.locator("input").fill(other);
	await picker.getByRole("button", { name: "更换知识库文件夹" }).click();
	await page.locator(".wiki-document-heading h1", { hasText: "Other workspace" }).waitFor();
	old.release();
	await sessionReady();
	await wait(300);
	assert.equal(await page.locator(".wiki-document-heading h1").innerText(), "Other workspace");
	assert.deepEqual(errors, []);
	console.log("PASS 500-file Wiki navigation, delayed indexing, per-document Pi drafts, retry, conflicts and late responses");
} catch (error) {
	console.error("requests", created.slice(-6), "UI", (await page?.locator("body").innerText())?.slice(-450), "errors", errors.slice(-2));
	throw error;
} finally {
	intercept?.release.resolve();
	holdIndex.resolve();
	await browser?.close();
	await server.stop();
	rmSync(base, { recursive: true, force: true, maxRetries: 10 });
}
