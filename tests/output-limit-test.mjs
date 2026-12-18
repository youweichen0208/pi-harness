import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";
import { call } from "./lib/pi-case-utils.mjs";
import { resultFor, textOf } from "./lib/pi-workbench.mjs";
import { withSnapshotBrowser } from "./lib/pi-snapshot-browser.mjs";

await offlineCase("output-limit", async c => {
	const path = "note.txt";
	await writeFile(join(c.cwd, path), "result-retained");
	c.reply = (_, n) => n === 1 ? call("read", { path }) : { text: "Partial report preserved.", stopReason: "max_tokens" };
	const wire = await c.start();
	await wire.submit("Read note and report.");
	await wire.wait(() => !wire.state.isStreaming && wire.activity.events.some(e => e.name === "agent_settled"), "output limit settlement");
	resultFor(wire.messages, "read", { contains: "result-retained" });
	const last = wire.messages.at(-1);
	assert.equal(last.stopReason, "length");
	assert.match(textOf(last), /Partial report preserved/);
	const count = c.requests.length;
	assert.equal(wire.sent.filter(m => m.type === "prompt").length, 1);
	const reopened = await c.restart();
	await reopened.wait(() => reopened.messages.at(-1)?.stopReason === "length", "persisted length result");
	assert.equal(c.requests.length, count);
	resultFor(reopened.messages, "read", { contains: "result-retained" });
	c.evidence.push("output limit recorded with earlier tool result, restart did not continue");
});

await withSnapshotBrowser([["web", 1360, "zh"], ["web", 390, "en"]], async ({ page, snapshot, lang, sent }) => {
	const input = page.locator(".inputbar textarea");
	const limited = page.locator(".reply-output-limit");
	const prepare = limited.getByRole("button", { name: lang === "zh" ? "会话操作" : "Session actions", exact: true });
	const show = (id, content, stopReason = "length") => snapshot({ messages: [
		{ id: "question", role: "user", content: [{ type: "text", text: "Write the report" }] },
		{ id, role: "assistant", stopReason, content, usage: { input: 2, output: 1700 } },
	] });
	for (const [id, content] of [["empty", []], ["reasoning", [{ type: "thinking", thinking: "Consider the report" }]]]) {
		show(id, content);
		await page.locator('[data-msg-id="' + id + '"] .reply-output-limit').waitFor();
		assert.match(await limited.innerText(), lang === "zh" ? /输出上限/ : /output limit/);
		assert.doesNotMatch(await limited.innerText(), /自动续接|automatic continuation/i, "a length outcome cannot prove automatic continuation");
		assert.equal(await prepare.count(), 0);
	}
	show("partial", [{ type: "text", text: "Partial report" }]);
	await prepare.waitFor();
	assert.doesNotMatch(await limited.innerText(), /自动续接|automatic continuation/i);
	await input.fill("Keep my draft");
	await prepare.click();
	const activity = page.locator(".activity-dialog");
	await activity.waitFor();
	assert.equal(await input.inputValue(), "Keep my draft");
	assert(!sent.some(m => m.type === "prompt"));
	await activity.getByRole("button", { name: lang === "zh" ? "压缩上下文" : "Compact context", exact: true }).click();
	assert.equal(sent.filter(m => m.type === "pi_activity" && m.action === "compact").length, 1);
	await page.keyboard.press("Escape");
	await activity.waitFor({ state: "hidden" });
	assert.equal(await input.inputValue(), "Keep my draft");
	show("finished", [{ type: "text", text: "Finished" }], "stop");
	await limited.waitFor({ state: "detached" });
	assert.equal(sent.filter(m => m.type === "prompt").length, 0);
});
console.log("PASS length status, thinking-only and empty replies, manual compaction and untouched draft");
