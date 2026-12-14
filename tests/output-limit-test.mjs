import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";
import { call } from "./lib/omp-case-utils.mjs";
import { resultFor, textOf } from "./lib/omp-workbench.mjs";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

await offlineCase("output-limit", async c => {
	const path = "note.txt";
	await writeFile(join(c.cwd, path), "result-retained");
	c.reply = (_, n) => n === 1 ? call("read", { path }) : { text: "Partial report preserved.", stopReason: "max_tokens" };
	const wire = await c.start();
	await wire.submit("Read note and report.");
	await wire.wait(() => !wire.state.isStreaming && wire.activity.events.some(e => e.name === "session_settled"), "output limit settlement");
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
	const prepare = limited.getByRole("button", { name: lang === "zh" ? "OMP 会话活动" : "OMP session activity", exact: true });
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
	const activity = page.locator(".activity-panel");
	await activity.waitFor();
	assert.equal(await input.inputValue(), "Keep my draft");
	assert(!sent.some(m => m.type === "prompt"));
	await activity.getByRole("button", { name: lang === "zh" ? "继续执行" : "Resume run", exact: true }).click();
	await page.keyboard.press("Escape");
	await activity.waitFor({ state: "hidden" });
	assert.equal(await input.inputValue(), "Keep my draft");
	const prompts = sent.filter(m => m.type === "prompt");
	assert.equal(prompts.length, 1);
	assert.equal(prompts[0].operation, "resume");
	assert.equal(prompts[0].text, "");
	show("finished", [{ type: "text", text: "Finished" }], "stop");
	await limited.waitFor({ state: "detached" });
	assert.equal(sent.filter(m => m.type === "prompt").length, 1);
});
console.log("PASS length status, thinking-only and empty replies, explicit native resume and untouched draft");
