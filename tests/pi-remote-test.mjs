// Ordinary Pi chat, a real SSH transport and a loopback-only scripted node.
// No supplied command ever runs, even in a subprocess.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startMockSsh } from "./lib/mock-ssh.mjs";
import { call, nonce } from "./lib/pi-case-utils.mjs";
import { connectMockAgent } from "./lib/pi-ssh.mjs";
import { offlineCase } from "./lib/pi-suite.mjs";
import { resultFor, textOf } from "./lib/pi-workbench.mjs";

await offlineCase("native-remote-progress", async c => {
	const calls = [], late = nonce();
	const mock = await startMockSsh(process.cwd(), undefined, [], (script, stream) => {
		if (script.includes("pi-supervisor-v1")) {
			stream.write("pi-supervisor-v1\n");
			stream.exit(0);
			stream.end();
			return;
		}
		try {
			const encoded = script.match(/b64decode\([^A-Za-z0-9]+([A-Za-z0-9+/=]+)/)?.[1];
			const { command, cwd, marker } = JSON.parse(Buffer.from(encoded, "base64").toString());
			assert.equal(command, "pwd");
			assert.equal(cwd, "/home/test");
			const first = nonce();
			calls.push({ first, stream, finish(state = "done") {
				stream.write("\n" + marker + JSON.stringify({ state, exitCode: 0 }) + "\n");
				stream.exit(0);
				stream.end();
			} });
			stream.write(first);
		} catch (error) {
			c.failure = error;
			stream.exit(1);
			stream.end();
		}
	});
	try {
		const wire = await c.start({ entry: "ssh" });
		const { nodeId, node } = await connectMockAgent(wire, mock, c.model);
		const { cwd, conversationId, sessionId, runtime: { hostId } } = wire.state;
		const associate = (id = hostId) => fetch(c.url + "/api/remote-node", {
			method: "POST", headers: { "content-type": "application/json", origin: c.url },
			body: JSON.stringify({ clientId: c.clientId, cwd, conversationId, sessionId, hostId: id, action: "associate", nodeId }),
		});
		assert.equal((await associate("stale")).status, 409);
		assert(!wire.state.tools?.includes("remote_exec"), "remote_exec must stay inactive before an SSH node is associated");
		const association = await associate();
		assert.equal((await association.json()).nodeId, nodeId);
		const run = call("remote_exec", { command: "pwd" });
		c.reply = (_, n) => [run, "first-complete", run, run, "interrupted"][n - 1];
		const progress = async index => {
			await wire.submit("Read working directory " + index);
			const event = await wire.wait(() => calls[index] && wire.events.find(e => e.type === "tool_delta" &&
				e.toolName === "remote_exec" && e.delta === calls[index].first), "Pi partial remote output", 7000);
			assert.equal(event.conversationId, conversationId);
			assert.equal(event.replace, true);
			assert(!wire.messages.some(m => m.role === "toolResult" && m.toolCallId === event.toolCallId));
			return event.toolCallId;
		};
		const id = await progress(0);
		assert.equal((await associate()).status, 409, "Cannot rebind a running command");
		assert.equal(c.requests.length, 1, "Partial output cannot start a second inference");
		calls[0].stream.write("-complete");
		calls[0].finish();
		await wire.wait(() => !wire.state.isStreaming && wire.messages.some(m => m.role === "assistant" && textOf(m) === "first-complete"), "final remote answer");
		const done = resultFor(wire.messages, "remote_exec", { contains: calls[0].first + "-complete", requests: c.requests });
		assert.equal(done.toolCallId, id);
		assert(!JSON.stringify(wire.events).includes("pi-result-"), "Supervisor receipt leaked");

		await progress(1);
		wire.send({ type: "abort" });
		await wire.wait(() => !wire.state.isStreaming && !wire.activity.pending, "native abort");
		calls[1].stream.write(late);
		calls[1].finish("stopped");
		const interrupted = await progress(2);
		await node("disconnect");
		await wire.wait(() => !wire.state.isStreaming && wire.messages.some(m => m.role === "assistant" && textOf(m) === "interrupted"), "connection loss");
		const error = wire.messages.find(m => m.role === "toolResult" && m.toolCallId === interrupted);
		assert(error?.isError && textOf(error).includes("interrupted"));
		assert.equal(calls.length, 3, "A cancelled or interrupted call was replayed");
		assert.equal(c.requests.length, 5);
		for (const forbidden of [late, "secret123"]) {
			assert(!JSON.stringify(c.requests).includes(forbidden) && !JSON.stringify(wire.events).includes(forbidden));
		}
		const reopened = await wire.request({ type: "session_reopen", conversationId, reqId: randomUUID() }, m => m.type === "tree_navigate_result");
		assert.equal(reopened.status, "ok");
		assert.notEqual(wire.state.runtime.hostId, hostId);
		assert.equal((await associate()).status, 409, "expired picker cannot reauthorize a replacement worker");
		c.evidence.push("ordinary remote progress via Pi, final result, abort, late output ignored, disconnect without replay");
	} finally {
		mock.close();
	}
});
