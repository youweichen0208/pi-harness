import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { playgroundFixture } from "./lib/playground-fixture.mjs";

const fixture = await playgroundFixture();
let browser;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
	let base, socket, seq = 0;
	const messages = [{ id: "user", role: "user", content: [{ type: "text", text: "Check the repository" }] }];
	for (let i = 0; i < 2; i++) {
		messages.push({ id: `body-${i}`, role: "assistant", content: [{ type: "text", text: "现状摸清了：Vault 就是 docs/，图片有目录约定，部署靠 push 触发。我再确认导航生成的实现细节。" }] });
		messages.push({ id: `call-${i}`, role: "assistant", content: [{ type: "toolCall", id: `cm-${i}`, name: "codemode", argumentsText: '{}' }] });
		messages.push({ id: `result-${i}`, role: "toolResult", toolCallId: `cm-${i}`, toolName: "codemode", content: [{ type: "text", text: "Done" }], durationMs: 100, codemode: { totalCalls: 5, calls: Array.from({ length: 5 }, (_, n) => ({ id: `read-${i}-${n}`, name: "read", args: '{"path":"docs/navigation.md"}', status: "ok", durationMs: 6 })) } });
	}
	const live = { id: "live", role: "assistant", content: [{ type: "thinking", thinking: "Internal text", displaySummary: "Wait — should I also check the navigation rules?" }] };
	const send = () => socket.send(JSON.stringify({ type: "snapshot", state: { ...base, piConfigured: true, isStreaming: true, messages, streamingMessage: live, taskProgress: null } }));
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
	const thought = page.locator(".thinking.live");
	await thought.waitFor();
	if (await thought.locator("button").getAttribute("aria-expanded") === "true") await thought.locator("button").click();
	for (const card of await page.locator(".codemode-card").all()) {
		const header = card.locator(".codemode-head");
		if (await header.count() && await header.getAttribute("aria-expanded") === "false") await header.click();
	}
	assert.equal(await page.locator('.codemode-call').count(), 10, "both completed cards stay expanded");
	for (const scenario of ["desktop", "mobile-dark", "parked", "expanded"]) {
		await page.setViewportSize({ width: scenario === "mobile-dark" ? 390 : 1280, height: 800 });
		await page.emulateMedia({ colorScheme: scenario === "mobile-dark" ? "dark" : "light", reducedMotion: scenario === "mobile-dark" ? "reduce" : "no-preference" });
		if (scenario === "expanded") {
			await thought.locator("button").click();
			await thought.locator('.thinking-body').waitFor();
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
			const node = document.querySelector('[data-msg-id="body-1"]');
			window.layoutProbe = { node, samples: [], stop: false, replacements: 0, bodyLost: 0, hadBody: !!document.querySelector('.thinking-body') };
			const tick = () => {
				const p = window.layoutProbe;
				const current = document.querySelector('[data-msg-id="body-1"]');
				if (node !== current) p.replacements++;
				if (p.hadBody && !document.querySelector('.thinking-body')) p.bodyLost++;
				p.samples.push({ y: current.getBoundingClientRect().top, height: document.querySelector('.thinking.live').getBoundingClientRect().height });
				if (!p.stop) requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		});
		// English token prefixes and technical lines occur during ordinary reasoning.
		// Alternate SDK deltas with authoritative snapshots, as a real run does.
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
