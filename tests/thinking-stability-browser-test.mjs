import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { playgroundFixture } from "./lib/playground-fixture.mjs";

const fixture = await playgroundFixture();
let browser;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	let base, socket, streaming = true;
	const user = { id: "user", role: "user", content: [{ type: "text", text: "Check the implementation" }] };
	const live = { id: "live", role: "assistant", content: [{ type: "thinking", thinking: "I am checking the implementation carefully." }] };
	let messages = [user];
	const send = () => socket.send(JSON.stringify({ type: "snapshot", state: { ...base, piConfigured: true, isStreaming: streaming, messages, streamingMessage: streaming ? live : null, taskProgress: null } }));
	await page.routeWebSocket(/\/ws(?:\?|$)/, route => {
		socket = route;
		const upstream = route.connectToServer();
		route.onMessage(w => upstream.send(w));
		upstream.onMessage(w => {
			const m = JSON.parse(String(w));
			if (m.type === "snapshot" || m.type === "snapshot_delta") { base = { ...base, ...m.state }; send(); }
			else route.send(w);
		});
	});
	await page.goto(`${fixture.base}/?token=${fixture.token}`);
	const thinking = page.locator(".thinking.live");
	await thinking.waitFor();
	await thinking.locator("button").click();
	const expanded = await thinking.locator("button").getAttribute("aria-expanded");
	await thinking.evaluate(el => { window.thinkingNode = el; });
	for (let i = 0; i < 12; i++) {
		live.content[0].thinking += " Checking more evidence.";
		send();
		await page.waitForTimeout(100);
		assert(await thinking.evaluate(el => el === window.thinkingNode), "snapshot must not remount the live thought");
		assert.equal(await thinking.locator("button").getAttribute("aria-expanded"), expanded);
		assert.equal(await thinking.locator(".thinking-label").evaluate(el => getComputedStyle(el).animationName), "none");
	}
	const elapsed = await thinking.locator(".thinking-label").innerText();
	assert.match(elapsed, /[1-9]/, "elapsed time advances during snapshots");
	// A preceding assistant message appears in history while the same live block
	// is projected into it. This is the cross-message ownership transition.
	messages = [user, { id: "previous", role: "assistant", content: [{ type: "thinking", thinking: "Earlier reasoning." }] }];
	send();
	await page.waitForTimeout(150);
	assert.equal(await thinking.locator("button").getAttribute("aria-expanded"), expanded, "projection must preserve the user's expansion choice");
	assert(await thinking.evaluate(el => el === window.thinkingNode), "projection must preserve the live thought DOM");
	assert(Number((await thinking.locator(".thinking-label").innerText()).match(/\d+/)?.[0]) >= Number(elapsed.match(/\d+/)?.[0]), "projection must not reset elapsed time");
	await page.emulateMedia({ reducedMotion: "reduce" });
	live.content[0].thinking += " Reduced motion remains static."; send();
	assert.equal(await thinking.locator(".thinking-label").evaluate(el => getComputedStyle(el).animationName), "none");
	const oldSocket = socket;
	oldSocket.close({ code: 1012, reason: "fixture reconnect" });
	await page.waitForTimeout(1800);
	assert.notEqual(socket, oldSocket, "browser reconnects");
	assert(await thinking.evaluate(el => el === window.thinkingNode), "reconnect preserves live thought identity");
	assert.equal(await thinking.locator("button").getAttribute("aria-expanded"), expanded);
	const scroll = page.locator(".messages");
	await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
	live.content[0].thinking += "\nMore reasoning.".repeat(50); send();
	await page.waitForTimeout(250);
	assert(await thinking.evaluate(el => el === window.thinkingNode), "scroll-follow updates preserve thought identity");
	streaming = false; messages.push(live); send();
	await page.waitForTimeout(150);
	assert.equal(await page.locator(".thinking.live").count(), 0, "stop removes running state");
	console.log("PASS live thinking snapshots, cross-message identity, reconnect, scrolling, stop and reduced motion");
} finally {
	await browser?.close();
	await fixture.stop();
}
