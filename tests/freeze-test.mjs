// Reconnect one real page to the same loopback port after a sustained outage.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { offlineCase } from "./lib/pi-suite.mjs";
import { observeWorkbench } from "./lib/pi-workbench.mjs";

await offlineCase("freeze", async c => {
	c.reply = () => "Back online";
	await c.start();
	const browser = await chromium.launch({ executablePath: CHROME_PATH || undefined });
	try {
		const page = await browser.newPage(), errors = [];
		const seen = observeWorkbench();
		let active = 0, peak = 0, created = 0;
		page.on("pageerror", e => errors.push(e.message));
		page.on("response", response => {
			if (response.status() >= 400) errors.push(response.status() + " " + new URL(response.url()).pathname);
		});
		page.on("console", m => {
			if (m.type() === "error" && !/ERR_CONNECTION_(REFUSED|RESET|CLOSED)|Connection reset|WebSocket is closed/i.test(m.text())) errors.push(m.text());
		});
		page.on("websocket", socket => {
			if (new URL(socket.url()).pathname !== "/ws") return;
			created++;
			peak = Math.max(peak, ++active);
			socket.on("close", () => active--);
			socket.on("framereceived", ({ payload }) => seen.receive(payload));
		});
		// Do not tear down the first server while the newly mounted composer
		// is still loading host permissions from that instance.
		const permissions = page.waitForResponse(response => new URL(response.url()).pathname === "/api/remote-node");
		await page.goto(c.url);
		await seen.ready(c.model);
		assert.equal((await permissions).status(), 200);
		const prior = seen.id, before = seen.events.length;
		const responsive = async () => {
			const start = performance.now();
			assert.equal(await page.evaluate(() => 40 + 2), 42);
			assert(performance.now() - start < 3000, "main thread blocked");
		};
		await c.restart(async () => {
			await responsive();
			await delay(10000);
			await responsive();
			assert(peak === 1 && created > 1 && created <= 6, JSON.stringify({ created, peak }));
		});
		await seen.wait(() => seen.events.slice(before).some(e => e.type === "ready") && seen.state.runtime?.ready && seen.id === prior, "reconnected session");
		const input = page.locator(".inputbar textarea");
		await input.fill("Are you back?");
		await input.press("Enter");
		await page.locator(".msg-assistant .msg-text", { hasText: "Back online" }).waitFor();
		await seen.wait(() => !seen.state.isStreaming && seen.activity.events.some(e => e.name === "agent_settled"), "settled after restart");
		assert.equal(peak, 1);
		assert.equal(c.requests.length, 1);
		assert.deepEqual(errors, []);
		c.evidence.push("bounded reconnects, responsive page, real session restored and one answered request");
	} finally { await browser.close(); }
});
