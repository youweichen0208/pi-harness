// False positives matter here: a model can say "done" without executing anything.
import assert from "node:assert/strict";
import test from "node:test";
import { expectToolSequence } from "./lib/omp-case-utils.mjs";
import { observeWorkbench, requestToolNames, resultFor, verifySkillRead } from "./lib/omp-workbench.mjs";

const snapshot = (messages, events) => JSON.stringify({ type: "snapshot", state: {
	conversationId: "test", sessionId: "test", cwd: "/test", isStreaming: false, messages,
	omp: { activity: { pending: false, events } },
} });
const answer = { role: "assistant", content: [{ type: "text", text: "done" }] };

test("a transient processing receipt followed by acceptance and a fresh settlement succeeds", async () => {
	const wire = observeWorkbench({ timeout: 100 });
	wire.receive(snapshot([], []));
	wire.write = raw => {
		const { requestId } = JSON.parse(raw);
		wire.receive(JSON.stringify({ type: "prompt_result", requestId, ok: false, receipt: "processing" }));
		wire.receive(JSON.stringify({ type: "prompt_result", requestId, ok: true, receipt: "accepted" }));
		wire.receive(snapshot([answer], [{ name: "session_settled", at: 1 }]));
	};
	assert.equal(await wire.turn("run"), "done");
});

test("a tool preamble, an empty answer or a truncated answer cannot complete verification", async () => {
	const tool = { role: "assistant", content: [...answer.content, { type: "toolCall", id: "one", name: "read" }] };
	const result = { role: "toolResult", toolCallId: "one", toolName: "read", content: answer.content };
	for (const messages of [[tool], [tool, result], [tool, result, { ...answer, content: [] }], [{ ...answer, stopReason: "length" }]]) {
		const wire = observeWorkbench({ timeout: 100 });
		wire.receive(snapshot([], []));
		wire.write = raw => {
			wire.receive(JSON.stringify({ type: "prompt_result", requestId: JSON.parse(raw).requestId, ok: true, receipt: "accepted" }));
			wire.receive(snapshot(messages, [{ name: "session_settled", at: 1 }]));
		};
		await assert.rejects(wire.turn("run"), /final answer/i);
	}
});

test("a previous settlement or admission alone cannot finish a new turn", async () => {
	const wire = observeWorkbench({ timeout: 75 });
	const old = [{ name: "session_settled", at: 1 }];
	wire.receive(snapshot([], old));
	wire.write = raw => {
		wire.receive(JSON.stringify({ type: "prompt_result", requestId: JSON.parse(raw).requestId, ok: true }));
		wire.receive(snapshot([answer], old));
	};
	await assert.rejects(wire.turn("run"), /session_settled/);
});

test("a success claim, unmatched result or failed execution cannot replace a linked tool exchange", () => {
	const call = { role: "assistant", content: [{ type: "toolCall", id: "a", name: "read" }] };
	const result = { role: "toolResult", toolCallId: "a", toolName: "read", content: answer.content };
	for (const messages of [[answer], [result, answer], [result, call, answer], [call, { ...result, isError: true }], [call, { ...result, toolCallId: "b" }]]) {
		assert.throws(() => resultFor(messages, "read"), /Missing matching/);
	}
	assert.equal(resultFor([call, result, answer], "read"), result);
});

test("a settlement or receipt for a different conversation cannot complete this turn", async () => {
	const wire = observeWorkbench({ timeout: 100 });
	wire.receive(snapshot([], []));
	wire.write = raw => {
		wire.receive(JSON.stringify({ type: "prompt_result", requestId: JSON.parse(raw).requestId, conversationId: "other", ok: true, receipt: "accepted" }));
		wire.receive(snapshot([answer], [{ name: "session_settled", at: 1 }]));
	};
	await assert.rejects(wire.turn("run"), /conversation/i);
});

test("a matching request ID cannot carry acceptance across sessions or workspaces", async () => {
	for (const [receipt, destination, reason] of [
		[{ sessionId: "different" }, {}, /session/i],
		[{}, { sessionId: "different" }, /session/i],
		[{}, { cwd: "/other" }, /workspace/i],
		[{ receipt: "unknown" }, {}, /unknown/i],
	]) {
		const wire = observeWorkbench({ timeout: 100 });
		wire.receive(snapshot([], []));
		wire.write = raw => {
			wire.receive(JSON.stringify({ type: "prompt_result", requestId: JSON.parse(raw).requestId,
				conversationId: "test", sessionId: "test", ok: true, receipt: "accepted", ...receipt }));
			const next = JSON.parse(snapshot([answer], [{ name: "session_settled", at: 1 }]));
			Object.assign(next.state, destination);
			wire.receive(JSON.stringify(next));
		};
		await assert.rejects(wire.turn("run"), reason);
	}
});

test("a linked tool result has to reach the next provider request with its ID, status and payload", () => {
	const messages = [
		{ role: "assistant", content: [{ type: "toolCall", id: "a", name: "read" }] },
		{ role: "toolResult", toolCallId: "a", toolName: "read", content: [{ type: "text", text: "proof" }] },
	];
	const result = { type: "tool_result", tool_use_id: "a", content: [{ type: "text", text: "proof" }] };
	const request = block => ({ messages: [{ role: "user", content: [block] }] });
	const inspect = block => resultFor(messages, "read", { contains: "proof", requests: [request(block)] });
	for (const update of [{ type: "text" }, { tool_use_id: "b" }, { is_error: true }, { content: "unrelated" }]) {
		assert.throws(() => inspect({ ...result, ...update }), /provider request/);
	}
	assert.equal(inspect(result), messages[1]);
});

test("a remembered value cannot excuse extra tool calls in a one-operation trial", () => {
	const c = { tools: new Map() };
	const verify = expectToolSequence(c, "learn");
	assert.throws(verify, /exactly one/);
	// Native tool results can reach the next HTTP request before the
	// WebSocket snapshot. Never require a paid extra turn to find that out.
	const outgoing = names => ({ messages: [{ role: "assistant", content: names.map(name => ({ type: "tool_use", name })) }] });
	assert.throws(() => c.beforeForward(outgoing(["read"])), /exactly one/);
	assert.throws(() => c.beforeForward(outgoing(["learn", "learn"])), /exactly one/);
	c.beforeForward(outgoing(["_learn"]));
	c.beforeForward();
	c.tools.set("first", "learn");
	c.beforeForward();
	verify();
	c.tools.set("next", "bash");
	assert.throws(c.beforeForward, /exactly one/);
	assert.throws(verify, /exactly one/);
	c.tools.clear();
	c.tools.set("bad", "learn (error)");
	assert.throws(c.beforeForward, /exactly one/);
});

test("a completed goal requires one read, one todo and one goal completion in order", () => {
	const c = { tools: new Map() };
	const verify = expectToolSequence(c, "read", "todo", "goal");
	const outgoing = (...names) => ({ messages: names.map(name => ({ role: "assistant", content: [{ type: "tool_use", name }] })) });
	c.beforeForward(outgoing("read", "todo"));
	assert.throws(() => c.beforeForward(outgoing("read", "goal", "todo")), /exactly one/);
	assert.throws(() => c.beforeForward(outgoing("read", "todo", "goal", "wait")), /exactly one/);
	c.tools.set("1", "read").set("2", "todo");
	assert.throws(verify, /exactly one/);
	c.tools.set("3", "goal");
	verify();
	c.tools.set("4", "read");
	assert.throws(c.beforeForward, /exactly one/);
	assert.throws(verify, /exactly one/);
});

test("a correct skill result cannot excuse repeated reads or unrelated calls", () => {
	const call = (id, path = "evidence.txt") => ({ role: "assistant", content: [{ type: "toolCall", id, name: "read", argumentsText: JSON.stringify({ path }) }] });
	const result = { role: "toolResult", toolName: "read", toolCallId: "a", content: [{ type: "text", text: "proof" }] };
	const requests = [{ messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "proof" }] }] }];
	const check = messages => verifySkillRead(messages, requests, "proof");
	check([call("a"), result]);
	check([call("load", "skill://audit-proof"), call("a"), result]);
	for (const messages of [[call("a"), result, call("b")], [call("b"), call("a"), result], [call("a", "other.txt"), result]]) {
		assert.throws(() => check(messages), /exactly one/);
	}
});

test("Qwen tool inventory comes from system declarations, including every restricted tool", () => {
	const body = { model: "qwen3.8-max", tools: [], messages: [{ role: "user", content: "type unsafe = ();" }] };
	const full = "namespace functions {\n\n// example\ntype read = (_: { path: string });\ntype eval = ();\n\n} // namespace functions";
	assert.deepEqual(requestToolNames({ ...body, system: full }), ["read", "eval"]);
	const line = name => JSON.stringify({ type: "function", function: { name } });
	const compact = text => ({ ...body, system: [{ type: "text", text: "<tools>\n" + text + "\n</tools>" }] });
	assert.deepEqual(requestToolNames(compact(line("wiki_read") + "\n" + line("unexpected"))), ["wiki_read", "unexpected"]);
	assert.throws(() => requestToolNames(compact("invalid")), /tool catalog/);
	assert.throws(() => requestToolNames(compact("{}")), /tool catalog/);
});

test("Qwen in-band delivery requires a native result and an adjacent, matching call and response", () => {
	const call = { type: "toolCall", id: "q1", name: "read", argumentsText: '{"path":"one.txt"}' };
	const native = [
		{ role: "assistant", content: [call] },
		{ role: "toolResult", toolName: "read", toolCallId: "q1", content: [{ type: "text", text: "proof 42" }] },
	];
	const text = text => [{ type: "text", text }];
	const prompt = '<tool_call>\n{"name":"read","arguments":{"path":"one.txt"}}\n</tool_call>';
	const response = "<tool_response>\nproof 42\n</tool_response>";
	const assistant = { role: "assistant", content: text(prompt) };
	const user = { role: "user", content: text(response) };
	const inspect = (messages, extra, history = native) => resultFor(history, "read", {
		contains: "proof", requests: [{ model: "qwen3.8-max", tools: [], messages, ...extra }],
	});
	assert.equal(inspect([assistant, user]), native[1]);
	assert.equal(inspect([{ ...assistant, content: prompt }, { ...user, content: response }]), native[1]);
	for (const wrong of [
		[user, assistant], [assistant, { ...user, role: "assistant" }], [assistant, answer, user],
		[{ ...assistant, content: prompt.replace("one.txt", "two.txt") }, user],
		[{ ...assistant, content: prompt.replace("read", "write") }, user],
		[assistant, { ...user, content: response.replace("42", "43") }],
		[assistant, { ...user, content: "proof 42" }],
	]) assert.throws(() => inspect(wrong), /provider request/);
	assert.throws(() => inspect([assistant, user], { model: "fixture" }), /provider request/);
	assert.throws(() => inspect([assistant, user], { tools: [{ name: "read" }] }), /provider request/);
	assert.throws(() => inspect([assistant, user], {}, [native[0], { ...native[1], toolCallId: "q2" }]), /matching/);
});
