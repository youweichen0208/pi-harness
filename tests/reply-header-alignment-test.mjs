import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { expandWork } from "./lib/chat-actions.mjs";

await withSnapshotBrowser([["web", 1440, "zh"]], async ({ page, snapshot }) => {
	const text = (id, role, text) => ({ id, role, content: [{ type: "text", text }] });
	snapshot({ messages: [
		text("u", "user", "整理检查结果"),
		text("a", "assistant", "检查工作区配置。"),
		{ id: "tools", role: "assistant", content: ["first", "second"].map(id => ({
			type: "toolCall", id, name: "read", argumentsText: JSON.stringify({ path: id + ".ts" }),
		})) },
		...["first", "second"].map(toolCallId => ({ id: "r-" + toolCallId, role: "toolResult", toolCallId, toolName: "read",
			timestamp: 10000, durationMs: 2000, content: [{ type: "text", text: "done" }] })),
		text("end", "assistant", "检查完毕。"),
	] });
	await page.locator(".execution-summary").waitFor();
	assert.equal(await page.locator(".msg-role, .msg-meta").count(), 0);
	await expandWork(page);
	for (const width of [1440, 768, 390]) {
		await page.setViewportSize({ width, height: 900 });
		const positions = await page.evaluate(() => [
			".msg-assistant .msg-text p", ".execution-head .execution-summary span", ".execution-branch .execution-summary span",
			".execution-verb", '[data-msg-id="end"] .msg-text p',
		].map(selector => {
			const el = document.querySelector(selector);
			const range = document.createRange();
			range.selectNodeContents(el);
			return { x: el.getBoundingClientRect().x, textX: range.getBoundingClientRect().x, fontSize: getComputedStyle(el).fontSize };
		}));
		const [start, head, branch, row, end] = positions;
		assert.deepEqual(head, start, "Top-level summary and prose share a left edge and type size at " + width);
		assert.deepEqual(end, start, "Expansion keeps the following paragraph aligned");
		assert(branch.x > head.x && row.x > branch.x, "Nested summaries and tools indent in sequence");
		assert.equal(branch.x - head.x, row.x - branch.x, "Indentation is consistent at " + width);
		assert.equal(row.fontSize, head.fontSize);
	}
});
console.log("PASS reply, disclosure and tool alignment at 1440/768/390px");
