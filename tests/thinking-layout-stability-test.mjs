import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { waitForFirstSnapshot } from "./lib/pi-snapshot-browser.mjs";
import { playgroundFixture } from "./lib/playground-fixture.mjs";

const fixture = await playgroundFixture();
let browser;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
	page.setDefaultTimeout(6000);
	let base, socket, seq = 0;
	const messages = [{ id: "user", role: "user", content: [{ type: "text", text: "Check the repository" }] }];
	for (let i = 0; i < 10; i++) {
		messages.push({ id: `body-${i}`, role: "assistant", content: [{ type: "text", text: "现状摸清了：Vault 就是 docs/，图片有目录约定，部署靠 push 触发。我再确认导航生成的实现细节。" }] });
		messages.push({ id: `call-${i}`, role: "assistant", content: [{ type: "toolCall", id: `rd-${i}`, name: "read", argumentsText: JSON.stringify({ path: `docs/navigation-${i}.md` }) }] });
		messages.push({ id: `result-${i}`, role: "toolResult", toolCallId: `rd-${i}`, toolName: "read", content: [{ type: "text", text: "Navigation rule line 1\nNavigation rule line 2" }], durationMs: 100 });
	}
	const live = { id: "live", role: "assistant", content: [{ type: "thinking", thinking: "Internal text", displaySummary: "Wait — should I also check the navigation rules?" }] };
	const send = () => socket.send(JSON.stringify({ type: "snapshot", state: { ...base, runtime: { ...base.runtime, ready: true, needsModel: false }, isStreaming: true, messages, streamingMessage: live } }));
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
	const thought = page.locator(".execution-thinking[data-live]");
	await thought.waitFor();
	if (await thought.locator("button").getAttribute("aria-expanded") === "true") await thought.locator("button").click();
	assert.equal(await page.locator(".execution-tool[data-tool-name=read] .execution-verb").count(), 10, "all completed read cards stay visible");
	for (const scenario of ["desktop", "mobile-dark", "parked", "expanded"]) {
		await page.setViewportSize({ width: scenario === "mobile-dark" ? 390 : 1280, height: 800 });
		await page.emulateMedia({ colorScheme: scenario === "mobile-dark" ? "dark" : "light", reducedMotion: scenario === "mobile-dark" ? "reduce" : "no-preference" });
		if (scenario === "expanded") {
			await thought.locator("button").click();
			await thought.locator('.execution-reasoning').waitFor();
		}
		await page.locator(".messages").evaluate(el => { el.scrollTop = el.scrollHeight; });
		await page.waitForTimeout(250);
		if (scenario === "parked") {
			const rect = await page.locator('.messages').boundingBox();
			await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
			await page.mouse.wheel(0, -150);
			await page.waitForTimeout(200);
			assert(await page.locator('.messages').evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight > 24), "reader has left bottom follow");
		}
		await page.evaluate(() => {
			const node = document.querySelector('[data-msg-id="body-9"]');
			window.layoutProbe = { node, samples: [], stop: false, replacements: 0, bodyLost: 0, hadBody: !!document.querySelector('.execution-reasoning') };
			const tick = () => {
				const p = window.layoutProbe;
				const current = document.querySelector('[data-msg-id="body-9"]');
				if (node !== current) p.replacements++;
				if (p.hadBody && !document.querySelector('.execution-reasoning')) p.bodyLost++;
				p.samples.push({ y: current.getBoundingClientRect().top, height: document.querySelector('.execution-thinking[data-live]').getBoundingClientRect().height });
				if (!p.stop) requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		});
		// English token prefixes and technical lines occur during ordinary reasoning.
		// Alternate Pi deltas with authoritative snapshots, as a real run does.
		for (const chunk of Array.from({ length: 6 }, () => ["\nWait", " — should I check the next file?", "\nnpm", " run test", "\nNow", " I can verify the result."]).flat()) {
			live.content[0].displaySummary += chunk;
			socket.send(JSON.stringify({ type: "message_delta", conversationId: base.conversationId, seq: ++seq, messageId: "live", usage: null, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: chunk, summaryDelta: true } }));
			await page.waitForTimeout(70);
			send();
			await page.waitForTimeout(30);
		}
		const result = await page.evaluate(() => { const p = window.layoutProbe; p.stop = true; return { samples: p.samples, replacements: p.replacements, bodyLost: p.bodyLost }; });
		const heights = result.samples.map(s => s.height), positions = result.samples.map(s => s.y);
		const metrics = { scenario, frames: heights.length, heightRange: Math.max(...heights) - Math.min(...heights), bodyMovement: Math.max(...positions) - Math.min(...positions), replacements: result.replacements, bodyLost: result.bodyLost };
		console.log(metrics);
		assert.equal(metrics.replacements, 0, "completed content stays mounted");
		assert.equal(metrics.bodyLost, 0, "expanded reasoning must not disappear on a technical line");
		if (scenario !== "expanded") {
			assert(metrics.heightRange <= 1, "collapsed thought must keep its height while token prefixes change");
			assert(metrics.bodyMovement <= 1, "completed body must not bounce during collapsed thinking");
		} else {
			assert(heights.every((height, i) => i === 0 || height >= heights[i - 1] - 1), "expanded reasoning may grow but must not collapse during a stream");
		}
	}
} finally {
	await browser?.close();
	await fixture.stop();
}
