import { profileEnv } from "./lib/pi-profile.mjs";
// Issue #140: background extension requests must not overlap or overflow.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-background-banner-"));
const cwd = join(root, "work");
for (const path of [cwd]) mkdirSync(path);
let harness, browser;
try {
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...profileEnv(join(root, "data")) } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	const errors = [], outgoing = [];
	let onSent = () => {};
	page.on("pageerror", error => errors.push(error.message));
	let wire, upstream;
	await page.routeWebSocket("**/ws", route => {
		wire = route; upstream = route.connectToServer();
		route.onMessage(raw => {
			const message = JSON.parse(String(raw)); outgoing.push(message); onSent(message);
			upstream.send(raw);
		});
		upstream.onMessage(raw => route.send(raw));
	});
	await page.goto(`http://127.0.0.1:${harness.port}`);
	const input = page.locator(".inputbar textarea");
	await input.waitFor();
	await page.waitForFunction(() => !document.querySelector(".inputbar textarea")?.disabled);
	const title = '你说的 windows host 是指什么？上一条 MR 保留分支与入库审核 '.repeat(20);
	for (const id of ["background-one", "background-two"]) wire.send(JSON.stringify({ type: "dialog", id, conversationId: id, source: "investigate", title, kind: "confirm" }));
	const banners = page.locator(".protocol-banner");
	await banners.nth(1).waitFor();
	const first = await banners.nth(0).boundingBox(), second = await banners.nth(1).boundingBox();
	assert(first && second && second.y >= first.y + first.height, "background requests must not overlap");
	assert(first.x >= 0 && first.x + first.width <= 1280, "long titles must stay inside viewport");
	mkdirSync("tests/scratch", { recursive: true });
	await page.screenshot({ path: "tests/scratch/issue-140-desktop.png" });
	await page.setViewportSize({ width: 390, height: 844 });
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	await page.screenshot({ path: "tests/scratch/issue-140-mobile.png" });
	const switched = new Promise(resolve => {
		const listener = message => {
			if (message.type === "switch_conversation" && message.id === "background-one") resolve();
		};
		onSent = listener;
	});
	await banners.first().locator(".background-request-banner").click();
	await Promise.race([switched, new Promise((_, reject) => setTimeout(() => reject(Error("No conversation switch")), 3000))]);
	assert(outgoing.some(message => message.type === "switch_conversation" && message.id === "background-one"));
	const mismatch = JSON.stringify({ type: "ready", protocolVersion: -1, serverVersion: "fixture" });
	wire.send(mismatch);
	// A second ready frame cannot renegotiate a live v94 socket. Exercise the
	// warning on a separate connection whose *first* frame is incompatible.
	await input.focus();
	await page.mouse.move(0, 0);
	await banners.last().waitFor({ state: "detached", timeout: 8000 });
	assert.equal(await page.locator('.protocol-banner[role="alert"]').count(), 0);
	const stale = await browser.newPage();
	stale.on("pageerror", error => errors.push(error.message));
	let blocked;
	await stale.routeWebSocket("**/ws", route => {
		blocked = route;
		route.onMessage(raw => { if (JSON.parse(String(raw)).type === "hello") route.send(mismatch); });
	});
	await stale.goto('http://127.0.0.1:' + harness.port);
	const warning = stale.locator('.protocol-banner[role="alert"]');
	await warning.waitFor();
	await warning.getByRole('button').click();
	await warning.waitFor({state: 'detached'});
	blocked.send(mismatch);
	assert.equal(await warning.count(), 0);
	assert.deepEqual(errors, []);
	console.log("PASS long background requests wrap, stack, scroll and retain conversation navigation");
} finally {
	await browser?.close(); await harness?.stop(); rmSync(root, { recursive: true, force: true });
}
