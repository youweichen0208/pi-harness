import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { call, expectToolSequence, includes, nonce, read } from "./omp-case-utils.mjs";
import { finalText, resultFor, textOf } from "./omp-workbench.mjs";

async function goal(c, createInBrowser) {
	const verify = expectToolSequence(c, "read", "todo", "goal");
	const code = nonce();
	const content = "Read goal.txt for the verification code";
	const objective = content + '. Use exactly these three calls, once each in order. ' +
		'1. read {"path":"goal.txt"}. 2. todo {"op":"done","phase":"Audit"}. 3. goal {"op":"complete"}. ' +
		'After the successful goal call, reply immediately with only the code from step 1. No other tools or goals.';
	await writeFile(join(c.cwd, "goal.txt"), code);
	const started = Promise.withResolvers();
	c.reply = async (_, n) => {
		await started.promise;
		return [read("goal.txt"), call("todo", { op: "done", phase: "Audit" }), call("goal", { op: "complete" }), code][n - 1];
	};
	const wire = await c.start({ settings: { goal: { continuationModes: ["rpc"] } } });
	const conversationId = wire.id, tokenBudget = 80000;
	if (createInBrowser) await createInBrowser(wire, { content, objective, tokenBudget });
	else {
		wire.send({ type: "omp_set_todos", conversationId, phases: [{ name: "Audit", tasks: [{ content, status: "in_progress" }] }] });
		await wire.wait(() => wire.activity.todos.some(t => t.text === content && t.status === "in_progress"), "initial todo");
		wire.send({ type: "omp_goal", conversationId, op: "create", objective, tokenBudget });
	}
	const observed = predicate => wire.events.some(e => e.state?.omp?.activity && predicate(e.state.omp.activity));
	try {
		await wire.wait(() => observed(a => a.goal?.status === "active" && a.goal.objective === objective), "goal creation");
	} finally { started.resolve(); }
	await wire.wait(() => !wire.state.isStreaming && !wire.activity.pending && (wire.activity.goal === null || wire.activity.goal?.status === "complete") &&
		wire.activity.events.some(e => e.name === "session_settled") && wire.messages.some(m => m.role === "assistant"), "autonomous goal completion");
	verify();
	includes(finalText(wire.messages), code);
	resultFor(wire.messages, "read", { contains: code, requests: c.requests });
	resultFor(wire.messages, "todo", { requests: c.requests });
	// The RPC controller exits goal mode and clears the active slot on completion.
	resultFor(wire.messages, "goal", { contains: "Status: complete", requests: c.requests });
	assert(observed(a => a.todos.some(t => t.status === "completed" && t.text === content)), "Missing completed todo");
	assert(observed(a => a.events.some(e => e.name === "goal_updated")), "Missing goal update");
	assert(!wire.sent.some(m => m.type === "prompt"));
	if (createInBrowser) await c.browser.page.locator(".msg-assistant .msg-text").filter({ hasText: code }).last().waitFor();
	c.evidence.push("active goal triggered work without a prompt, todo and goal completed");
}

async function tree(c) {
	const fact = nonce(), forkOnly = nonce();
	c.reply = (_, n) => n === 2 ? forkOnly : fact;
	let wire = await c.start();
	const id = wire.id;
	const echo = value => wire.turn("This is a plain text echo test. No tools, files, commands or external memory. Return only this exact string: " + value);
	assert.equal((await echo(fact)).trim(), fact, "Parent did not echo its unique text");
	assert.equal(c.tools.size, 0, "Parent used a tool in a conversation-only test");
	const original = wire.sent.find(m => m.type === "prompt");
	const treeId = randomUUID();
	wire.send({ type: "tree_get", conversationId: id, reqId: treeId, filter: "all" });
	const tree = await wire.wait(() => wire.events.find(e => e.type === "tree" && e.reqId === treeId), "native tree");
	const node = tree.nodes.find(n => n.kind === "assistant" && n.onActivePath);
	assert(node, "Missing parent answer in the active branch");
	const reqId = randomUUID();
	wire.send({ type: "session_fork", position: "at", conversationId: id, reqId, entryId: node.id });
	const result = await wire.wait(() => wire.events.find(e => e.type === "tree_navigate_result" && e.reqId === reqId), "native fork");
	assert.equal(result.status, "ok");
	await wire.wait(() => wire.id !== id && wire.state.omp.ready && wire.messages.some(m => textOf(m).includes(fact)), "fork with parent history");
	assert.equal((await echo(forkOnly)).trim(), forkOnly, "Fork did not echo its unique text");
	assert.equal(c.tools.size, 0, "Fork used a tool in a conversation-only test");
	const parentOnly = () => {
		assert(wire.messages.some(m => m.role === "assistant" && textOf(m).includes(fact)), "Parent history missing");
		assert(!JSON.stringify(wire.messages).includes(forkOnly), "Fork leaked into parent");
	};
	wire.send({ type: "switch_conversation", id });
	await wire.wait(() => wire.id === id && wire.state.omp.ready, "return to parent");
	parentOnly();
	c.evidence.push("native fork at answer, isolated branch");
	const count = c.requests.length;
	wire = await c.restart();
	assert.equal(wire.id, id, "Wrong conversation after restart");
	parentOnly();
	for (const msg of [{ type: "query_prompt_receipt", requestId: original.requestId }, original]) {
		const start = wire.events.length;
		wire.send(msg);
		await wire.wait(() => wire.events.slice(start).some(e => e.type === "prompt_result" && e.requestId === original.requestId &&
			e.receipt === "accepted" && e.conversationId === id), "persisted acceptance of original submission");
	}
	const answer = await wire.turn("Return only the exact string you echoed earlier in this conversation. Do not use tools.");
	assert.equal(answer.trim(), fact, "Restored conversation did not recall the original text");
	assert.equal(c.tools.size, 0, "Restored conversation used a tool to recall text");
	assert.equal(c.requests.length, count + 1, "Unexpected submission after reconnect");
	assert(!JSON.stringify(c.requests.at(-1)).includes(forkOnly), "Branch content reached parent provider");
	assert.equal(wire.messages.filter(m => m.role === "user" && textOf(m).includes(fact)).length, 1);
	c.evidence.push("server restart, saved receipt, duplicate suppressed, original fact retained");
}

async function summarize(c) {
	const handoff = c.name === "handoff", code = nonce();
	c.reply = (_, n) => n === 1 ? "Acknowledged" : n === 2 ? "## Goal\nPreserve the verification code.\n\n## Critical Context\nThe verification code to preserve is " + code + "." : code;
	const wire = await c.start({ settings: { compaction: { methodOrder: ["soft"], keepRecentTokens: 32 } } });
	const id = wire.id, file = wire.state.sessionFile;
	await wire.turn("Remember the exact verification code " + code + ". Only this code is important for the next turn. " +
		"Reply only Acknowledged. Ignore the following placeholder text.\n" + "sample ".repeat(800));
	if (handoff) {
		// OMP v19.5.1 rejects a Handoff without a standalone ## Goal line.
		const reportLimit = () => {
			const request = c.requests.at(-1);
			if (Number.isInteger(request?.max_tokens))
				c.evidence.push("handoff request max_tokens " + request.max_tokens + (request.thinking ? ", thinking supplied" : ", no thinking parameter"));
		};
		try {
			await wire.submit("/handoff Begin with exactly ## Goal on a line of its own, then a newline. Preserve the exact verification code for the next turn. No code fences.");
			await wire.wait(() => !wire.activity.compacting && wire.activity.events.some(e => e.name === "manual_compaction_end"), "native handoff end");
			if (wire.events.some(e => e.type === "notice" && /^Handoff failed:/i.test(e.text))) throw Error("Native handoff failed");
		} catch (error) {
			reportLimit();
			const notice = await wire.wait(() => wire.events.findLast(e => e.type === "notice" && (e.level === "error" || /^Handoff failed:/i.test(e.text))),
				"native handoff rejection", 1200).catch(() => undefined);
			const reason = ["invalid document", "no content", "timed out", "cancelled"].find(s => notice?.text?.toLowerCase().includes(s));
			c.evidence.push("native handoff failure: " + (reason ?? "unspecified") +
				(c.requests.at(-1)?.thinking ? " with thinking parameter" : " without thinking parameter"));
			throw error;
		}
		reportLimit();
	} else wire.action("compact");
	await wire.wait(() => !wire.activity.compacting && wire.activity.events.some(e => e.name === "manual_compaction_end"), "manual compaction end");
	const entries = (await readFile(file, "utf8")).trim().split("\n").map(line => JSON.parse(line));
	const entry = entries.findLast(e => e.type === "compaction");
	assert(entry?.summary?.includes(code), "Missing fact in persisted compaction");
	assert.equal(entry.method, c.name === "compact" ? "soft" : "handoff");
	assert.equal(wire.id, id);
	assert.equal(wire.state.sessionFile, file);
	c.evidence.push(entry.method + " summary persisted in original session");
	const at = c.requests.length;
	const response = await wire.turn("Return only the verification code we agreed to preserve. Do not use any tools.");
	const next = JSON.stringify(c.requests[at].messages);
	assert(next.includes(code) && !next.includes("sample ".repeat(300)), "Provider did not receive the summarized context");
	includes(response, code);
	c.evidence.push("new request used compressed context and recovered the fact");
}

// Hold a real tool open so queue admission and recall never race the provider's
// network latency. The extension cannot complete a turn on the model's behalf.
async function queueGate(c) {
	const marker = join(c.cwd, "queue-events");
	const dir = join(c.profile, "extensions");
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "gate.ts"), `import { appendFileSync } from "node:fs";
export default function(pi) {
	pi.registerTool({ name: "queue_gate", label: "Wait", description: "Wait for the operator",
		loadMode: "essential", parameters: pi.zod.object({}),
		async execute(_id, _args, signal) {
			const mark = text => appendFileSync(${JSON.stringify(marker)}, text);
			mark("start");
			return new Promise((_, reject) => {
				const timer = setTimeout(() => reject(Error("No operator interrupt")), 65000);
				signal.addEventListener("abort", () => {
					clearTimeout(timer);
					mark("-abort");
					reject(signal.reason);
				}, { once: true });
			});
		}
	});
}`);
	return marker;
}

async function queue(c) {
	const marker = await queueGate(c);
	const promote = "promote-" + nonce();
	const code = nonce(), steer = "steer-" + nonce(), follow = "follow-" + nonce(), remove = "remove-" + nonce();
	c.reply = (_, n) => n === 1 ? call("queue_gate", {}) : code;
	const wire = await c.start();
	const conversationId = wire.id;
	wire.send({ type: "set_run_settings", conversationId, interruptMode: "wait" });
	await wire.wait(() => wire.state.runSettings.interruptMode === "wait", "deferred interrupt mode");
	await wire.submit("Call queue_gate exactly once and wait for the operator. No other tools.");
	await wire.wait(() => wire.state.isStreaming && wire.activity.events.some(e => e.name === "tool_execution_start"), "active tool");
	await wire.submit(follow, { queue: true });
	await wire.submit(remove, { queue: true });
	await wire.submit(steer);
	await wire.submit(promote, { queue: true });
	const queued = () => wire.state.queue;
	await wire.wait(() => queued().steering.includes(steer) && queued().followUp.includes(follow) && queued().followUp.includes(remove), "both native queues");
	wire.send({ type: "promote_queued_message", conversationId, message: promote });
	await wire.wait(() => queued().steering.includes(promote) && !queued().followUp.includes(promote), "follow-up promotion");
	wire.send({ type: "remove_queued_message", conversationId, queue: "followUp", message: remove });
	await wire.wait(() => !queued().followUp.includes(remove) && queued().followUp.includes(follow), "single withdrawal");
	c.evidence.push("both queues admitted, promotion and withdrawal");
	const requestId = randomUUID();
	wire.send({ type: "recall_queue", conversationId, requestId });
	const recalled = await wire.wait(() => wire.events.find(e => e.type === "queue_recalled" && e.requestId === requestId), "abort and restore");
	assert.equal(recalled.text, [steer, promote, follow].join("\n\n"));
	wire.send({ type: "queue_recall_ack", conversationId, requestId });
	await wire.wait(() => !wire.state.isStreaming && !wire.activity.pending && !queued().steering.length && !queued().followUp.length &&
		wire.activity.events.some(e => e.name === "session_settled"), "aborted turn settled");
	assert.equal(await readFile(marker, "utf8"), "start-abort", "Expected one tool launch and one native abort");
	includes(await wire.turn("The exercise is over. No more tools. Respond with just " + code), code);
	for (const text of [steer, promote, follow, remove]) assert(!JSON.stringify(c.requests).includes(text), "Withdrawn input reached provider");
	assert.equal(c.requests.length, 2, "Unexpected replay after interrupt");
	c.evidence.push("native abort observed, recalled input never delivered, next prompt ran once");
}

// Additional opt-in probes for the native controls. Keep the approved
// nineteen-scenario suite and its global request ceiling unchanged.
async function operator(c) {
	const marker = await queueGate(c), secret = nonce(), shared = nonce(), first = nonce();
	await writeFile(join(c.cwd, "private.cjs"), "console.log('" + secret + "')");
	await writeFile(join(c.cwd, "shared.cjs"), "console.log('" + shared + "')");
	c.reply = (_, n) => [call("queue_gate", {}), first, shared][n - 1];
	const wire = await c.start();
	for (const [file, omit, code] of [["private", true, secret], ["shared", false, shared]]) {
		const command = "node " + file + ".cjs";
		await wire.submit(command, { operation: "bash", excludeFromContext: omit });
		await wire.wait(() => wire.messages.some(m => m.role === "bashExecution" && m.content[0].output.includes(code) &&
			!!m.content[0].excludeFromContext === omit), "native shell output");
	}
	assert.equal(c.requests.length, 0);
	await wire.submit("Call queue_gate exactly once and wait for the operator. Do not use any other tool.");
	await wire.wait(() => wire.state.isStreaming && wire.events.some(e => e.type === "tool_status" && e.running && e.toolName === "queue_gate"), "active operator gate");
	const replace = await wire.submit("Cancel the wait permanently. There is a two-turn verification. On THIS turn output only " + first +
		". When I tell you to continue, output only the 16-character code from the earlier shared.cjs command output. Use no tools for either response.", { operation: "abort_and_prompt" });
	const settled = code => wire.wait(() => !wire.state.isStreaming && !wire.activity.pending &&
		wire.activity.events.some(e => e.name === "session_settled") && textOf(wire.messages.findLast(m => m.role === "assistant")).includes(code), "complete operator answer");
	await settled(first);
	assert.equal(await readFile(marker, "utf8"), "start-abort", "Gate was not interrupted exactly once");
	assert.equal(wire.messages.filter(m => m.role === "user" && textOf(m).includes(first)).length, 1);
	const receipt = await wire.request(replace, m => m.type === "prompt_result" && m.requestId === replace.requestId);
	assert.equal(receipt.receipt, "accepted");
	assert.equal(c.requests.length, 2);
	c.evidence.push("direct Bash results in the transcript, atomic interruption with duplicate suppression");
	const settledAt = wire.activity.events.findLast(event => event.name === "session_settled")?.at;
	assert(wire.state.omp.continueShortcuts.includes("."));
	await wire.submit(".", { operation: "resume" });
	await settled(shared);
	includes(finalText(wire.messages), shared);
	assert.equal(c.requests.length, 3);
	assert(wire.activity.events.some(event => event.name === "session_settled" && event.at > settledAt), "Resume did not settle independently");
	assert(!wire.messages.some(m => m.role === "user" && textOf(m).trim() === "."));
	for (const payload of c.requests) {
		const input = JSON.stringify(payload.messages);
		assert(input.includes(shared) && !input.includes(secret), "Bash context selection did not reach the provider");
	}
	c.evidence.push("explicit resume, no literal dot, shared code recalled and excluded output absent from every request");
}

async function topics(c) {
	const code = nonce(), marker = nonce();
	const question = "Remember the topic code " + code + ". Reply only with " + marker + ".";
	c.reply = (_, n) => n === 1 ? marker : "<inject>Verify " + code + "</inject>";
	const wire = await c.start();
	wire.action("btw", { text: question });
	const topic = await wire.wait(() => wire.activity.questions.find(q => q.status === "complete" && q.answer.includes(marker)), "side answer");
	wire.action("btw", { id: topic.id, inject: true, text: "Draft the instruction Verify followed by a space and the original topic code. Use one closed <inject> block. Do not run tools." });
	const latest = await wire.wait(() => wire.activity.questions.find(q => q.status === "complete" && q.turnCount === 2), "draft completion");
	assert.equal(latest.id, topic.id);
	assert.equal(latest.inject, "Verify " + code, "Missing native draft");
	assert.equal(c.requests.length, 2);
	const second = JSON.stringify(c.requests[1].messages);
	assert(second.includes(marker) && second.includes(code), "Second turn lacks side history");
	const { records } = await wire.request({ type: "omp_activity", action: "btw_history", conversationId: wire.id }, e => e.type === "omp_btw_history");
	assert.equal(records.length, 1);
	assert.equal(records[0].turns.length, 2);
	assert.equal(records[0].turns[1].inject, latest.inject);
	assert(!JSON.stringify(wire.messages).includes(code));
	assert(!wire.sent.some(m => m.type === "prompt"));
	c.evidence.push("two real side turns, prior answer available, exact draft in history with no main submission");
}

export const sessionCases = { goal, tree, queue, compact: summarize, handoff: summarize, operator, topics };
