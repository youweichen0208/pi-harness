/** A running command must not displace the paragraph above it. */
import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { openTool } from "./lib/chat-actions.mjs";

const filler = "The quick brown fox jumps over the lazy dog. ".repeat(6);
const messages = Array.from({ length: 12 }, (_, i) => [
	{ id: "u" + i, role: "user", content: [{ type: "text", text: "Q" + i + filler }] },
	{ id: "a" + i, role: "assistant", content: [{ type: "text", text: "A" + i + filler }] },
]).flat();
const prose = { type: "text", text: "Anchor paragraph before the commands." };
const draft = { type: "toolCall", id: "t1", name: "bash" };
const call = { ...draft, argumentsText: JSON.stringify({ command: "uv python list 2>&1 | head -8" }) };
const live = { id: "live", role: "assistant", content: [prose] };
await withSnapshotBrowser([["web", 1280, "zh"], ["web", 375, "en", "graphite"]], async ({ page, emit, snapshot, base, width }) => {
	const conversationId = base.conversationId;
	let seq = 0;
	const delta = (type, toolCall) => emit({
		type: "message_delta", conversationId, seq: ++seq, messageId: live.id, usage: null,
		assistantMessageEvent: { type, contentIndex: 1, toolCall: { ...toolCall, generating: type !== "toolcall_end" } },
	});
	const output = line => emit({ type: "tool_delta", conversationId, seq: ++seq, toolCallId: draft.id, toolName: draft.name, delta: line + "\n" });
	const status = running => emit({ type: "tool_status", conversationId, toolCallId: draft.id, toolName: draft.name, isError: false, running, ...(!running && { durationMs: 3000 }) });
	const row = page.locator('.execution-tool[data-tool-call-id="t1"]');
	const state = value => row.and(page.locator('[data-tool-state="' + value + '"]')).waitFor();
	const verb = row.locator(".execution-verb");
	const motion = () => verb.evaluate(el => getComputedStyle(el).animationName);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	snapshot({ messages, isStreaming: true, streamingMessage: live });
	const anchor = page.locator(".msg-text").filter({ hasText: prose.text });
	await anchor.waitFor();
	delta("toolcall_start", draft);
	await state("generating");
	assert.match(await row.innerText(), /生成参数|Generating arguments/);
	assert.equal(await motion(), "work-breathe");
	assert.equal(await verb.evaluate(el => el.getAnimations()[0].effect.getTiming().duration), 1800);
	await page.emulateMedia({ reducedMotion: "reduce" });
	assert.equal(await motion(), "none");
	const initial = await verb.evaluate(el => getComputedStyle(el).color);
	for (const color of ["mint", "lavender"]) {
		await page.evaluate(color => document.documentElement.dataset.bubbleColor = color, color);
		assert.equal(await verb.evaluate(el => getComputedStyle(el).color), initial);
	}
	delta("toolcall_delta", { ...draft, argumentsText: '{"command":"uv python"}' });
	await row.locator('.execution-command[title="uv python"]').waitFor();
	delta("toolcall_end", call);
	await state("queued");
	assert.equal(await row.count(), 1);
	status(true);
	await state("running");
	await openTool(page, draft.id);
	await page.emulateMedia({ reducedMotion: "no-preference", contrast: "no-preference" });
	assert.equal(await motion(), "work-breathe");
	await page.emulateMedia({ contrast: "more" });
	assert.equal(await motion(), "none");
	await page.emulateMedia({ contrast: "no-preference" });
	assert.equal(await page.locator(".execution-summary,.waiting-indicator").count(), 0);
	assert.doesNotMatch(await row.innerText(), /未收到新输出|No new output yet/);
	const stream = row.locator(".execution-stream pre");
	await stream.waitFor();
	const primary = await row.elementHandle();
	await page.waitForTimeout(400);
	await anchor.evaluate(el => {
		window.samples = { tops: [], heights: [] };
		function frame() {
			window.samples.tops.push(el.getBoundingClientRect().top);
			window.samples.heights.push(document.querySelector(".execution-details")?.getBoundingClientRect().height ?? 0);
			window.tick = requestAnimationFrame(frame);
		}
		frame();
	});
	const lines = Array.from({ length: 24 }, (_, i) => "output line " + i);
	for (const line of lines.slice(0, 20)) {
		output(line);
		await page.waitForTimeout(120);
	}
	await stream.filter({ hasText: lines[19] }).waitFor();
	assert(await stream.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollTop + el.clientHeight >= el.scrollHeight - 2));
	await stream.evaluate(el => { el.scrollTop = 0; });
	await stream.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	for (const line of lines.slice(20)) output(line);
	await stream.filter({ hasText: lines[23] }).waitFor();
	assert.equal(await stream.evaluate(el => el.scrollTop), 0, "reading old output stops auto-scroll");
	assert.equal(await stream.textContent(), lines.join("\n") + "\n");
	const { tops, heights } = await page.evaluate(() => {
		cancelAnimationFrame(window.tick);
		return window.samples;
	});
	const span = Math.max(...tops) - Math.min(...tops);
	assert(tops.length > 10);
	assert(span <= 2, "anchor moved " + span + "px at " + width);
	assert.equal(new Set(heights).size, 1, "command panel height changed " + [...new Set(heights)]);
	status(false);
	await state("finished");
	snapshot({ messages: [...messages, { ...live, content: [prose, call] }, {
		id: "result", role: "toolResult", toolCallId: draft.id, durationMs: 3000, content: [{ type: "text", text: lines.join("\n") }],
	}] });
	await state("success");
	assert(await primary.evaluate(el => el.isConnected), "settling kept the same row");
	assert.equal(await motion(), "none");
	assert.equal(await row.locator(".execution-disclosure").getAttribute("aria-expanded"), "true");
	await row.locator(".bash-output-gap-button").click();
	assert.deepEqual(await row.locator(".bash-line-text").allTextContents(), lines);
	assert.equal(await row.locator(".bash-output-more").count(), 1);
	await row.locator(".bash-output-more").click();
	assert.equal(await row.locator(".bash-line-text").count(), 8);
	console.log("PASS", width, "px, anchor displacement", span, "px, height", heights[0], "px over", tops.length, "frames");
});
