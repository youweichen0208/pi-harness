import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

// Keep the same turn alive across tool_result → idle gap → next thought.
// A burst followed immediately by message_end must not flash the whole reply.
await withSnapshotBrowser([["web", 1280, "zh"], ["web", 390, "en"]], async ({ page, snapshot, width }) => {
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.bringToFront();
	const start = Date.now() - 30_000;
	const user = { id: "u", role: "user", content: [{ type: "text", text: "Review this project" }] };
	const messages = [user];
	const assistant = (id, content) => ({ id, role: "assistant", timestamp: start + messages.length * 1000, content });
	const thought = i => assistant("thought-" + i, [{ type: "thinking", thinking: "Reviewing project files " + i }]);
	const live = (streamingMessage = null) => snapshot({ messages, streamingMessage, isStreaming: true });
	const work = page.locator(".execution");
	const rows = work.locator(".execution-tool, .execution-thinking");
	const summary = work.locator(".execution-head .execution-summary");
	live(thought(0));
	await work.locator(".execution-thinking[data-live]").waitFor();
	await page.evaluate(() => {
		const el = document.querySelector(".execution");
		window.samples = [];
		requestAnimationFrame(function tick() {
			if (!el.isConnected) return;
			window.samples.push(Math.round(el.getBoundingClientRect().height));
			requestAnimationFrame(tick);
		});
	});
	for (const [i, path] of ["./", "package.json", "src/", "web/src/"].entries()) {
		const block = thought(i);
		Object.assign(block.content[0], { durationMs: 1200, ended: true });
		block.completedAt = block.timestamp + 1500;
		block.content.push({ type: "toolCall", id: "read-" + i, name: "read", argumentsText: JSON.stringify({ path }) });
		messages.push(block);
		live();
		const row = work.locator('[data-tool-call-id="read-' + i + '"]');
		await row.waitFor();
		messages.push({ id: "result-" + i, role: "toolResult", toolCallId: "read-" + i, toolName: "read",
			timestamp: block.completedAt + 60, durationMs: 60, content: [{ type: "text", text: "sample" }] });
		live();
		await page.waitForTimeout(i === 2 ? 1150 : 140);
		assert.equal(await summary.count(), 0, "the gap between tools is still part of this work");
		const actions = 2 * (i + 1);
		assert.equal(await rows.count(), actions > 6 ? 5 : actions);
		if (actions > 6) assert.match(await work.locator(".execution-rows .execution-summary").innerText(), /3/);
		assert.ok((await row.locator(".chat-file-name").innerText()).trim(), "directory paths need a visible name");
		if (i >= 2) assert.equal(await row.locator(".chat-file-name").innerText(), "src");
		if (i < 3) {
			live(thought(i + 1));
			await work.locator(".execution-thinking[data-live]").waitFor();
		}
	}
	const heights = await page.evaluate(() => window.samples.slice());
	assert.ok(heights.every((h, i) => !i || h >= heights[i - 1] - 1), "work must not repeatedly shrink and reopen");
	const earlier = work.locator(".execution-rows .execution-summary");
	await earlier.click();
	assert.equal(await rows.count(), 8, "earlier actions remain inspectable during execution");
	await earlier.click();
	assert.equal(await rows.count(), 5);
	// A busy runner can skip an entire 300 ms animation between two frames.
	// Observe the real automatic transition before its first paint, advance its
	// clock across separate frames, then let the component finish it normally.
	await work.evaluate(el => {
		window.foldHeights = [];
		const observer = new MutationObserver(async () => {
			if (!el.hasAttribute("data-folding")) return;
			observer.disconnect();
			const fold = el.getAnimations().find(a => a.effect.getKeyframes().some(frame => frame.height));
			if (!fold || document.hidden || fold.playState !== "running") return;
			fold.pause();
			for (const fraction of [0, .15, .3, .45, .6, .75]) {
				fold.currentTime = fold.effect.getTiming().duration * fraction;
				await new Promise(requestAnimationFrame);
				window.foldHeights.push(Math.round(el.getBoundingClientRect().height));
			}
			fold.play();
		});
		observer.observe(el, { attributeFilter: ["data-folding"] });
	});
	const text = "先检查项目，再确认每一项变更。A small burst of text. ".repeat(8) + "Done.";
	const reply = assistant("reply", [{ type: "text", text }]);
	const body = page.locator('.msg-assistant[data-msg-id="reply"] .msg-text');
	live(reply);
	await body.waitFor();
	const first = (await body.innerText()).length;
	assert.ok(first > 0 && first < text.length, "first paint should show a short prefix");
	messages.push(reply);
	snapshot({ messages });
	await page.waitForTimeout(80);
	const next = (await body.innerText()).length;
	assert.ok(next >= first && next < text.length, "a fast message_end should not dump the entire tail");
	assert.equal(await rows.count(), 5, "keep the same recent actions readable as the answer starts");
	await body.filter({ hasText: "Done." }).waitFor();
	assert.equal(await body.innerText(), text);
	await summary.filter({ hasText: "Worked for" }).waitFor();
	await rows.first().waitFor({ state: "detached" });
	const closing = await work.evaluate(el => [...window.foldHeights, Math.round(el.getBoundingClientRect().height)]);
	const intermediate = new Set(closing.filter(h => h < closing[0] - 2 && h > closing.at(-1) + 2));
	assert.ok(intermediate.size >= 3, "automatic fold should have intermediate heights: " + closing.join(", "));
	assert.ok(closing.every((h, i) => !i || h <= closing[i - 1]), "the fold must only shrink");
	await summary.click();
	await work.locator(".execution-branch .execution-summary").click();
	assert.equal(await rows.count(), 8);
	assert.equal(await body.innerText(), text);
	assert.equal(await page.evaluate(() => document.body.scrollWidth > innerWidth), false);

	// Clicking during the reading pause must cancel the pending fold. The
	// workspace directory opens the listing inline, even for "./".
	const turn = name => messages.slice(0, 5).map(message => ({ ...message, id: name + "-" + message.id }));
	const pinned = turn("pinned");
	snapshot({ messages: pinned, isStreaming: true });
	const directory = work.locator('.execution-tool[data-msg-id="pinned-thought-0"] button.execution-path[title="./"]');
	await directory.waitFor();
	snapshot({ messages: pinned });
	await page.waitForTimeout(60);
	await directory.click();
	await summary.waitFor();
	assert.equal(await summary.getAttribute("aria-expanded"), "true");
	assert.equal(await directory.getAttribute("aria-expanded"), "true");
	assert.equal(await work.locator(".execution-details").count(), 1);

	// Reduced motion skips both playback and the delayed transition. Tool
	// gaps still keep the same grouping, and settled history is immediate.
	await page.emulateMedia({ reducedMotion: "reduce" });
	const reduced = turn("reduced");
	snapshot({ messages: reduced, isStreaming: true });
	await work.locator('.execution-tool[data-msg-id="reduced-thought-0"]').waitFor();
	await summary.waitFor({ state: "detached" });
	assert.equal(await rows.count(), 4);
	snapshot({ messages: reduced, isStreaming: true, streamingMessage: reply });
	await body.waitFor();
	assert.equal(await body.innerText(), text);
	assert.equal(await rows.count(), 0);
	assert.equal(await work.getAttribute("data-folding"), null);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	snapshot({ messages: [...turn("history"), { ...reply, id: "history-text" }] });
	const history = page.locator('[data-role=assistant][data-msg-id=history-text] .msg-text');
	await history.waitFor();
	assert.equal(await history.innerText(), text);
	assert.equal(await work.getAttribute("data-folding"), null);
	assert.equal(await rows.count(), 0);
	// A fence directly after prose must not swallow that paragraph or
	// replace the code header with literal Markdown while it is streaming.
	const code = "const answer = 42;";
	const source = "Example:\n```js\n" + code;
	const example = text => assistant("example", [{ type: "text", text }]);
	snapshot({ messages: [user], isStreaming: true, streamingMessage: example(source) });
	const preview = page.locator('[data-role=assistant][data-msg-id=example] .msg-text');
	await preview.locator("pre code").filter({ hasText: code }).waitFor();
	assert.equal(await preview.locator("p").innerText(), "Example:");
	assert.equal(await preview.locator("pre code").textContent(), code);
	assert.equal(await preview.locator(".codeblock-bar > span").innerText(), "js");
	const height = await preview.evaluate(el => el.offsetHeight);
	snapshot({ messages: [user, example(source + "\n```")] });
	await preview.locator("pre code .hljs-keyword").waitFor();
	assert.equal(await preview.evaluate(el => el.offsetHeight), height);
	if (width === 1280) {
		// Even a short upward scroll must survive the 160px reduction that
		// normally occurs when the last six lines become a single summary.
		const prior = Array.from({ length: 9 }, (_, i) => [
			{ ...user, id: "question-" + i },
			assistant("previous-" + i, [{ type: "text", text: "A prior response. ".repeat(20) }]),
		]).flat();
		const reading = [...prior, ...messages.slice(0, -1).map(m => ({ ...m, id: "reading-" + m.id }))];
		snapshot({ messages: reading, isStreaming: true });
		await work.locator('.execution-tool[data-msg-id="reading-thought-3"]').waitFor();
		const viewport = page.locator(".messages");
		await viewport.evaluate(el => { el.scrollTop = el.scrollHeight; });
		await viewport.hover();
		await page.mouse.wheel(0, -90);
		await page.waitForFunction(() => {
			const el = document.querySelector(".messages");
			return el.scrollHeight - el.scrollTop - el.clientHeight > 48;
		});
		const parked = await viewport.evaluate(el => el.scrollTop);
		snapshot({ messages: [...reading, assistant("done", [{ type: "text", text: "Reviewed." }])] });
		await page.getByText("Reviewed.", { exact: true }).waitFor();
		await page.waitForTimeout(1350);
		assert.equal(await viewport.evaluate(el => el.scrollTop), parked);
		assert.equal(await rows.count(), 5, "leave the work open while the reader is away from the bottom");
		await page.mouse.wheel(0, 600);
		await rows.first().waitFor({ state: "detached" });
		await summary.waitFor();
	}
	console.log("PASS chat motion", { width, first, next, characters: text.length, intermediate: intermediate.size });
});
