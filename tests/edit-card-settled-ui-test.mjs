import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { openTool } from "./lib/chat-actions.mjs";

const text = (id, role, text) => ({ id, role, content: [{ type: "text", text }] });
const user = text("u", "user", "Change the value");
const call = (name, args) => ({ id: "a-" + name, role: "assistant",
	content: [{ type: "toolCall", id: name, name, argumentsText: JSON.stringify(args) }] });
const result = (toolName, details) => ({ id: "r-" + toolName, role: "toolResult", toolName, toolCallId: toolName, content: [], details });
const edit = call("edit", { path: "app.ts", oldText: "const value = 'old';", newText: "const value = 'new';" });
const diff = "-1 const value = 'old';\n+1 const value = 'new';";
const settled = [user, edit, result("edit", { diff, firstChangedLine: 1 })];

await withSnapshotBrowser([["web", 1440, "zh"]], async ({ page, snapshot, base, emit }) => {
	const status = running => emit({ type: "tool_status", conversationId: base.conversationId,
		toolCallId: "edit", toolName: "edit", running, isError: false });
	snapshot({ messages: [user, edit], isStreaming: true });
	status(true);
	await page.locator('[data-tool-call-id=edit][data-tool-state=running]').waitFor();
	const card = await openTool(page, "edit");
	const body = card.locator(".execution-details");
	const toggle = card.locator(".execution-disclosure");
	assert.match(await toggle.innerText(), /Editing/);
	assert.equal(await card.locator(".change-counts").count(), 0);
	status(false);
	await page.locator("[data-tool-state=finished]").waitFor();
	assert(await body.isVisible());
	assert.equal(await page.locator(".change-summary").count(), 0);
	snapshot({ messages: settled, isStreaming: true });
	await page.locator("[data-tool-state=success]").waitFor();
	assert.equal(await body.count(), 1);
	assert.equal(await card.locator(".execution-verb").innerText(), "Edited");
	const mark = card.locator(".execution-path .chat-file-mark");
	assert.equal(await mark.count(), 1);
	assert(await mark.isVisible());
	assert.equal(await mark.evaluate(el => getComputedStyle(el).borderTopWidth), "0px");
	assert.equal(await card.locator(".execution-path").getAttribute("title"), "app.ts");
	assert.equal(await page.locator(".change-summary").count(), 0, "The final summary waits for native settlement");
	snapshot({ messages: [...settled, text("next", "assistant", "Done, value updated.")] });
	await page.locator(".change-summary").waitFor();
	assert.equal(await card.count(), 1);
	assert.equal(await body.count(), 1);
	assert.equal(await card.getAttribute("data-tool-state"), "success");
	assert.equal(await body.locator(".change-summary, .change-summary-file").count(), 0);
	assert.equal(await body.locator(".changes-line").count(), 2);
	assert.match(await body.locator(".changes-line.add").innerText(), /new/);
	assert.match(await body.locator(".changes-line.del").innerText(), /old/);
	const surfaces = new Set();
	for (const appearance of ["light", "dark"]) {
		await page.evaluate(mode => { document.documentElement.dataset.appearance = mode; }, appearance);
		const style = await body.evaluate(el => {
			const s = getComputedStyle(el);
			return [s.borderTopWidth, s.borderTopLeftRadius, s.backgroundColor, getComputedStyle(el.querySelector("header")).backgroundColor];
		});
		assert.deepEqual(style.slice(0, 2), ["1px", "12px"]);
		assert.notEqual(style[2], style[3]);
		surfaces.add(style[2]);
	}
	assert.equal(surfaces.size, 2);
	await toggle.click();
	assert.equal(await body.count(), 0);
	assert.equal(await card.evaluate(el => getComputedStyle(el).borderTopWidth), "0px");
	snapshot({ messages: settled });
	await page.getByText("Done, value updated.", { exact: true }).waitFor({ state: "detached" });
	assert.equal(await body.count(), 0, "Manual collapse survives a refresh");
	await toggle.click();
	const content = Array.from({ length: 40 }, (_, i) => "const written" + i + " = " + i + ";");
	snapshot({ messages: [user, edit, result("edit", { diff: content.map((line, i) => "+" + (i + 1) + " " + line).join("\n") })] });
	const checkLimit = async (root, selector) => {
		const preview = root.locator(selector);
		const more = root.locator(".execution-more");
		await more.waitFor();
		assert.equal(await preview.count(), 12);
		assert.match(await more.textContent(), /展开其余 28 行/);
		await more.click();
		assert.equal(await preview.count(), 40);
		await more.click();
		assert.equal(await preview.count(), 12);
	};
	await checkLimit(body, ".changes-line");
	snapshot({ messages: [user, call("write", { path: "new.ts", content: content.join("\n") }), result("write", { path: "new.ts" })] });
	const write = await openTool(page, "write");
	await checkLimit(write, ".execution-input .read-code-line");
	const frame = await write.boundingBox();
	const line = await write.locator(".read-code-line").first().boundingBox();
	assert(line.x >= frame.x && line.x - frame.x <= 24);
	assert(line.y > frame.y && line.y + line.height <= frame.y + frame.height);
	assert.equal(await write.locator(".change-counts, .changes-line").count(), 0, "Raw writes have no invented diff");
	await write.locator(".execution-disclosure").click();
	assert.equal(await write.locator(".execution-details, .execution-more").count(), 0);
	await write.locator(".execution-disclosure").click();
	assert.equal(await write.locator(".execution-more").count(), 1);
});
console.log("PASS settled edits, persistent disclosures, dark mode, measured diff and raw write preview limits");
