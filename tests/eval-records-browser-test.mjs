import assert from "node:assert/strict";
import { openTaskPanel } from "./lib/open-task-panel.mjs";
import { shells, withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

await withSnapshotBrowser(shells.slice(0, 3), async ({ page, lang, snapshot, base, emit }) => {
	const messages = [
		{ id: "user", role: "user", content: [{ type: "text", text: "Run JS" }] },
		{ id: "a", role: "assistant", content: [{ type: "toolCall", name: "eval", id: "js", argumentsText: JSON.stringify({ language: "js", code: "console.log(7*6)" }) }] },
	];
	snapshot({ messages, isStreaming: true });
	const status = running => emit({ type: "tool_status", conversationId: base.conversationId, toolCallId: "js", toolName: "eval", running, isError: false });
	status(true);
	await openTaskPanel(page, lang);
	const panel = page.locator(".activity-panel:visible [data-section=todos]");
	const empty = panel.getByText(lang === "zh" ? "暂无任务" : "No tasks to show", { exact: true });
	await empty.waitFor();
	await page.locator(".activity-panel > header select").focus();
	await page.keyboard.press("Escape");
	const card = page.locator('[data-tool-call-id="js"][data-tool-state]');
	const toggle = card.locator("button[aria-expanded]").first();
	await page.locator('[data-tool-call-id="js"][data-tool-state="running"]').waitFor();
	const initial = await toggle.getAttribute("aria-expanded");
	assert(["true", "false"].includes(initial));
	await toggle.press("Enter");
	assert.notEqual(await toggle.getAttribute("aria-expanded"), initial);
	await toggle.press("Space");
	assert.equal(await toggle.getAttribute("aria-expanded"), initial);
	messages.push({ id: "r", role: "toolResult", toolName: "eval", toolCallId: "js", content: [{ type: "text", text: "eval-result-42" }] });
	status(false);
	snapshot({ messages });
	await page.locator('[data-tool-call-id="js"][data-tool-state="success"]').waitFor();
	if (await toggle.getAttribute("aria-expanded") === "false") await toggle.press("Enter");
	await card.getByText("eval-result-42", { exact: false }).first().waitFor();
	await openTaskPanel(page, lang);
	await empty.waitFor();
	assert.equal(await panel.locator("li").count(), 0);
});
console.log("PASS live and completed Eval records stay in chat and expand by keyboard across three shells");
