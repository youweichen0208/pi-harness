// Issue #139. A rejected provider request must leave the conversation editable.
import assert from "node:assert/strict";
import { offlineCase } from "./lib/omp-suite.mjs";
import { textOf } from "./lib/omp-workbench.mjs";

await offlineCase("request-413", async c => {
	c.reply = (_, n) => n === 1 ? { httpError: 413, type: "request_too_large", message: "413 fixture request too large" } : "reply-" + n;
	const wire = await c.start();
	const conversationId = wire.id;
	await wire.submit("rejected-413");
	await wire.wait(() => !wire.state.isStreaming && wire.state.errorMessage?.includes("413") && wire.activity.events.some(e => e.name === "session_settled"), "provider rejection");
	assert.match(wire.state.errorMessage, /413|fixture request too large/);
	assert(!wire.activity.pending);
	assert.equal(c.requests.length, 1, "payload rejections must not replay");
	const first = await wire.wait(() => wire.messages.find(m => m.role === "user" && textOf(m).includes("rejected-413") && m.entryId), "persisted user entry");
	assert(first?.entryId, "user input persisted");
	await wire.submit("second prompt");
	await wire.wait(() => !wire.state.isStreaming && textOf(wire.messages.at(-1)) === "reply-2", "next reply");
	assert(!wire.state.errorMessage, "successful request clears the previous provider error");
	wire.send({ type: "edit_message", conversationId, messageId: first.id, entryId: first.entryId, text: "edited after 413" });
	await wire.wait(() => !wire.state.isStreaming && textOf(wire.messages.at(-1)) === "reply-3", "edited reply");
	assert.equal(wire.id, conversationId);
	assert.deepEqual(wire.messages.filter(m => m.role === "user").map(textOf), ["edited after 413"]);
	assert(!wire.state.tree?.externallyModified && !wire.activity.pending);
	assert.equal(c.requests.length, 3);
	assert(!JSON.stringify(c.requests[2].messages).includes("second prompt"));
	c.evidence.push("413 persisted, next turn succeeded, edit replaced the original branch");
});
