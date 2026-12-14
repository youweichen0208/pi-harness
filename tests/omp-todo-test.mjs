import assert from "node:assert/strict";
import { offlineCase } from "./lib/omp-suite.mjs";
import { call } from "./lib/omp-case-utils.mjs";
import { resultFor } from "./lib/omp-workbench.mjs";

await offlineCase("todos", async c => {
	const task = "Confirm branch persistence";
	c.reply = (_, n) => n === 1 ? call("todo", { op: "done", phase: "Test" }) : "Completed";
	let wire = await c.start();
	const parent = wire.id;
	const set = (content, conversationId = parent) => wire.send({ type: "omp_set_todos", conversationId,
		phases: [{ name: "Test", tasks: [{ content, status: "in_progress" }] }] });
	const has = (text, status) => wire.activity.todos.some(t => t.text === text && t.phase === "Test" && t.status === status);
	set(task);
	await wire.wait(() => has(task, "in_progress"), "new list");
	set("invalid", "different");
	await wire.wait(() => wire.events.some(e => e.type === "notice" && e.level === "error"), "scope rejection");
	assert(has(task, "in_progress"));
	await wire.turn("Complete the Test phase.");
	resultFor(wire.messages, "todo");
	await wire.wait(() => has(task, "completed"), "native todo update");
	wire.send({ type: "new_chat" });
	await wire.wait(() => wire.id !== parent && wire.state.omp.ready, "other conversation");
	assert.equal(wire.activity.todos.length, 0);
	set("Unrelated", wire.id);
	await wire.wait(() => has("Unrelated", "in_progress"), "second list");
	wire.send({ type: "switch_conversation", id: parent });
	await wire.wait(() => wire.id === parent && has(task, "completed"), "original task");
	wire = await c.restart();
	await wire.wait(() => wire.id === parent && has(task, "completed"), "persisted native phase");
	assert.equal(wire.activity.todos.length, 1);
	assert.equal(c.requests.length, 2);
	c.evidence.push("set_todos, wrong conversation rejected, todo tool, isolated lists and cold restart");
});
