import { openPanelShortcut } from "./lib/workbench-navigation.mjs";
import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { expandWork, openTool } from "./lib/chat-actions.mjs";
import { openTaskPanel } from "./lib/open-task-panel.mjs";

const user = { id: "u", role: "user", content: [{ type: "text", text: "Check the source" }] };
const call = (id, command) => ({ id: "call-" + id, role: "assistant", content: [
	{ type: "toolCall", id, name: "bash", argumentsText: JSON.stringify({ command }) },
] });
const result = (id, text, isError = false) => ({ id: "r-" + id, role: "toolResult", toolName: "bash", toolCallId: id, isError, durationMs: 35, content: [{ type: "text", text }] });

await withSnapshotBrowser([["web", 1440, "en"]], async ({ page, snapshot, sent }) => {
	const messages = [user, { id: "intro", role: "assistant", content: [{ type: "text", text: "First I will check the mapping." }] },
		call("attempt-1", "cat src/missing.py"), result("attempt-1", "Missing file", true),
		call("attempt-2", "cat src/auth.py"), result("attempt-2", "mapping result"),
		call("read-3", "sed -n '40,70p' src/auth.py"), result("read-3", "auth result")];
	snapshot({ messages, isStreaming: true });
	const header = page.locator(".execution-head .execution-summary");
	await page.locator('[data-tool-call-id="read-3"]').waitFor();
	assert.equal(await header.count(), 0, "the successful retries are still part of the continuing run");
	snapshot({ messages });
	await header.waitFor();
	assert.equal(await header.getAttribute("aria-expanded"), "false");
	// The failed attempt must remain visible and outside the collapsed retries.
	const failed = page.locator('[data-tool-call-id="attempt-1"]');
	assert.equal(await failed.getAttribute("data-tool-state"), "failed");
	assert.match(await failed.locator(".execution-output").innerText(), /Missing file/);
	assert.equal(await page.locator(".execution").count(), 2);
	await expandWork(page);
	assert.equal(await page.locator(".execution-tool").count(), 3);
	const retry = page.locator('[data-tool-call-id="attempt-2"]');
	assert.equal(await retry.getAttribute("data-tool-state"), "success");
	assert.equal(await retry.locator(".execution-command").innerText(), "cat src/auth.py");
	assert.equal(await page.getByText("First I will check the mapping.", { exact: true }).count(), 1);
	await openTool(page, "attempt-2");
	assert.equal(await retry.locator(".bash-line-text").innerText(), "mapping result");
	assert.deepEqual(await page.locator(".execution-tool .execution-time").allInnerTexts(), ["35ms", "35ms", "35ms"]);
	await openTaskPanel(page, "en");
	await page.locator(".activity-panel:visible").getByText("No tasks to show").waitFor();
	await page.setViewportSize({ width: 390, height: 900 });
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	await page.setViewportSize({ width: 1440, height: 1000 });
	await openPanelShortcut(page, "files");
	await page.locator(".workspace-file-panel .tree-root").waitFor();
	assert(await page.locator(".tree-root:focus").isVisible());
	snapshot({ messages: [user, messages[6], messages[7], { id: "answer", role: "assistant", content: [{ type: "text", text: "Mapping verified." }] }] });
	await page.getByText("Mapping verified.", { exact: true }).waitFor();
	assert.equal(await header.count(), 0, "One action needs no group");
	assert.equal(await page.locator(".execution-tool:visible").count(), 1);
	assert.equal(await page.locator(".execution-tool .execution-disclosure").getAttribute("aria-expanded"), "false");

	// Advance Chromium's clock, independent of machine speed and model latency.
	await page.clock.install();
	await page.clock.pauseAt(new Date(Date.now() + 1000));
	const waiting = { ...user, id: "waiting", content: [{ type: "text", text: "Wait for a reply" }] };
	snapshot({ messages: [waiting], isStreaming: true });
	await page.getByText("Wait for a reply", { exact: true }).waitFor();
	const indicator = page.locator(".waiting-indicator");
	await page.clock.runFor(299);
	assert.equal(await indicator.count(), 0);
	await page.clock.runFor(1);
	await indicator.getByText("Thinking", { exact: true }).waitFor();
	assert.equal(await indicator.locator(".waiting-stop").count(), 0);
	await page.clock.runFor(60000);
	await indicator.locator(".waiting-stop").click();
	assert.equal(sent.findLast(m => m.type === "abort")?.type, "abort");
	assert.equal(await indicator.locator(".waiting-label").evaluate(el => getComputedStyle(el).animationName), "none");
	snapshot({ messages: [waiting], isStreaming: true, streamingMessage: { id: "live", role: "assistant", content: [{ type: "thinking", thinking: "Reading files" }] } });
	await indicator.waitFor({ state: "detached" });
	snapshot({ messages: [waiting] });
	await page.locator(".composer-action.stop").waitFor({ state: "detached" });
	assert.equal(await indicator.count(), 0);
});
console.log("PASS command retries, summary and output, grouping, waiting clock, reduced motion, stop and narrow layout");
