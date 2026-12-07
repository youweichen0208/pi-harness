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
	const live = { id: "live", role: "assistant", content: [{ type: "thinking", segmentId: "stream-100:0", thinking: "Internal text", displaySummary: "" }] };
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
	const title = thinking.locator(".thinking-label");
	await title.evaluate(el => { window.firstThinkingTitle = el; });
	assert(await thinking.locator("button").isDisabled());
	live.content[0].displaySummary = "Checking the implementation.";
	send();
	await title.filter({ hasText: "Checking the implementation." }).waitFor();
	assert(await title.evaluate(el => el === window.firstThinkingTitle), "the first summary updates the existing animated title");
	await thinking.locator("button").click();
	const expanded = await thinking.locator("button").getAttribute("aria-expanded");
	await thinking.evaluate(el => { window.thinkingNode = el; });
	for (let i = 0; i < 12; i++) {
		live.content[0].displaySummary += " Checking more evidence.";
		send();
		await page.waitForTimeout(100);
		assert(await thinking.evaluate(el => el === window.thinkingNode), "snapshot must not remount the live thought");
		assert.equal(await thinking.locator("button").getAttribute("aria-expanded"), expanded);
		assert.equal(await thinking.locator(".thinking-label").evaluate(el => getComputedStyle(el).animationName), "chat-thinking-flow");
	}
	assert.equal(await thinking.locator(".thinking-label").innerText(), "Checking more evidence.");
	// A preceding assistant message appears in history while the same live block
	// is projected into it. This is the cross-message ownership transition.
	messages = [user, { id: "previous", role: "assistant", content: [{ type: "thinking", thinking: "Earlier reasoning." }] }];
	send();
	await page.waitForTimeout(150);
	assert.equal(await thinking.locator("button").getAttribute("aria-expanded"), expanded, "projection must preserve the user's expansion choice");
	assert(await thinking.evaluate(el => el === window.thinkingNode), "projection must preserve the live thought DOM");

	await page.emulateMedia({ reducedMotion: "reduce" });
	live.content[0].displaySummary += " Reduced motion remains static."; send();
	assert.equal(await thinking.locator(".thinking-label").evaluate(el => getComputedStyle(el).animationName), "none");
	const oldSocket = socket;
	oldSocket.close({ code: 1012, reason: "fixture reconnect" });
	await page.waitForTimeout(1800);
	assert.notEqual(socket, oldSocket, "browser reconnects");
	assert(await thinking.evaluate(el => el === window.thinkingNode), "reconnect preserves live thought identity");
	assert.equal(await thinking.locator("button").getAttribute("aria-expanded"), expanded);
	const scroll = page.locator(".messages");
	await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
	live.content[0].displaySummary += "\nMore reasoning.".repeat(50); send();
	await page.waitForTimeout(250);
	assert(await thinking.evaluate(el => el === window.thinkingNode), "scroll-follow updates preserve thought identity");
	live.content[0].durationMs = 8500;
	streaming = false; messages.push(live); send();
	await page.waitForTimeout(150);
	assert.equal(await page.locator(".thinking.live").count(), 0, "stop removes running state");
	const settled = page.locator(".thinking-stream:not(.live)").filter({ has: page.locator(".thinking-toggle") });
	assert.equal(await settled.locator("button").getAttribute("aria-expanded"), expanded);
	assert.match(await settled.locator(".thinking-label").innerText(), /9s/);
	for (const reason of ["aborted", "error"]) {
		live.stopReason = reason;
		send();
		const expected = reason === "aborted" ? /Thinking stopped|已停止思考/ : /Thinking failed|思考失败/;
		await settled.locator(".thinking-label").filter({ hasText: expected }).waitFor();
		assert.equal(await settled.locator(".thinking-body").textContent(), live.content[0].displaySummary);
	}
	console.log("PASS live thinking snapshots, cross-message identity, reconnect, scrolling, stop and reduced motion");
} finally {
	await browser?.close();
	await fixture.stop();
}
