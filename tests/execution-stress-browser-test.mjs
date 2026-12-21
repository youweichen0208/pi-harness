// Deliberately synthetic: saturate the rendered lists and drive the actual
// controls without depending on the model's choice of tools or timing.
import assert from "node:assert/strict";
import { join } from "node:path";
import { expandWork } from "./lib/chat-actions.mjs";
import { openSessionControls } from "./lib/workbench-navigation.mjs";
import { withSnapshotBrowser } from "./lib/pi-snapshot-browser.mjs";

const user = { id: "start", role: "user", content: [{ type: "text", text: "Check the workbench and verify the release checklist." }] };
function pair(id, name, args, output, extra = {}) {
	return [
		{ id: "ask-" + id, role: "assistant", content: [{ type: "toolCall", id, name, argumentsText: JSON.stringify(args) }] },
		{ id: "reply-" + id, role: "toolResult", toolName: name, toolCallId: id, content: [{ type: "text", text: output }], ...extra },
	];
}

const layouts = [["web", 1500, "zh"], ["darwin", 980, "zh", "graphite"], ["web", 390, "en"], ["web", 320, "zh", "graphite"]];
await withSnapshotBrowser(layouts, async ({ page, base, width, lang, snapshot, emit, respond, sent, theme }) => {
	if (theme === "graphite") await page.evaluate(() => { document.documentElement.dataset.appearance = "dark"; });
	const row = id => page.locator(`.execution-tool[data-tool-call-id="${id}"]`);
	const evidence = async label => {
		const out = process.env.PI_UI_EVIDENCE_DIR;
		if (out) await page.screenshot({ path: join(out, `stress-${width}-${label}.png`) });
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), label + " at " + width);
	};
	const status = (id, name, running) => emit({ type: "tool_status", conversationId: base.conversationId,
		toolCallId: id, toolName: name, running, isError: false });
	const waiting = page.locator(".waiting-label");
	snapshot({ messages: [user], isStreaming: true });
	await waiting.getByText("Thinking", { exact: true }).waitFor();
	const thought = { id: "think", role: "assistant", content: [{ type: "thinking", thinking: "",
		segmentId: "think:0", displaySummary: "Comparing task progress and file changes. ".repeat(1100) }] };
	snapshot({ messages: [user], streamingMessage: thought, isStreaming: true });
	const thinking = page.locator(".execution-thinking[data-live]");
	await thinking.locator(".execution-snippet").waitFor();
	assert.equal(await waiting.count(), 0);
	await evidence("thinking");
	await thinking.locator("button").first().click();
	await thinking.locator(".execution-reasoning").waitFor();
	await evidence("expanded");
	await thinking.locator("button").first().click();

	for (const [name, args, label] of [
		["embedded_browser", { action: "tabs" }, "Listing tabs"],
		["embedded_browser", { action: "read" }, "Reading page"],
		["desktop_window", { action: "view" }, "Viewing window"],
		["edit", { path: "src/Workbench.tsx" }, "Editing"],
		["bash", { command: "npm run typecheck" }, "Running"],
		["lsp", { action: "diagnostics", file: "src/Workbench.tsx" }, "Diagnosing"],
	]) {
		const id = label.replaceAll(" ", "");
		const [call] = pair(id, name, args, "");
		snapshot({ messages: [user, call], isStreaming: true });
		status(id, name, true);
		await row(id).locator(".execution-verb").getByText(label, { exact: true }).waitFor();
		assert.equal(await waiting.count(), 0);
		await evidence(id);
		status(id, name, false);
	}

	const log = "src/Workbench.tsx(13,5): error TS2322: Type 'string' is not assignable to type 'number'.\n" +
		"Build step completed\n".repeat(16000);
	const failure = pair("build", "bash", { command: "npm run typecheck" }, log, { isError: true, details: { exitCode: 2 } });
	snapshot({ messages: [user, ...failure], isStreaming: true });
	await waiting.getByText("Diagnosing", { exact: true }).waitFor();
	await evidence("diagnostics");
	const errors = Array.from({ length: 24 }, (_, i) => pair("repeat" + i, "edit", { path: "missing", edits: [] },
		"Cannot edit a missing file", { isError: true })).flat();
	snapshot({ messages: [user, ...errors], isStreaming: true });
	const earlier = page.locator(".execution-summary").filter({ hasText: "19 failed" });
	await earlier.waitFor();
	assert.equal(await page.locator(".execution-tool").count(), 5);
	await evidence("repeated");
	await earlier.click();
	await row("repeat0").waitFor();
	assert.equal(await page.locator(".execution-tool").count(), 24);
	const alternating = Array.from({ length: 10 }, (_, i) => [
		...pair("todo" + i, "todo", { op: "done" }, "Done"),
		...pair("status" + i, "task_status", { id: "server" }, "Status: complete"),
	]).flat();
	snapshot({ messages: [user, ...alternating], isStreaming: true });
	const stop = page.locator(".composer-action.stop:visible");
	await stop.waitFor();
	await evidence("alternating-tools");
	respond("abort", () => snapshot({ messages: [user, ...alternating], isStreaming: false }));
	await stop.click();
	await stop.waitFor({ state: "detached" });
	assert.equal(sent.filter(m => m.type === "abort").length, 1);

	const events = Array.from({ length: 128 }, (_, index) => ({ at: Date.now() + index, name: "tool_execution_end" }));
	snapshot({ messages: [user] }, { events });
	const controls = await openSessionControls(page);
	await controls.locator("details").last().locator("summary").click();
	await controls.locator(".activity-events li").nth(127).waitFor();
	assert(await controls.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
	await evidence("session-events");
	await page.keyboard.press("Escape");

	assert(!sent.some(m => m.type === "prompt"));
	console.log("PASS execution stress", width, lang);
});
