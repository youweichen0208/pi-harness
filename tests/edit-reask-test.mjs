// Branching before a question must not copy that question into a hidden sibling.
import assert from "node:assert/strict";
import { offlineCase } from "./lib/pi-suite.mjs";
import { textOf } from "./lib/pi-workbench.mjs";

await offlineCase("edit-reask-fork", async c => {
	c.reply = (_, n) => "answer-" + n;
	const wire = await c.start();
	const original = wire.id;
	const initial = ["First question about TypeScript", "Second question about Rust"];
	const questions = () => wire.messages.filter(m => m.role === "user").map(textOf);
	for (const question of initial) await wire.turn(question);
	const first = await wire.wait(() => wire.messages.find(m => m.role === "user" && textOf(m) === initial[0] && m.entryId),
		"persisted entry for the first question");
	// Browser actions must be recognized before editing moves the leaf or
	// forks the session. An edit must never take a different command path.
	for (const text of ["/tree", "/export html", "/live", "/dictation", "/session:delete"]) {
		const reply = await wire.request({ type: "edit_message", conversationId: original, messageId: first.id, entryId: first.entryId, text, newSession: true },
			e => e.type === "notice" && e.level === "error" || e.type === "snapshot" && e.state.conversationId !== original);
		assert.equal(reply.type, "notice", "Local action created a branch");
		assert.equal(wire.id, original);
		assert.deepEqual(questions(), initial);
		assert.equal(c.requests.length, 2);
	}
	const edited = "Edited question about Go";
	wire.send({ type: "edit_message", conversationId: original, messageId: first.id, entryId: first.entryId, text: edited, newSession: true });
	await wire.wait(() => wire.id !== original && !wire.state.isStreaming && textOf(wire.messages.at(-1)) === "answer-3", "edited branch");
	assert.deepEqual(questions(), [edited]);
	const choices = await wire.request({ type: "tree_get", filter: "user-only", conversationId: wire.id, reqId: "choices" },
		m => m.type === "tree" && m.reqId === "choices");
	assert.deepEqual(choices.nodes.map(row => row.preview), [edited], "Pi branch excludes the edited question");
	assert.equal(c.requests.length, 3);
	for (const old of initial) assert(!JSON.stringify(c.requests.at(-1).messages).includes(old));
	const result = await wire.request({ type: "list_sessions" }, e => e.type === "sessions" && e.sessions.length === 2);
	assert.equal(new Set(result.sessions.map(s => s.path)).size, 2);
	wire.send({ type: "switch_conversation", id: original });
	await wire.wait(() => wire.id === original && wire.state.runtime?.ready && textOf(wire.messages.at(-1)) === "answer-2", "unchanged parent");
	assert.deepEqual(questions(), initial);
	const second = await wire.wait(() => wire.messages.find(m => m.role === "user" && textOf(m) === initial[1] && m.entryId),
		"persisted entry for the second question");
	const branch = await wire.request({ type: "session_fork", conversationId: original, reqId: "before-second",
		entryId: second.entryId, position: "before" }, m => m.type === "tree_navigate_result" && m.reqId === "before-second");
	assert.equal(branch.status, "ok");
	assert.equal(branch.editorText, initial[1]);
	assert.notEqual(branch.conversationId, original);
	await wire.wait(() => wire.id === branch.conversationId && wire.state.runtime?.ready && textOf(wire.messages.at(-1)) === "answer-1", "native before branch");
	assert.deepEqual(questions(), [initial[0]]);
	const tree = await wire.request({ type: "tree_get", filter: "user-only", conversationId: wire.id, reqId: "before-choices" },
		m => m.type === "tree" && m.reqId === "before-choices");
	assert.deepEqual(tree.nodes.map(row => row.preview), [initial[0]]);
	assert.equal(c.requests.length, 3);
});
