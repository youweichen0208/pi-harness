import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { waitForFirstSnapshot } from "./lib/pi-snapshot-browser.mjs";
import { playgroundFixture } from "./lib/playground-fixture.mjs";

const fixture = await playgroundFixture();
let browser;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	page.setDefaultTimeout(6000);
	let base, socket, streaming = true;
	const user = { id: "user", role: "user", content: [{ type: "text", text: "Check the implementation" }] };
	const live = { id: "live", role: "assistant", content: [{ type: "thinking", segmentId: "stream-100:0", thinking: "Internal text", displaySummary: "" }] };
	const read = { id: "file", type: "toolCall", name: "read", argumentsText: '{"path":"example.ts"}' };
	let messages = [user, { id: "tools", role: "assistant", content: [read] },
		{ id: "result", role: "toolResult", toolName: "read", toolCallId: read.id, content: [{ type: "text", text: "example" }] }];
	let showLive = false;
	const send = () => socket.send(JSON.stringify({ type: "snapshot", state: { ...base, ...(base?.runtime ? { runtime: { ...base.runtime, needsModel: false } } : {}), isStreaming: streaming, messages, streamingMessage: streaming && showLive ? live : null } }));
	const ready = Promise.withResolvers();
	await page.routeWebSocket(/\/ws(?:\?|$)/, route => {
		socket = route;
		const upstream = route.connectToServer();
		route.onMessage(w => upstream.send(w));
		upstream.onMessage(w => {
			const m = JSON.parse(String(w));
			if (m.type === "snapshot" || m.type === "snapshot_delta") {
				base = { ...base, ...m.state };
				send();
				if (m.type === "snapshot") ready.resolve();
			} else route.send(w);
		});
	});
	await page.goto(`${fixture.base}/?token=${fixture.token}`);
	await waitForFirstSnapshot(ready, "thinking stream");
	const assertAligned = async selector => {
		const marker = page.locator(selector).first();
		await marker.waitFor();
		// Measure both boxes on the same frame. A breakpoint can reposition
		// the chat between two separate Playwright boundingBox calls.
		const [row, label] = await marker.evaluate(async el => {
			await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
			return [document.querySelector(".execution-tool[data-tool-name=read] .execution-verb"), el].map(node => node.getBoundingClientRect().x);
		});
		assert(Math.abs(label - row) <= 1, `${selector} starts at ${label}, read row starts at ${row}`);
	};
	await assertAligned(".waiting-label");
	await page.setViewportSize({ width: 390, height: 844 });
	await assertAligned(".waiting-label");
	showLive = true;
	send();
	await assertAligned(".execution-thinking[data-live] .execution-verb");
	await page.setViewportSize({ width: 1280, height: 900 });
	await assertAligned(".execution-thinking[data-live] .execution-verb");
	const thinking = page.locator(".execution-thinking[data-live]");
	await thinking.waitFor();
	const title = thinking.locator(".execution-verb");
	await title.evaluate(el => { window.firstThinkingTitle = el; });
	assert(await thinking.locator("button").isDisabled());
	assert.equal(await title.evaluate(el => getComputedStyle(el).animationName), "work-breathe");
	live.content[0].displaySummary = "Checking the implem";
	send();
	await thinking.locator(".execution-snippet").filter({ hasText: "Checking the implem" }).waitFor();
	const snippet = await thinking.locator(".execution-snippet").boundingBox();
	const titleBox = await title.boundingBox();
	assert(snippet.x > titleBox.x && Math.abs(snippet.y - titleBox.y) < 2, "summary stays inline with the animated title");
	assert(await title.evaluate(el => el === window.firstThinkingTitle), "the first summary updates the existing animated title");
	await thinking.locator("button").click();
	await assertAligned(".execution-reasoning");
	const expanded = await thinking.locator("button").getAttribute("aria-expanded");
	await thinking.evaluate(el => { window.thinkingNode = el; });
	for (let i = 0; i < 12; i++) {
		live.content[0].displaySummary += " Checking more evidence.";
		send();
		await page.waitForTimeout(100);
		assert(await thinking.evaluate(el => el === window.thinkingNode), "snapshot must not remount the live thought");
		assert.equal(await thinking.locator("button").getAttribute("aria-expanded"), expanded);
		assert.equal(await title.evaluate(el => getComputedStyle(el).animationName), "none");
	}
	assert.equal(await thinking.locator(".execution-reasoning").innerText(), live.content[0].displaySummary);
	// A preceding assistant message appears in history while the same live block
	// is projected into it. This is the cross-message ownership transition.
	messages = [user, { id: "previous", role: "assistant", content: [{ type: "thinking", thinking: "Earlier reasoning." }] }];
	send();
	await page.waitForTimeout(150);
	assert.equal(await thinking.locator("button").getAttribute("aria-expanded"), expanded, "projection must preserve the user's expansion choice");
	assert(await thinking.evaluate(el => el === window.thinkingNode), "projection must preserve the live thought DOM");

	await page.emulateMedia({ reducedMotion: "reduce" });
	live.content[0].displaySummary += " Reduced motion remains static."; send();
	assert.equal(await thinking.locator(".execution-verb").evaluate(el => getComputedStyle(el).animationName), "none");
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
	assert.equal(await page.locator(".execution-thinking[data-live]").count(), 0, "stop removes running state");
	const settled = page.locator(".execution-thinking[data-msg-id=live]:not([data-live])");
	assert(await settled.evaluate(el => el === window.thinkingNode), "settling an expanded group keeps its reasoning node");
	assert.equal(await settled.locator("button").getAttribute("aria-expanded"), "true");
	await settled.locator(".execution-time").filter({ hasText: /8s|9s/ }).waitFor();
	await settled.locator("button").click();
	assert.equal(await settled.locator("button").getAttribute("aria-expanded"), "false");
	assert.equal(await settled.locator(".execution-reasoning, .execution-snippet").count(), 0);
	await settled.locator("button").press("Enter");
	assert.equal(await settled.locator(".execution-reasoning").textContent(), live.content[0].displaySummary);
	for (const reason of ["aborted", "error"]) {
		live.stopReason = reason;
		send();
		const expected = reason === "aborted" ? /Thinking stopped|已停止思考/ : /Thinking failed|思考失败/;
		await settled.locator(".execution-status").filter({ hasText: expected }).waitFor();
		assert.equal(await settled.locator(".execution-reasoning").textContent(), live.content[0].displaySummary);
	}
	console.log("PASS live thinking snapshots, cross-message identity, reconnect, scrolling, stop and reduced motion");
} finally {
	await browser?.close();
	await fixture.stop();
}
