// End status must reach the browser before the next model response. Hold that
// response until both the native result and its matching status are visible.
import assert from "node:assert/strict";
import { call, nonce } from "./lib/omp-case-utils.mjs";
import { offlineCase } from "./lib/omp-suite.mjs";
import { resultFor, textOf } from "./lib/omp-workbench.mjs";

await offlineCase("tool-status", async c => {
	const code = nonce();
	const reply = Promise.withResolvers();
	c.reply = (body, n) => {
		if (n === 1) return call("bash", { command: "echo " + code });
		assert.equal(n, 2);
		assert(JSON.stringify(body.messages.at(-1)).includes(code));
		return reply.promise;
	};
	const wire = await c.start();
	try {
		await wire.submit("Print the fixture value.");
		const status = await wire.wait(() => wire.events.find(e => e.type === "tool_status" && e.running === false), "end status");
		const matching = wire.events.filter(e => e.type === "tool_status" && e.toolCallId === status.toolCallId);
		assert.deepEqual(matching.map(e => e.running), [true, false]);
		assert(matching.every(e => e.toolName === "bash" && e.conversationId === wire.id));
		assert.equal(status.isError, false);
		assert(status.toolCallId);
		await wire.wait(() => c.requests.length === 2 && wire.messages.some(m => m.role === "toolResult" && m.toolCallId === status.toolCallId), "tool result before final answer");
		assert(wire.state.isStreaming);
		const projected = wire.events.find(e => (e.state?.messages ?? e.appended)?.some(m => m.role === "toolResult" && m.toolCallId === status.toolCallId));
		assert(wire.events.indexOf(status) < wire.events.indexOf(projected), "status must precede result snapshot");
		assert(Number.isFinite(status.durationMs) && status.durationMs >= 0, "tool status must include elapsed execution time");
	} finally {
		reply.resolve("complete");
	}
	await wire.wait(() => !wire.state.isStreaming && wire.activity.events.some(e => e.name === "session_settled") && textOf(wire.messages.at(-1)) === "complete", "settlement");
	assert.equal(resultFor(wire.messages, "bash", { contains: code }).toolCallId, wire.events.find(e => e.type === "tool_status").toolCallId);
	assert.equal(c.requests.length, 2);
});
