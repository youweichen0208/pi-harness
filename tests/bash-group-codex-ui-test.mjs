/** Native timeline regression. Exercise the application with browser-protocol
 * snapshots and tool statuses, without starting a model request. */
import assert from "node:assert/strict";
import { captureClipboard, expandWork, jumpToTool, openTool } from "./lib/chat-actions.mjs";
import { withSnapshotBrowser } from "./lib/omp-snapshot-browser.mjs";

const user = id => ({ id, role: "user", content: [{ type: "text", text: "Check " + id }] });
const assistant = (id, ...content) => ({ id, role: "assistant", content });
const bash = (id, command, description) => ({ type: "toolCall", id, name: "bash", argumentsText: JSON.stringify({ command, description }) });
const result = (call, text = "ok\n", details) => ({
	id: "r-" + call.id, role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text }], details,
});
const batch = calls => calls.flatMap(call => [assistant("a-" + call.id, call), result(call)]);
const animation = el => el.evaluate(node => getComputedStyle(node).animationName);
const color = el => el.evaluate(node => getComputedStyle(node).color);
const opened = el => el.getAttribute("aria-expanded");
const noOverflow = async page => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));

await withSnapshotBrowser([["darwin", 1440, "zh"], ["web", 390, "en", "graphite"]], async ({ page, snapshot, emit, base, lang, width }) => {
	const clipboard = await captureClipboard(page);
	const row = id => page.locator('.execution-tool[data-tool-call-id="' + id + '"]');
	const control = id => row(id).locator(".execution-disclosure");
	const group = key => page.locator('.execution[data-work="' + key + '"]');
	const state = (id, value) => row(id).and(page.locator('[data-tool-state="' + value + '"]')).waitFor();
	const status = (toolCallId, running) => emit({
		type: "tool_status", toolCallId, running, conversationId: base.conversationId, toolName: "bash",
		isError: false, ...(!running && { durationMs: 1200, exitCode: 0 }),
	});
	const reads = ["one", "two", "three"].map(id => ({
		id, type: "toolCall", name: "read", argumentsText: JSON.stringify({ path: "/workspace/" + id + ".ts" }),
	}));
	const readTranscript = [user("files"), assistant("read", ...reads), ...reads.map(call => ({ ...result(call), durationMs: 49 }))];
	snapshot({ messages: readTranscript });
	const readSummary = group("tool:read:one").locator(".execution-summary");
	await readSummary.waitFor();
	assert.equal(await readSummary.innerText(), "Explored files");
	await readSummary.press("Enter");
	assert.equal(await page.locator(".execution-tool[data-tool-name=read]").count(), 3);
	await readSummary.press("Space");
	snapshot({ messages: [user("empty")] });
	await readSummary.waitFor({ state: "detached" });
	snapshot({ messages: readTranscript });
	assert.equal(await opened(readSummary), "false");
	readTranscript.at(-1).isError = true;
	snapshot({ messages: readTranscript });
	await state("three", "failed");
	await row("three").locator(".execution-details").waitFor();
	assert.equal(await opened(readSummary), "false", "the failed read stands apart from the folded successes");
	await control("three").click();
	snapshot({ messages: readTranscript });
	assert.equal(await opened(control("three")), "false", "a repeated error snapshot respects the disclosure choice");

	const described = Array.from({ length: 5 }, (_, i) => bash("d" + i, "echo " + i, "验证步骤 " + i));
	snapshot({ messages: [user("described"), ...batch(described)] });
	await group("tool:a-d0:d0").locator(".execution-summary").press("Enter");
	assert.deepEqual(await page.locator(".execution-subject").allTextContents(), described.map((_, i) => "验证步骤 " + i));
	await control("d0").press("Space");
	assert.equal(await row("d0").locator(".execution-input code").textContent(), "echo 0");
	await row("d0").locator(".execution-input .copy-btn").click();
	assert.equal(await clipboard(), "echo 0");

	const longCommand = "cat /repo/src/app.ts && " + "echo example && ".repeat(12) + "echo final";
	const commands = [bash("p0", "cd '" + base.cwd + "' && ls -la"), bash("p1", "git status"), bash("p2", "rg -n todo src"), bash("p3", longCommand)];
	const messages = [user("commands"), ...batch(commands)];
	snapshot({ messages });
	const pure = group("tool:a-p0:p0");
	const summary = pure.locator(".execution-summary");
	await summary.waitFor();
	assert.equal(await summary.innerText(), "Ran commands");
	assert.equal(await opened(summary), "false");
	assert.equal(await pure.locator(".execution-tool").count(), 0);
	const arrow = summary.locator(".execution-chevron");
	const persistent = await arrow.elementHandle();
	assert.deepEqual(await arrow.evaluate(el => {
		const css = getComputedStyle(el);
		return [css.width, css.height, css.borderTopWidth, css.backgroundColor];
	}), ["14px", "14px", "0px", "rgba(0, 0, 0, 0)"]);
	assert.equal(await animation(summary), "none");
	assert.equal(await summary.evaluate(el => getComputedStyle(el).backgroundImage), "none");
	snapshot({ messages, isStreaming: true, streamingMessage: assistant("answer", { type: "text", text: "这个" }) });
	await page.locator(".msg-text").filter({ hasText: "这个" }).waitFor();
	assert.equal(await animation(summary), "none");
	assert.equal(await opened(summary), "false");
	snapshot({ messages });
	await summary.press("Enter");
	assert(await persistent.evaluate(el => el.isConnected), "same disclosure through streaming and settlement");
	assert.equal(await opened(summary), "true");
	assert.equal(await pure.locator(".execution-tool[data-tool-state=success]").count(), 4);
	assert.equal(await pure.locator(".execution-status,.execution-time,.execution-details").count(), 0);
	const labels = pure.locator(".execution-command");
	const captions = await labels.allTextContents();
	assert.deepEqual(captions.slice(0, 3), ["ls -la", "git status", "rg -n todo src"]);
	assert(captions[3].length < longCommand.length && captions[3].endsWith("echo final"));
	assert.equal(await labels.last().getAttribute("title"), longCommand);
	assert.deepEqual(await labels.evaluateAll(nodes => nodes.map(el => getComputedStyle(el).animationName)), commands.map(() => "none"));
	const font = await labels.first().evaluate(el => {
		const css = getComputedStyle(el);
		return [css.fontFamily, css.fontWeight, css.fontSize, css.whiteSpace, css.textOverflow];
	});
	assert.match(font[0], /JetBrains Mono/);
	assert.deepEqual(font.slice(1), ["400", "12.5px", "nowrap", "ellipsis"]);
	await page.mouse.move(0, 0);
	const normal = await color(control("p2"));
	await control("p2").hover();
	assert.notEqual(await color(control("p2")), normal, "hover darkens the action");
	const alignment = await pure.locator(".execution-verb").evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().left));
	assert(alignment.every(x => Math.abs(x - alignment[0]) < 1));
	await noOverflow(page);
	const card = await openTool(page, "p2");
	assert.equal(await card.locator(".execution-input code").textContent(), "rg -n todo src");
	assert.equal(await card.locator(".bash-output-raw").textContent(), "ok");
	assert.equal(await card.locator(".execution-controls .copy-btn").count(), 1);
	const wrap = card.locator(".execution-wrap");
	assert.equal(await wrap.getAttribute("aria-pressed"), "false");
	await wrap.click();
	assert.equal(await wrap.getAttribute("aria-pressed"), "true");
	await summary.click();
	assert.equal(await labels.count(), 0);
	await summary.press("Space");
	assert.equal(await opened(control("p2")), "true");
	await summary.press("Space");
	const first = await jumpToTool(page, "a-p0", "p0");
	await first.locator(".execution-details").waitFor();
	assert.equal(await first.locator(".execution-input code").textContent(), JSON.parse(commands[0].argumentsText).command);
	assert.equal(await opened(summary), "true");

	// Elapsed thought time is never a substitute for the whole group's duration.
	const mixed = [bash("m0", "echo a"), bash("m1", "echo b")];
	const thought = { type: "thinking", thinking: "Plan", durationMs: 2000 };
	snapshot({ messages: [user("mix"), assistant("mixed", thought, ...mixed), ...mixed.map(c => result(c))] });
	const mixedSummary = group("thought:mixed:0").locator(".execution-summary");
	assert.equal(await mixedSummary.innerText(), "Ran commands");
	await mixedSummary.click();
	const thoughtRow = page.locator(".execution-thinking");
	assert.equal(await thoughtRow.locator(".execution-time").innerText(), "2s");
	assert.equal(await thoughtRow.locator(".execution-snippet").count(), 0);
	await thoughtRow.locator("button").press("Enter");
	assert.equal(await thoughtRow.locator(".execution-reasoning").textContent(), "Plan");

	const single = bash("single", "echo single");
	snapshot({ messages: [user("single-turn"), assistant("single-call", single), result(single)] });
	await state("single", "success");
	assert.equal(await page.locator(".execution-summary").count(), 0);
	assert.equal(await row("single").locator(".execution-command").innerText(), "echo single");
	await control("single").press("Enter");
	assert.equal(await opened(control("single")), "true");
	await control("single").press("Space");
	assert.equal(await opened(control("single")), "false");
	assert.equal(await row("single").locator(".execution-details").count(), 0);

	// A failure after a long success sequence is always visible.
	const many = Array.from({ length: 35 }, (_, i) => bash("many-" + i, "echo " + i));
	const failure = bash("failure", "false");
	snapshot({ messages: [user("many"), ...batch(many), assistant("failure-call", failure), { ...result(failure, "fixture error", { exitCode: 2 }), isError: true }] });
	await state("failure", "failed");
	assert.equal(await page.locator(".execution-tool").count(), 1);
	const failed = row("failure");
	assert.equal(await failed.locator(".execution-exit").textContent(), "exit 2");
	assert.equal(await failed.locator(".execution-output .bash-output-raw").textContent(), "fixture error");
	await failed.getByRole("button", { name: lang === "zh" ? "复制报错" : "Copy error", exact: true }).click();
	assert.equal(await clipboard(), "fixture error");
	const settled = group("tool:a-many-0:many-0").locator(".execution-summary");
	await page.mouse.move(0, 0);
	const sample = await settled.screenshot();
	await page.waitForTimeout(150);
	assert(sample.equals(await settled.screenshot()), "settled text has no ongoing movement");

	// Active work is direct, older completed groups stay quiet. The tool
	// and thinking block have independent identities and status updates.
	const done = bash("done", "echo done");
	const live = bash("live", "sleep 5");
	const current = [user("next"), ...batch(commands), assistant("next-section", { type: "text", text: "运行检查" }), assistant("a-done", done), result(done)];
	const liveThought = { type: "thinking", thinking: "Internal text", displaySummary: "Check the current state." };
	const active = assistant("a-live", live, liveThought);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	snapshot({ messages: current, isStreaming: true, streamingMessage: active });
	await state("live", "queued");
	assert.equal(await row("live").locator(".execution-verb").innerText(), "Run");
	assert.equal(await animation(summary), "none");
	assert.equal(await group("tool:a-done:done").locator(".execution-summary").count(), 0);
	assert.equal(await animation(row("done").locator(".execution-verb")), "none");
	assert.match(await row("live").innerText(), /等待运行|Queued/i);
	status("live", true);
	await state("live", "running");
	const liveVerb = row("live").locator(".execution-verb");
	assert.equal(await liveVerb.innerText(), "Running");
	assert.equal(await animation(liveVerb), "work-breathe");
	assert.equal(await row("live").locator(".execution-status").count(), 0);
	closeEnough(await row("done").locator(".execution-command").boundingBox(), await row("live").locator(".execution-command").boundingBox());
	const thinking = page.locator(".execution-thinking[data-live]");
	// With motion enabled the first frame is only a prefix of the summary.
	await thinking.locator(".execution-snippet").filter({ hasText: liveThought.displaySummary }).waitFor({ timeout: 1500 });
	assert.equal(await thinking.locator(".execution-snippet").textContent(), liveThought.displaySummary);
	assert.doesNotMatch(await page.locator(".messages").textContent(), /Internal text/);
	await thinking.locator("button").click();
	assert.equal(await opened(thinking.locator("button")), "true");
	assert.equal(await thinking.locator(".execution-reasoning").textContent(), liveThought.displaySummary);
	assert.equal(await thinking.locator(".execution-snippet").count(), 0);
	await page.emulateMedia({ reducedMotion: "reduce" });
	assert.equal(await animation(liveVerb), "none");
	status("live", false);
	await state("live", "finished");
	assert.match(await row("live").innerText(), /等待结果|Waiting for result/);
	assert.equal(await animation(liveVerb), "none");
	snapshot({ messages: [...current, active, result(live)], isStreaming: false });
	await state("live", "success");
	assert.equal(await page.locator('.execution-tool[data-tool-call-id="live"]').count(), 1);
	assert.equal(await page.locator(".execution-reasoning").textContent(), liveThought.displaySummary);
	assert.equal(await page.locator(".execution-thinking[data-live]").count(), 0);

	// A new request can reuse a provider-generated ID. Search, manual
	// expansion, live events and jump targets must each remain independent.
	const earlier = bash("live", "echo previous");
	const previous = [...current, active, { ...result(live, "first-terminal-log"), id: "result-first" }];
	const again = [...previous, user("reuse"), assistant("a-reuse", earlier)];
	const old = page.locator('.execution-tool[data-msg-id="a-live"]');
	const fresh = page.locator('.execution-tool[data-msg-id="a-reuse"]');
	snapshot({ messages: again, isStreaming: true });
	await fresh.and(page.locator("[data-tool-state=queued]")).waitFor();
	assert.equal(await fresh.locator(".execution-time,.execution-exit,.execution-details").count(), 0);
	status("live", true);
	await fresh.and(page.locator("[data-tool-state=running]")).waitFor();
	emit({ type: "tool_delta", conversationId: base.conversationId, toolCallId: "live", toolName: "bash", delta: "second-live-log" });
	snapshot({ messages: again, isStreaming: true });
	await fresh.locator(".execution-ticker").filter({ hasText: "second-live-log" }).waitFor();
	const both = [...again, { ...result(earlier, "second-terminal-log"), id: "result-again" }];
	snapshot({ messages: both });
	await fresh.and(page.locator("[data-tool-state=success]")).waitFor();
	await page.keyboard.press("ControlOrMeta+f");
	await page.locator(".search-input").fill("first-terminal-log");
	await old.locator(".execution-output").filter({ hasText: "first-terminal-log" }).waitFor();
	assert.equal(await fresh.locator(".execution-details").count(), 0);
	await page.keyboard.press("Escape");
	await jumpToTool(page, "a-reuse", "live");
	await fresh.locator(".execution-output").filter({ hasText: "second-terminal-log" }).waitFor();
	assert.equal(await old.locator(".execution-details").count(), 0);

	// Some providers allocate call IDs afresh for every assistant message,
	// including successive batches in the very same user turn.
	const firstRun = bash("repeat", "echo one"), secondRun = bash("repeat", "echo two");
	const firstBatch = [user("same-turn"), assistant("batch1", firstRun)];
	const firstRow = page.locator('.execution-tool[data-msg-id="batch1"]');
	const secondRow = page.locator('.execution-tool[data-msg-id="batch2"]');
	snapshot({ messages: firstBatch, isStreaming: true });
	status("repeat", true);
	status("repeat", false);
	await firstRow.and(page.locator("[data-tool-state=finished]")).waitFor();
	const firstResult = [...firstBatch, { ...result(firstRun, "only-first"), id: "output1", durationMs: 2300 }];
	snapshot({ messages: firstResult, isStreaming: true });
	await firstRow.and(page.locator("[data-tool-state=success]")).waitFor();
	await firstRow.locator(".execution-disclosure").click();
	await firstRow.locator(".execution-output").filter({ hasText: "only-first" }).waitFor();
	emit({ type: "message_delta", messageId: "batch2", conversationId: base.conversationId, usage: null,
		assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, toolCall: { ...secondRun, generating: true } } });
	await secondRow.waitFor();
	assert.equal(await secondRow.getAttribute("data-tool-state"), "generating");
	const nextBatch = [...firstResult, assistant("batch2", secondRun)];
	snapshot({ messages: nextBatch, isStreaming: true });
	await secondRow.and(page.locator("[data-tool-state=queued]")).waitFor();
	assert.equal(await secondRow.locator(".execution-time,.execution-exit,.execution-details").count(), 0);
	status("repeat", true);
	emit({ type: "tool_delta", conversationId: base.conversationId, toolCallId: "repeat", toolName: "bash", delta: "only-second" });
	await secondRow.locator(".execution-ticker").filter({ hasText: "only-second" }).waitFor();
	emit({ type: "tool_status", conversationId: base.conversationId, toolCallId: "repeat", toolName: "bash",
		running: false, durationMs: 125, exitCode: 7, isError: true });
	await secondRow.and(page.locator("[data-tool-state=failed]")).waitFor();
	assert.equal(await firstRow.getAttribute("data-tool-state"), "success");
	assert.equal(await firstRow.locator(".execution-exit").count(), 0);
	assert.doesNotMatch(await firstRow.textContent(), /only-second/);
	assert.equal(await secondRow.locator(".execution-exit").textContent(), "exit 7");
	assert.equal(await secondRow.locator(".execution-time").textContent(), "125ms");
	snapshot({ messages: nextBatch, isStreaming: true, sessionId: "replacement-session" });
	await secondRow.and(page.locator("[data-tool-state=queued]")).waitFor();
	await secondRow.locator(".execution-disclosure").click();
	assert.doesNotMatch(await secondRow.textContent(), /only-second|exit 7/);

	// The provider decides what can be displayed. Never recover hidden
	// technical data from an explicitly empty or redacted summary.
	for (const redacted of [false, true]) {
		const id = redacted ? "restricted" : "empty";
		snapshot({ messages: [user(id)], isStreaming: true, streamingMessage: assistant("a-" + id, {
			type: "thinking", thinking: "npm run build", displaySummary: redacted ? "never show" : "", redacted,
		}) });
		const placeholder = page.locator('.execution-thinking[data-msg-id="a-' + id + '"]');
		await placeholder.waitFor();
		assert(await placeholder.locator("button").isDisabled());
		assert.equal(await placeholder.locator(".execution-snippet,.execution-reasoning").count(), 0);
		assert.doesNotMatch(await placeholder.textContent(), /never show|npm run build/);
		assert.equal(await page.locator(".waiting-indicator").count(), 0);
		if (redacted) assert.match(await placeholder.innerText(), /已加密思考|Encrypted thinking/);
	}

	const grep = { type: "toolCall", id: "grep", name: "grep", argumentsText: '{"pattern":"TODO","path":"src"}' };
	snapshot({ messages: [user("search"), assistant("grep-call", grep), result(grep, "src/app.ts:1:TODO\n", { matchCount: 1 })] });
	await state("grep", "success");
	assert.equal(await row("grep").locator(".execution-verb").innerText(), "Searched");
	assert.equal(await row("grep").locator(".execution-subject").innerText(), "TODO");
	assert.match(await row("grep").locator(".execution-count").innerText(), /1 处匹配|1 match/);
	assert.equal(await row("grep").locator(".execution-exit,.execution-status").count(), 0);
	await control("grep").press("Enter");
	assert.match(await row("grep").locator(".execution-output").textContent(), /src\/app.ts:1:TODO/);

	const skipped = { ...assistant("attempt", bash("never-started", "echo no")), stopReason: "aborted" };
	const stopped = bash("cancelled", "echo cancel");
	snapshot({ messages: [user("stop"), skipped, assistant("cancel", stopped), result(stopped, "cancelled", { cancelled: true })] });
	await state("never-started", "skipped");
	await state("cancelled", "cancelled");
	for (const id of ["never-started", "cancelled"]) {
		const label = row(id).locator(".execution-verb");
		await page.mouse.move(0, 0);
		const before = await color(label);
		await control(id).press("Enter");
		assert.equal(await opened(control(id)), "true");
		assert.equal(await color(label), before);
		assert.equal(await animation(label), "none");
	}
	snapshot({ messages });
	await summary.waitFor();
	await expandWork(page);
	for (const size of [width, 900, 390, 320]) {
		await page.setViewportSize({ width: size, height: 900 });
		await noOverflow(page);
		assert.equal(await pure.locator(".execution-tool").count(), 4);
		assert.equal(await pure.locator(".execution-tool[data-live]").count(), 0);
	}
});
function closeEnough(one, two) {
	assert(Math.abs(one.x - two.x) < 40, "the only offset between commands is the different action label");
}
console.log("PASS disclosure persistence, commands, live and historical thoughts, failures, search, interruption, keyboard, locales and widths");
