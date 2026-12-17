// Actual OMP stream, tool scheduler, disk, JSONL and restored browser history.
// Only the provider is synthetic. The deliberate mismatch must not enter Review.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { call, nonce, read } from "./lib/omp-case-utils.mjs";
import { offlineCase } from "./lib/omp-suite.mjs";
import { expandWork } from "./lib/chat-actions.mjs";

await offlineCase("transcript", async c => {
	const original = "Header\nstate = pending\nTail\n";
	const path = name => join(c.cwd, name);
	await writeFile(path("one.txt"), original);
	await writeFile(path("two.txt"), "original = true\n");
	const first = Promise.withResolvers(), second = Promise.withResolvers(), listed = Promise.withResolvers();
	const signature = nonce(), intro = "I am comparing the files.", end = "Only the first change applied.";
	const patch = [
		"@@:open one.txt", "@@:find", "state = pending", "@@:rep", "state = verified",
		"@@:open two.txt", "@@:find", "not here at all", "@@:rep", "should fail",
	].join("\n");
	c.reply = async (_, n) => {
		if (n === 2) await listed.promise;
		return [
			{ blocks: [
				{ thinking: "Review the request", signature, hold: first.promise },
				intro,
				{ thinking: "Locate both paths", signature, hold: second.promise },
				call("todo", { op: "init", list: [{ phase: "Inspect", items: ["Read files"] }, { phase: "Edit", items: ["Try changes"] }] }),
				read("one.txt"), read("two.txt"),
			] },
			{ blocks: [call("todo", { op: "done", task: "Read files" }), call("edit", { input: patch })] },
			call("todo", { op: "done", task: "Try changes" }),
			end,
			"Second turn",
		][n - 1];
	};
	const wire = await c.start({ cycleModels: true, settings: { edit: { mode: "sloppy", streamingAbort: false, fuzzyMatch: false } } });
	const page = c.browser.page;
	const live = page.locator(".execution-thinking[data-live]");
	await c.browser.submit("Try both changes");
	try {
		await live.locator(".execution-snippet").filter({ hasText: "Review the request" }).waitFor();
		await live.locator("button").click();
		await live.evaluate(node => { window.firstReasoning = node; });
		first.resolve();
		await live.locator(".execution-snippet").filter({ hasText: "Locate both paths" }).waitFor();
		await page.locator(".msg-assistant .msg-text").filter({ hasText: intro }).waitFor();
		assert.equal(await page.locator(".execution-thinking").count(), 2);
		const tasks = page.locator(".workspace-tasks-toggle");
		assert.equal(await tasks.getAttribute("aria-expanded"), "false", "reasoning alone does not open Tasks");
		second.resolve();
		await page.locator(".activity-panel:visible .omp-todo-list").getByText("Try changes", { exact: true }).waitFor();
		assert.equal(await tasks.getAttribute("aria-expanded"), "true", "a committed OMP checklist opens Tasks");
		await tasks.click();
	} finally {
		first.resolve();
		second.resolve();
		listed.resolve();
	}
	await wire.wait(() => wire.activity.events.some(e => e.name === "session_settled") && !wire.state.isStreaming, "native settlement");
	await page.locator(".msg-assistant .msg-text").filter({ hasText: end }).waitFor();
	assert(await page.locator(".activity-panel").isHidden(), "later updates respect manual dismissal");
	assert.equal(await readFile(path("one.txt"), "utf8"), original.replace("pending", "verified"));
	assert.equal(await readFile(path("two.txt"), "utf8"), "original = true\n");
	const reads = wire.events.filter(e => e.type === "tool_status" && e.toolName === "read");
	assert.deepEqual(reads.map(e => e.running), [true, true, false, false], "both reads start before either returns");
	assert.deepEqual(wire.messages.filter(m => m.todos).map(m => m.todos.filter(t => t.status === "completed").length), [0, 1, 2]);
	assert(!JSON.stringify(wire.events).includes(signature), "provider signature must stay off the browser wire");
	const thought = page.locator(".execution-thinking").first();
	assert(await thought.evaluate(node => node === window.firstReasoning), "the first live thought stayed mounted");
	assert.equal(await thought.locator("button").getAttribute("aria-expanded"), "true");
	c.evidence.push("two native thoughts separated by prose, parallel reads, three Todo snapshots and independent disk readback");

	async function verifyTranscript(page) {
		await page.locator(".execution-tool[data-tool-state=partial] .execution-status").filter({ hasText: "Partially applied" }).waitFor();
		const failure = page.locator(".execution-tool[data-tool-state=partial]");
		assert.equal(await failure.locator(".execution-file").count(), 2);
		assert.match(await failure.locator(".execution-file").last().innerText(), /Unchanged\s+two.txt/);
		assert.match(await failure.locator(".execution-output").innerText(), /did not match/);
		await expandWork(page);
		assert.equal(await page.locator(".msg-assistant .msg-text").filter({ hasText: intro }).count(), 1);
		assert.equal(await page.locator(".msg-assistant .msg-text").filter({ hasText: end }).count(), 1);
		const reads = page.locator(".execution-tool[data-tool-name=read]");
		assert.equal(await reads.count(), 2);
		const originalRead = reads.filter({ hasText: "one.txt" });
		await originalRead.locator(".execution-disclosure").click();
		const [download] = await Promise.all([
			page.waitForEvent("download", { timeout: 7000 }),
			originalRead.locator(".tool-output-download-link").click(),
		]);
		const contents = await readFile(await download.path(), "utf8");
		assert.match(contents, /state = pending/);
		assert.doesNotMatch(contents, /state = verified|original = true/);
		await originalRead.locator(".execution-disclosure").click();
		const ids = await page.locator(".execution-tool").evaluateAll(rows => rows.map(node => node.dataset.toolCallId));
		assert.equal(ids.length, 6);
		assert.equal(new Set(ids).size, 6);
		assert.equal(await page.locator(".execution-thinking").count(), 2);
		const progress = page.locator(".execution-progress").filter({ hasText: "2/2 steps" });
		await progress.click();
		assert.equal(await page.locator(".execution-checklist [data-step=completed]").count(), 2);
		const summary = page.locator(".change-summary");
		assert.equal(await summary.count(), 1);
		assert.match(await summary.locator("header").innerText(), /1 file changed\s*\+1\s*−1/);
		await summary.locator(".change-review").click();
		await page.locator('[data-change-file="one.txt"]').waitFor();
		assert.equal(await page.locator(".changes-file").count(), 1);
		assert.equal(await page.locator(".changes-panel .changes-line.add .changes-line-number").innerText(), "2");
		assert.equal(await page.locator(".changes-panel .changes-line.add code").textContent(), "state = verified");
		await page.locator(".changes-toolbar").getByRole("button", { name: "Close", exact: true }).click();
	}
	await verifyTranscript(page);
	await page.locator(".change-summary-file").click();
	await page.locator(".changes-open-file").click();
	await page.locator('.from-tool[data-line="2"]').filter({ hasText: "state = verified" }).waitFor({ timeout: 6000 });
	await page.locator(".fp-back").click();
	await page.locator(".fp-file-path").waitFor({ state: "detached", timeout: 3000 });
	assert.equal(await wire.turn("Continue", { browser: c.browser }), "Second turn");
	const requests = c.requests.length;
	const restored = await c.restart();
	await restored.wait(() => restored.id === wire.id && restored.messages.length === wire.messages.length, "reopened session history");
	assert(await c.browser.page.locator(".activity-panel").isHidden(), "restored history does not reopen Tasks");
	await verifyTranscript(c.browser.page);
	assert(!JSON.stringify(restored.events).includes(signature));
	const branch = c.browser.page.getByRole("button", { name: "Branch from this reply", exact: true });
	await branch.first().waitFor();
	assert.equal(await branch.count(), 2);
	const originalId = restored.id;
	await branch.first().click();
	await restored.wait(() => restored.id !== originalId && restored.state.omp?.ready, "branch from the first reply");
	assert.equal(restored.sent.filter(e => e.type === "session_fork" && e.position === "at").length, 1);
	assert.equal(restored.messages.filter(m => m.role === "user").length, 1);
	assert(JSON.stringify(restored.messages).includes(end));
	assert(!JSON.stringify(restored.messages).includes("Second turn"));
	assert.equal(c.requests.length, requests);
	assert.equal(restored.sent.filter(e => e.type === "prompt").length, 0);
	c.evidence.push("mixed-success patch counts only one file, exact line numbers, history preserves original output download, progress and Review, branch at first reply without replay");
}, { browser: true });

// The provider can reuse a provisional ID across messages and inside a
// parallel batch. OMP makes it unique only when it dispatches the batch.
await offlineCase("reused-tool-ids", async c => {
	const ready = Promise.withResolvers();
	const id = "call_repeated";
	const bash = command => ({ ...call("bash", { command }), callId: id });
	const end = "Three actions returned.";
	const outputs = ["first-output", "second-output", "third-output"];
	c.reply = (_, n) => [
		bash("echo first-output"),
		{ blocks: [bash("echo second-output"), { ...bash("echo third-output; exit 7"), hold: ready.promise }] },
		end,
	][n - 1];
	const wire = await c.start();
	const page = c.browser.page;
	const rows = page.locator(".execution-tool[data-tool-name=bash]");
	await c.browser.submit("Test three separate local commands");
	try {
		await rows.nth(2).and(page.locator("[data-tool-state=generating]")).waitFor();
		const firstDelta = wire.events.find(event => event.type === "message_delta" && event.assistantMessageEvent.toolCall);
		const nextBatch = wire.events.findIndex(event => event.type === "message_delta" &&
			event.assistantMessageEvent.toolCall && event.messageId !== firstDelta?.messageId);
		const firstResult = wire.events.findIndex(event => (event.appended ?? event.state?.messages ?? [])
			.some(message => message.role === "toolResult" && message.toolCallId === id));
		assert(firstResult >= 0 && firstResult < nextBatch, "a completed result reaches the browser before the next batch's deltas");
		assert.deepEqual(await rows.evaluateAll(nodes => nodes.map(row => row.dataset.toolCallId)), [id, id, id]);
		assert.deepEqual(await rows.evaluateAll(nodes => nodes.map(row => row.dataset.toolState)), ["success", "queued", "generating"]);
		await rows.nth(1).locator(".execution-disclosure").click();
		const third = rows.nth(2).locator(".execution-disclosure");
		await third.click();
		await third.click();
		assert.equal(await third.getAttribute("aria-expanded"), "false");
	} finally {
		ready.resolve();
	}
	await wire.wait(() => wire.activity.events.some(e => e.name === "session_settled") && !wire.state.isStreaming, "settled reused IDs");
	await page.locator(".msg-assistant .msg-text").filter({ hasText: end }).waitFor();
	assert.equal(await rows.count(), 3, "the manually opened call keeps its group visible");
	assert.equal(await rows.nth(1).locator(".execution-disclosure").getAttribute("aria-expanded"), "true");
	assert.equal(await rows.nth(2).locator(".execution-disclosure").getAttribute("aria-expanded"), "false", "manual collapse survives ID repair and failure");

	async function verify(page) {
		await page.locator(".msg-assistant .msg-text").filter({ hasText: end }).waitFor();
		await expandWork(page);
		const commands = page.locator(".execution-tool[data-tool-name=bash]");
		const ids = await commands.evaluateAll(nodes => nodes.map(row => row.dataset.toolCallId));
		assert.equal(new Set(ids).size, 3, "native dispatch repaired the provider IDs");
		assert.deepEqual(await commands.evaluateAll(nodes => nodes.map(row => row.dataset.toolState)), ["success", "success", "failed"]);
		for (const [i, expected] of outputs.entries()) {
			const row = commands.nth(i);
			const button = row.locator(".execution-disclosure");
			if (await button.getAttribute("aria-expanded") === "false") await button.click();
			const body = await row.locator(".execution-output").innerText();
			assert.deepEqual(outputs.filter(line => body.includes(line)), [expected]);
			assert.deepEqual(await row.locator(".execution-exit").allTextContents(), i === 2 ? ["exit 7"] : []);
		}
	}
	await verify(page);
	const count = c.requests.length;
	const restored = await c.restart();
	await restored.wait(() => restored.id === wire.id && restored.messages.length === wire.messages.length, "restore repaired IDs");
	await verify(c.browser.page);
	assert.equal(c.requests.length, count);
	c.evidence.push("repeated provider IDs within and across messages, manual choices during native ID repair, independent outputs and exit codes after restart");
}, { browser: true });
