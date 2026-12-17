import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { openTool } from "./lib/chat-actions.mjs";

await withSnapshotBrowser([["web", 1280, "zh"]], async ({ page, snapshot }) => {
	const text = text => ({ type: "text", text });
	const message = (id, role, ...content) => ({ id, role, content });
	const tool = (id, name) => ({ type: "toolCall", id, name, argumentsText: "{}" });
	const messages = [
		message("u1", "user", text("Inspect")),
		message("a1", "assistant", text("Looking"), { ...tool("one", "find"), argumentsText: JSON.stringify({ pattern: "**/*.md", limit: 10 }) }),
		{ ...message("r1", "toolResult", text("No files found matching pattern.")), toolCallId: "one", toolName: "find", durationMs: 120 },
		message("a2", "assistant", tool("two", "find")),
		{ ...message("r2", "toolResult", text("permission denied")), toolCallId: "two", durationMs: 310, isError: true },
		message("cmd", "assistant", { ...tool("three", "bash"), argumentsText: '{"command":"pwd"}' }),
		{ ...message("r3", "toolResult", text("/workspace")), toolCallId: "three", durationMs: 120 },
		message("edit", "assistant", { ...tool("edit-file", "edit"), argumentsText: '{"path":"src/app.ts","oldText":"old","newText":"new"}' }),
		{ ...message("r4", "toolResult", text("Updated")), toolCallId: "edit-file", toolName: "edit", details: { diff: "-1 old\n+1 new" } },
		message("todo", "assistant", { ...tool("todos", "todo"), argumentsText: '{"op":"done","phase":"Review"}' }),
		{ ...message("r5", "toolResult", text("null")), toolCallId: "todos" },
		message("a3", "assistant", text("Intermediate"), text("First conclusion")),
		message("u2", "user", text("Next")),
		message("a4", "assistant", text("Second conclusion")),
	];
	snapshot({ messages, isStreaming: true });
	const paragraphs = page.locator(".msg-assistant .msg-text");
	await paragraphs.filter({ hasText: "Second conclusion" }).waitFor();
	assert.deepEqual(await paragraphs.allInnerTexts(), ["Looking", "Intermediate", "First conclusion", "Second conclusion"]);
	// No repeated conclusion label. Actions appear once per finished turn.
	assert.equal(await page.locator(".reply-actions").count(), 1);
	const search = page.locator("[data-tool-call-id=one]");
	assert.equal(await search.locator(".execution-status").innerText(), "0 results");
	assert.equal(await search.getAttribute("data-tool-state"), "success");
	assert.equal(await search.locator(".execution-subject").innerText(), "**/*.md");
	const failed = page.locator("[data-tool-call-id=two]");
	assert.equal(await failed.getAttribute("data-tool-state"), "failed");
	assert.match(await failed.locator(".execution-status").innerText(), /Failed/);
	assert.equal(await failed.locator(".execution-output").innerText(), "permission denied");
	const header = page.locator(".execution-head .execution-summary");
	assert.equal(await header.innerText(), "Ran commands, edited files, updated tasks");
	assert.equal(await header.getAttribute("aria-expanded"), "false");
	await openTool(page, "one");
	assert.equal(await search.locator(".execution-output").innerText(), "No files found matching pattern.");
	const command = await openTool(page, "three");
	assert.equal(await command.locator(".execution-time").innerText(), "120ms");
	const edit = await openTool(page, "edit-file");
	await openTool(page, "todos");
	for (const width of [1280, 375]) {
		await page.setViewportSize({ width, height: 900 });
		for (const row of [search, command]) {
			assert.deepEqual(await row.evaluate(el => ["::before", "::after"].map(pseudo =>
				getComputedStyle(el, pseudo).content)), ["none", "none"]);
		}
		const cardBox = await edit.boundingBox();
		const markerBox = await edit.locator(".changes-line.add").first().boundingBox();
		assert.equal(cardBox.x, (await command.locator(".execution-line-head").boundingBox()).x, "Actions align at " + width);
		assert.equal(markerBox.x, cardBox.x + 1, "The diff begins just inside the border");
		const offsets = await edit.locator(".changes-line").evaluateAll(lines => lines.map(line => {
			const number = line.querySelector(".changes-line-number").getBoundingClientRect();
			const code = line.querySelector("code").getBoundingClientRect();
			return [number.x, number.width, code.x];
		}));
		assert.equal(offsets.length, 2);
		assert.deepEqual(offsets[0], offsets[1], "Added and deleted rows use a common gutter");
		const body = page.locator('[data-msg-id="a3"] .msg-text').last();
		assert.deepEqual(await body.evaluate(el => {
			const style = getComputedStyle(el);
			return [style.borderInlineStartWidth, style.paddingInlineStart, el.getBoundingClientRect().left - el.closest(".msg").getBoundingClientRect().left];
		}), ["0px", "0px", 0]);
		for (const id of ["three", "edit-file", "todos"]) {
			const dimensions = await page.locator("[data-tool-call-id=" + id + "] .execution-controls").evaluate(el => {
				const style = getComputedStyle(el);
				return [style.minHeight, style.paddingLeft, style.paddingRight, el.scrollWidth <= el.clientWidth + 1];
			});
			assert.deepEqual(dimensions, ["36px", "12px", "7px", true]);
		}
	}
	snapshot({ messages });
	await page.locator(".reply-actions").nth(1).waitFor();
	assert.deepEqual(await paragraphs.allInnerTexts(), ["Looking", "Intermediate", "First conclusion", "Second conclusion"]);
	const report = messages.at(-1);
	report.content = [text("范围包括 `src/app.ts`。我没找到可用的子代理工具，两条轴都在本上下文里做。\n\n" +
		Array.from({length: 100}, (_, i) => `PASS: case ${i}`).join("\n\n"))];
	snapshot({ messages });
	await paragraphs.filter({ hasText: "case 99" }).waitFor();
	const history = page.locator(".messages.normal-chat-tools");
	await page.setViewportSize({width:1280,height:750});
	await history.evaluate(el => {
		el.dispatchEvent(new WheelEvent("wheel", { deltaY: -600, bubbles: true }));
		el.scrollTop = 0;
	});
	await page.locator(".scroll-bottom").waitFor();
	await page.locator(".scroll-bottom").click();
	await page.locator(".scroll-bottom").waitFor({state:"detached"});
	if (await header.getAttribute("aria-expanded") !== "true") await header.click();
	for (const [width,appearance] of [[375,"light"],[900,"dark"]]) {
		await page.setViewportSize({width,height:700});
		await page.evaluate(mode => { document.documentElement.dataset.appearance = mode; document.documentElement.dataset.theme = mode === "dark" ? "graphite" : "warm"; },appearance);
		assert(await search.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	}
});
console.log("PASS turn actions, prose boundaries, mixed groups, durations, failures, empty results and inline alignment");
