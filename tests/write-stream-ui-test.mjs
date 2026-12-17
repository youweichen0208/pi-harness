/** Stream the v87 deltas, then replace them with each native checkpoint. */
import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";
import { openTool } from "./lib/chat-actions.mjs";

const lines = n => Array.from({ length: n }, (_, i) => "const v" + i + " = " + i + ";").join("\n");
const call = (id, name, args) => ({ type: "toolCall", id, name, argumentsText: JSON.stringify(args) });
const user = { id: "u1", role: "user", content: [{ type: "text", text: "写一个文件" }] };

await withSnapshotBrowser([["web", 1280, "zh"]], async ({ page, base, snapshot, emit }) => {
	const conversationId = base.conversationId;
	let seq = 0;
	const messageId = "stream-1";
	const delta = (type, contentIndex, toolCall) => emit({
		type: "message_delta", conversationId, seq: ++seq, messageId, usage: null,
		assistantMessageEvent: { type, contentIndex, toolCall: { ...toolCall, generating: type !== "toolcall_end" } },
	});
	const status = running => emit({ type: "tool_status", conversationId, toolCallId: "w1", toolName: "write", isError: false, running });
	const write = n => call("w1", "write", { file_path: "src/a.ts", content: lines(n) });
	const edit = n => call("e1", "edit", { path: "src/b.ts", edits: [{ oldText: "const old = 1;", newText: lines(n) }] });
	const row = id => page.locator('.execution-tool[data-tool-call-id="' + id + '"]');
	const state = (id, value) => row(id).and(page.locator('[data-tool-state="' + value + '"]')).waitFor();
	snapshot({ messages: [user], isStreaming: true, streamingMessage: { id: messageId, role: "assistant", content: [] } });
	await page.locator(".msg-user").waitFor();
	delta("toolcall_start", 0, call("w1", "write"));
	await state("w1", "generating");
	assert.match(await row("w1").innerText(), /Generating arguments/);
	const card = await openTool(page, "w1");
	const preview = card.locator(".execution-input .read-code-line");
	for (const count of [1, 4, 9, 20]) {
		delta("toolcall_delta", 0, write(count));
		await preview.nth(Math.min(12, count) - 1).waitFor();
		assert.equal(await preview.count(), Math.min(12, count));
		assert.equal(await card.locator(".change-counts, .changes-line").count(), 0, "The input is not a disk diff");
		assert.equal(await card.locator(".execution-path").getAttribute("title"), "src/a.ts");
	}
	assert.equal(await card.locator(".execution-more").count(), 1);
	delta("toolcall_end", 0, write(20));
	await state("w1", "queued");
	delta("toolcall_start", 1, call("e1", "edit"));
	delta("toolcall_delta", 1, edit(1));
	await state("e1", "generating");
	const next = await openTool(page, "e1");
	const added = next.locator(".changes-line.add");
	await added.first().waitFor();
	assert.equal(await added.count(), 1);
	delta("toolcall_delta", 1, edit(3));
	await added.nth(2).waitFor();
	assert.equal(await next.locator(".changes-line.del").count(), 1);
	assert.equal(await next.locator(".change-counts").count(), 0);
	assert.equal(await page.locator(".execution-tool").count(), 2);
	assert.equal(await page.locator(".change-summary").count(), 0);
	status(true);
	await state("w1", "running");
	assert.equal(await preview.count(), 12);
	status(false);
	await state("w1", "finished");
	assert.equal(await preview.count(), 12);
	const committed = { role: "assistant", id: "a1", content: [write(20)] };
	snapshot({ messages: [user, committed], isStreaming: true, streamingMessage: {
		id: "stream-2", role: "assistant", content: [{ type: "text", text: "写好了。" }],
	} });
	await page.getByText("写好了。", { exact: true }).waitFor();
	await state("w1", "finished");
	assert.equal(await preview.count(), 12, "Details stay open while the result is in flight");
	snapshot({ messages: [user, committed, { id: "r1", role: "toolResult", toolCallId: "w1", toolName: "write",
		content: [{ type: "text", text: "Successfully wrote 20 lines" }] }] });
	await state("w1", "success");
	assert.equal(await preview.count(), 12);
	assert.equal(await card.locator(".chat-file-mark").first().innerText(), "TS");
	await page.locator(".change-summary-file").waitFor();
	assert.equal(await page.locator(".change-counts").count(), 0);
	await card.locator(".execution-disclosure").click();
	assert.equal(await card.locator(".execution-details").count(), 0);
	await card.locator(".execution-disclosure").click();
	assert.equal(await preview.count(), 12);
	snapshot({ messages: [user, { role: "assistant", id: "aborted", stopReason: "aborted",
		content: [call("w2", "write", { path: "src/c.ts", content: lines(3) })] },
		{ id: "answer", role: "assistant", content: [{ type: "text", text: "已停止。" }] }] });
	await state("w2", "skipped");
	assert.equal(await row("w2").locator(".execution-details").count(), 0);
	assert.equal(await page.locator(".change-summary").count(), 0);
});
console.log("PASS write/edit argument streaming, previews, queue, execution, wait for result, settlement and skipped call");
