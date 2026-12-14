/** Use the production transcript to compare previews with native results. */
import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { openTool } from "./lib/chat-actions.mjs";

const lines = Array.from({ length: 30 }, (_, i) => "const value" + i + ' = "hello";');
const content = lines.join("\n");
const diff = ["-1 const old = 1;", ...lines.map((line, i) => "+" + (i + 1) + " " + line)].join("\n");
const user = { id: "u", role: "user", content: [{ type: "text", text: "Update sample.ts" }] };
await withSnapshotBrowser([["web", 1100, "en"]], async ({ page, base, snapshot, emit }) => {
	const current = page.locator(".execution-tool");
	const colors = () => current.evaluate(card => [".execution-verb", ".execution-path", ".execution-controls"].map(selector =>
		getComputedStyle(card.querySelector(selector)).color));
	for (const appearance of ["light", "dark"]) for (const name of ["write", "edit"]) {
		await page.evaluate(theme => { document.documentElement.dataset.appearance = theme; }, appearance);
		const writing = name === "write";
		const id = name + appearance;
		const args = writing ? { path: "sample.ts", content } : { path: "sample.ts", oldText: "const old = 1;", newText: content };
		const call = { id: "a-" + id, role: "assistant", content: [{ type: "toolCall", id, name, argumentsText: JSON.stringify(args) }] };
		const result = { id: "r-" + id, role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "Success" }],
			details: { path: args.path, ...(!writing && { diff }) } };
		let original;
		for (const state of ["success", "running", "failed"]) {
			const failed = state === "failed";
			const messages = [user, call];
			if (state === "success") messages.push(result);
			if (failed) messages.push({ ...result, isError: true, details: {}, content: [{ type: "text", text: "Denied" }] });
			snapshot({ messages, isStreaming: state === "running" });
			if (state === "running") emit({ type: "tool_status", conversationId: base.conversationId, toolCallId: id, toolName: name, running: true });
			await page.locator('[data-tool-call-id="' + id + '"][data-tool-state=' + state + ']').waitFor();
			const card = await openTool(page, id);
			await page.mouse.move(0, 0);
			await page.evaluate(() => document.documentElement.dataset.bubbleColor = "lavender");
			const before = await colors();
			await page.evaluate(() => document.documentElement.dataset.bubbleColor = "mint");
			assert.deepEqual(await colors(), before, "Bubble preferences do not recolor execution details");
			if (state === "running") assert.equal(await card.locator(".execution-verb").innerText(), "Editing");
			const preview = writing ? card.locator(".execution-input .read-code-line") : card.locator(".changes-line");
			const line = writing ? preview.first() : card.locator(failed ? ".changes-line.context" : ".changes-line.add").first();
			const style = await line.evaluate(el => ({
				background: getComputedStyle(el).backgroundColor, color: getComputedStyle(el.querySelector("code")).color,
				font: getComputedStyle(el.querySelector("code")).fontSize,
			}));
			if (state === "success") original = style;
			if (failed && !writing) {
				assert.equal(await preview.count(), 1, "Only the missing original is shown");
				assert.notEqual(style.background, original.background);
				assert.equal(style.font, original.font);
				assert.equal(style.color, original.color);
				continue;
			}
			assert.deepEqual(style, original, name + "/" + state + "/" + appearance);
			assert.equal(await preview.count(), 12);
			const more = card.locator(".execution-more");
			await more.click();
			assert.equal(await (writing ? preview : card.locator(".changes-line.add")).count(), lines.length);
			await more.click();
			assert.equal(await preview.count(), 12);
			if (writing) assert.equal(await card.locator(".changes-line").count(), 0);
		}
	}
	for (const [width, height] of [[375, 812], [812, 375]]) {
		await page.setViewportSize({ width, height });
		assert(await current.evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1));
	}
});
console.log("PASS write/edit previews, completion and failure styling, line limits and mobile orientation");
