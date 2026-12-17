import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { expandWork } from "./lib/chat-actions.mjs";
import { openTaskPanel } from "./lib/open-task-panel.mjs";

await withSnapshotBrowser([["web", 1440, "en"]], async ({ page, snapshot, sent }) => {
	const messages = [{ id: "u", role: "user", content: [{ type: "text", text: "Work on the list" }] }];
	const tasks = count => Array.from({ length: 4 }, (_, i) => ({ phase: "Audit", text: "Item " + i, status: i < count ? "completed" : "pending" }));
	const block = n => ({ type: "toolCall", name: "todo", id: "todo-" + n, argumentsText: JSON.stringify({ op: "done", phase: "Audit" }) });
	snapshot({ messages }, { todos: tasks(0) });
	await openTaskPanel(page, "en");
	const panel = page.locator(".activity-panel:visible [data-section=todos]");
	const rows = panel.getByRole("listitem");
	await rows.nth(3).waitFor();
	for (let n = 1; n <= 4; n++) {
		const call = block(n);
		const assistant = { id: "call-" + n, role: "assistant", content: [call] };
		snapshot({ messages, isStreaming: true, streamingMessage: assistant }, { todos: tasks(n - 1) });
		const row = page.locator('[data-tool-call-id="' + call.id + '"]');
		await row.waitFor({ state: "attached" });
		assert.equal(await panel.locator("li[data-step=completed]").count(), n - 1);
		messages.push(assistant, { id: "result-" + n, role: "toolResult", toolName: "todo", toolCallId: call.id, todos: tasks(n),
			content: [{ type: "text", text: "Closed Item " + (n - 1) }] });
		snapshot({ messages }, { todos: tasks(n) });
		await panel.locator("li[data-step=completed]").getByText("Item " + (n - 1), { exact: true }).waitFor();
		const progress = page.locator(".execution-progress").filter({ hasText: n + "/4 steps" });
		await progress.waitFor();
		assert.equal(await progress.locator(".progress-complete").count(), n === 4 ? 1 : 0, "only completed checklists get a checkmark");
		await expandWork(page);
		assert.equal(await rows.count(), 4);
		assert.equal(await row.count(), 1);
		assert.equal(await row.getAttribute("data-tool-state"), "success");
	}
	// Auto-clear affects current progress only. Older calls remain inspectable.
	messages.push({ id: "next", role: "user", content: [{ type: "text", text: "Next phase" }] });
	snapshot({ messages }, { todos: [] });
	await panel.getByText("No tasks to show", { exact: true }).waitFor();
	assert.equal(await rows.count(), 0);
	await page.locator(".execution-progress").filter({ hasText: "4/4 steps" }).click();
	assert.equal(await page.locator(".execution-checklist [data-step=completed]").count(), 4);
	assert.equal(await page.locator(".execution-checklist .execution-open-tasks").count(), 0, "history never controls the current Todo list");
	assert.equal(await page.locator('[data-tool-call-id^="todo-"]').count(), 4);
	assert(!sent.some(m => m.type === "prompt" || m.type === "omp_set_todos"));
});
console.log("PASS streamed Todo calls, task progress, auto-clear and preserved transcript");
