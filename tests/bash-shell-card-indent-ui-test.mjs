/** Measure all three disclosure depths on the actual conversation surface. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openTool } from "./lib/chat-actions.mjs";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

const bash = (id, command) => ({ type: "toolCall", id, name: "bash", argumentsText: JSON.stringify({ command }) });
const result = (call, extra = {}) => ({
	id: "r-" + call.id, role: "toolResult", toolCallId: call.id, toolName: call.name, isError: false,
	details: { exitCode: 0 }, content: [{ type: "text", text: "ok\n" }], ...extra,
});
const user = { id: "u", role: "user", content: [{ type: "text", text: "Check commands" }] };
const model = (id, ...content) => ({ id, role: "assistant", content });
const close = (a, b, note) => assert(Math.abs(a - b) <= 1, note + " (" + a + " vs " + b + ")");
async function geometry(row) {
	return row.evaluate(el => {
		const box = selector => el.querySelector(selector).getBoundingClientRect();
		const head = box(".execution-line-head");
		const panel = box(".execution-details");
		const label = box(".execution-verb");
		const input = box(".execution-input");
		const output = box(".execution-output");
		return {
			left: panel.left, right: panel.right, width: panel.width, label: label.left,
			start: head.left, end: head.right, source: input.left, result: output.left,
			gap: panel.top - head.bottom, border: getComputedStyle(el).borderTopWidth,
		};
	});
}
function aligned(m) {
	assert.equal(m.border, "0px");
	close(m.left, m.label, "detail begins with the action");
	close(m.start, m.left, "no left inset");
	close(m.end, m.right, "no right inset");
	close(m.source, m.result, "source and output share their left edge");
	close(m.gap, 8, "one detail margin");
}

await withSnapshotBrowser([["web", 1440, "zh"], ["web", 375, "en", "graphite"]], async ({ page, snapshot, width }) => {
	const commands = ["one", "two", "three"].map(value => bash(value, "echo " + value));
	const send = (...messages) => snapshot({ messages: [user, ...messages] });
	send(model("multi", ...commands), ...commands.map((call, i) => result(call, { timestamp: 1000 + i * 100, durationMs: 100 })));
	const section = page.locator('.execution[data-work="tool:multi:one"]');
	const duration = section.locator(".execution-head .execution-summary");
	await duration.waitFor();
	assert.equal(await duration.getAttribute("aria-expanded"), "false");
	assert.equal(await section.locator(".execution-tool").count(), 0);
	await duration.click();
	const summary = section.locator(".execution-branch > .execution-summary");
	assert.equal(await summary.innerText(), "Ran commands");
	assert.equal(await summary.getAttribute("aria-expanded"), "false");
	const multi = await geometry(await openTool(page, "one"));
	aligned(multi);
	const first = await duration.boundingBox(), second = await summary.boundingBox();
	const indent = width > 460 ? 14 : 9;
	close(second.x - first.x, indent, "duration to actions");
	close(multi.start - second.x, indent, "actions to individual tools");

	const single = bash("solo", "echo single");
	send(model("single", single), result(single));
	await page.locator("[data-tool-call-id=solo]").waitFor();
	const row = await openTool(page, "solo");
	const one = await geometry(row);
	aligned(one);
	assert.equal(await page.locator(".execution-summary").count(), 0);
	close(one.left, first.x, "a single tool starts at the reading edge");
	if (width > 900) assert(one.width > 640 && one.width <= 840);
	close(one.width - multi.width, indent * 2, "only disclosures add an indent");

	const read = { type: "toolCall", id: "image", name: "read", argumentsText: '{"path":"assets/icon.png"}' };
	const command = bash("mixed", "echo one");
	send(model("both", command, read), result(command), result(read, { details: {}, content: [
		{ type: "image", dataUrl: "data:image/png;base64," + readFileSync("build/icon.png").toString("base64") },
	] }));
	const mixed = page.locator('.execution[data-work="tool:both:mixed"]');
	await mixed.locator(".execution-summary").waitFor();
	assert.equal(await mixed.locator(".execution-summary").innerText(), "Ran commands, explored files");
	const pic = await openTool(page, "image");
	await pic.locator(".execution-image img").evaluate(img => img.decode());
	assert.equal(await mixed.locator(".execution-tool").count(), 2);
	assert.equal(await mixed.locator(".execution-status").count(), 0);
	const mark = await pic.locator(".chat-file-mark").boundingBox();
	close(mark.width, 17, "file mark");
	const verbs = await mixed.locator(".execution-verb").evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().left));
	close(verbs[0], verbs[1], "mixed read and command labels");
	close(verbs[0] - first.x, indent, "missing duration removes a level");
	const preview = await pic.locator(".execution-image").boundingBox();
	close(preview.x - verbs[1], 13, "image uses the common inner padding and border");
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
});
console.log("PASS measured single, timed, mixed command and image disclosure alignment");
