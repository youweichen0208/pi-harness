// Native operator actions must preserve prompt ownership and receipt semantics.
// No provider is contacted. OMP, its shell, the server and durable store are real.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";
import { nonce } from "./lib/omp-case-utils.mjs";
import { textOf } from "./lib/omp-workbench.mjs";

function request(wire, operation, text, extra) {
	const { cwd, conversationId, sessionId } = wire.state;
	return { type: "prompt", operation, requestId: randomUUID(), target: { cwd, conversationId, sessionId }, text, ...extra };
}
async function expectReceipt(wire, msg, expected) {
	const result = await wire.request(msg, e => e.type === "prompt_result" && e.requestId === msg.requestId);
	assert.equal(result.receipt, expected, msg.operation);
	assert.equal(result.ok, expected === "accepted");
	return result;
}

await offlineCase("native-input", async c => {
	const held = Promise.withResolvers();
	const fact = nonce(), resumed = nonce(), replaced = nonce(), replacement = "Replace with " + nonce();
	const publicValue = nonce(), privateValue = nonce();
	c.reply = (body, n) => {
		const raw = JSON.stringify(body.messages);
		assert(!raw.includes(privateValue), "Excluded Bash output reached the model");
		if (n === 1) {
			assert(raw.includes(publicValue), "Shared Bash output missing from context");
			return fact;
		}
		if (n === 2) { assert(raw.includes(fact)); return resumed; }
		if (n === 3) return held.promise;
		assert.equal(n, 4);
		assert.equal(raw.split(replacement).length, 2);
		return replaced;
	};
	let wire = await c.start({ settings: { input: { continueShortcuts: ["."] } } });
	assert.deepEqual(wire.state.omp.continueShortcuts, ["."]);
	const rejected = (op, text, extra) => expectReceipt(wire, request(wire, op, text, extra), "rejected");
	await rejected("resume", "");
	await rejected("resume", "c");
	await rejected("abort_and_prompt", "Cannot replace an idle request");
	await rejected("bash", "echo not-run", { target: undefined });
	await rejected("bash", "echo not-run", { excludeFromContext: null });
	await rejected("bash", "echo not-run", { queue: true });
	await rejected("bash", "echo not-run", { target: { cwd: c.cwd, sessionId: wire.id, conversationId: randomUUID() } });
	await rejected("unknown", "not a prompt");
	assert.equal(c.requests.length, 0);

	const append = request(wire, "bash", "printf '" + privateValue + "' | tee -a proof.log", { excludeFromContext: true });
	const receipt = await expectReceipt(wire, append, "accepted");
	assert(receipt.commandExecuted);
	await expectReceipt(wire, append, "accepted");
	await expectReceipt(wire, { ...append, excludeFromContext: false }, "conflict");
	await expectReceipt(wire, { ...append, operation: undefined }, "conflict");
	assert.equal(await readFile(join(c.cwd, "proof.log"), "utf8"), privateValue);
	const shell = () => wire.messages.filter(m => m.role === "bashExecution").map(m => m.content[0]);
	await wire.wait(() => shell().some(b => b.output.includes(privateValue)), "private Bash result in transcript");
	assert.equal(shell()[0].excludeFromContext, true);
	await wire.submit("printf '" + publicValue + "'", { operation: "bash", excludeFromContext: false });
	await wire.wait(() => shell().some(b => b.output.includes(publicValue)), "shared Bash result");
	const long = request(wire, "bash", "sleep 45");
	wire.send(long);
	await wire.wait(() => wire.state.omp.bashRunning, "running Bash");
	await expectReceipt(wire, long, "processing");
	await rejected("bash", "echo concurrent");
	wire.action("abort_bash");
	await wire.wait(() => !wire.state.omp.bashRunning && shell().some(b => b.cancelled), "native Bash cancellation");
	await expectReceipt(wire, { type: "query_prompt_receipt", requestId: long.requestId }, "accepted");
	assert.equal(c.requests.length, 0);
	c.evidence.push("direct Bash ran once, share flag, output and cancellation persisted");
	assert.equal(await wire.turn("Read the shared result."), fact);
	const finished = value => wire.wait(() => !wire.state.isStreaming && wire.messages.some(m => m.role === "assistant" && textOf(m) === value), "settled " + value);
	const continuation = await wire.submit(".", { operation: "resume" });
	await finished(resumed);
	assert(!wire.messages.some(m => m.role === "user" && textOf(m).trim() === "."));
	await expectReceipt(wire, continuation, "accepted");
	try {
		await wire.submit("Wait for replacement");
		await wire.wait(() => c.requests.length === 3 && wire.state.isStreaming, "in-flight request");
		const change = await wire.submit(replacement, { operation: "abort_and_prompt" });
		await finished(replaced);
		await expectReceipt(wire, change, "accepted");
		assert.equal(wire.messages.filter(m => m.role === "user" && textOf(m) === replacement).length, 1);
		assert(!wire.activity.pending);
	} finally { held.resolve("late reply"); }
	assert.equal(c.requests.length, 4);
	wire = await c.restart();
	await expectReceipt(wire, append, "accepted");
	await expectReceipt(wire, continuation, "accepted");
	assert.equal(await readFile(join(c.cwd, "proof.log"), "utf8"), privateValue);
	assert.equal(c.requests.length, 4);
	c.evidence.push("resume without literal input, atomic replacement, no replay after restart");
});

await offlineCase("restricted-input", async c => {
	const wire = await c.start({ entry: "wiki" });
	for (const op of ["resume", "abort_and_prompt", "bash"]) {
		await expectReceipt(wire, request(wire, op, op === "resume" ? "" : "echo blocked"), "rejected");
	}
	assert.equal(wire.state.omp.continueShortcuts, undefined);
	assert(!wire.state.omp.bashRunning);
}, { noRequests: true });
