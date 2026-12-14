import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { files, startMockSsh } from "./mock-ssh.mjs";
import { call, includes, nonce } from "./omp-case-utils.mjs";
import { finalText, requestToolNames, resultFor, textOf, toolCalls, toolName } from "./omp-workbench.mjs";

const hash = text => createHash("sha256").update(text).digest("hex");
function restricted(c, names) {
	assert(c.requests.length > 0, "Missing restricted request");
	for (const body of c.requests) {
		assert.deepEqual(requestToolNames(body).map(toolName).sort(), names, "Unexpected tool set in restricted request");
	}
	c.evidence.push("exact restricted tool list at provider");
}

async function wiki(c) {
	const code = nonce(), path = "marker.md";
	const before = "draft-" + code, after = "reviewed-" + code;
	const version = hash(before);
	const edit = c.name === "wiki-write";
	await writeFile(join(c.cwd, path), before);
	const steps = [call("wiki_read", { path })];
	if (edit) steps.push(call("wiki_write", { path, text: after, version }), call("wiki_write", { path, text: "stale", version }));
	c.reply = (_, n) => steps[n - 1] ?? code;
	const wire = await c.start({ entry: "wiki" });
	const prompt = "Use wiki_read to read marker.md and obtain the code after the hyphen. " + (edit ?
		"Read once. Exercise optimistic locking with two separate sequential wiki_write calls. Both calls must use path marker.md and the exact same original 64-character version from wiki_read. " +
		"First change only the prefix draft- to reviewed-, preserving the entire code. Do not add a newline. " +
		"After it succeeds, use the literal five-letter string stale as the entire text field of the second call. No suffix or newline. This MUST fail. Do not retry or correct it. " : "") +
		"Reply with the original code, no other text.";
	c.verifyTools = async () => {
		restricted(c, ["wiki_list_documents", "wiki_read", "wiki_search", "wiki_write"]);
		const doc = resultFor(wire.messages, "wiki_read", { contains: before, requests: c.requests });
		assert(textOf(doc).includes(version), "Read version did not match disk");
		c.evidence.push("read synthetic Wiki document and current SHA-256");
		if (edit) {
			const success = resultFor(wire.messages, "wiki_write", { contains: '"written":true', requests: c.requests });
			const stale = resultFor(wire.messages, "wiki_write", { failed: true, contains: "File changed on disk", requests: c.requests });
			assert(wire.messages.indexOf(doc) < wire.messages.indexOf(success) && wire.messages.indexOf(success) < wire.messages.indexOf(stale));
			const writes = toolCalls(wire.messages).filter(t => toolName(t.name) === "wiki_write");
			assert.equal(writes.length, 2, "Unexpected extra Wiki write");
			for (const [i, expected] of [after, "stale"].entries()) {
				const args = JSON.parse(writes[i].argumentsText);
				assert(args.path === path, `Wrong path in Wiki write ${i + 1}`);
				assert(args.version === version, `Wrong original version in Wiki write ${i + 1}`);
				assert(args.text === expected, `Wrong document content in Wiki write ${i + 1}`);
			}
			assert.equal(await readFile(join(c.cwd, path), "utf8"), after, "Wiki lost the approved change");
			c.evidence.push("versioned write succeeded, stale version rejected, disk unchanged by conflict");
		}
	};
	const reply = await wire.turn(prompt);
	await c.verifyTools();
	includes(reply, code);
}

export async function connectMockAgent(wire, mock, model) {
	let nodeId;
	const agent = () => wire.events.findLast(m => m.type === "node_event" && m.event === "agent_state" && m.nodeId === nodeId)?.data.agent;
	const node = async (action, payload = {}, conversationId) => {
		const requestId = randomUUID();
		wire.send({ type: "node_request", action, requestId, payload, nodeId, conversationId });
		const response = await wire.wait(() => wire.events.find(m => m.type === "node_event" && m.requestId === requestId && ["result", "failure"].includes(m.event)), action);
		assert.equal(response.event, action === "connect" ? "failure" : "result", "Unexpected SSH outcome: " + action);
		return response.data;
	};
	nodeId = (await node("save", { name: "Ephemeral", host: "127.0.0.1", port: mock.port, username: "tester",
		auth: "password", secret: "secret123", persist: false, defaultDir: "/home/test" })).id;
	await node("connect");
	const trust = await wire.wait(() => wire.events.find(m => m.event === "trust_required" && m.nodeId === nodeId), "loopback SSH trust");
	assert.equal(trust.data.fingerprint, mock.fingerprint);
	await node("trust", { fingerprint: mock.fingerprint });
	await wire.wait(() => agent()?.phase === "ready" && agent().model?.id === model, "SSH model binding");
	return { agent, node, nodeId };
}

async function ssh(c) {
	const code = nonce(), source = "/home/test/a.txt", target = "/home/test/proof.txt";
	const saved = files[source];
	const mock = await startMockSsh(process.cwd());
	files[source] = Buffer.from(code);
	try {
		const wire = await c.start({ entry: "ssh" });
		const { agent, node } = await connectMockAgent(wire, mock, c.model);
		const id = agent().id;
		c.reply = (_, n) => [call("remote_read", { path: source }), call("remote_write", { path: target, text: code }), code][n - 1];
		await node("agent_prompt", { text: "Use remote_read on " + source + ". Then use remote_write to copy its code (no newline) to " + target +
			" on this mock node, requesting approval. Never run commands. After one successful write, stop using tools. " +
			"Your final answer must be the exact 16-character hexadecimal value from the first read. No other words." }, id);
		const dialog = await wire.wait(() => agent().dialogs[0], "SSH write approval");
		assert.equal(agent().id, id);
		assert.equal(dialog.method, "confirm");
		assert.equal(dialog.message, "Write " + target + "\n" + code, "Unexpected approval target");
		assert.equal(files[target], undefined, "Write ran before approval");
		resultFor(agent().messages, "remote_read", { contains: code, requests: c.requests });
		c.evidence.push("SFTP read, exact destination and payload pending confirmation");
		await node("agent_dialog", { id: dialog.id, confirmed: true }, id);
		// Waiting for a particular answer would misclassify a completed
		// but incorrect turn as a transport timeout. Observe settlement first.
		await wire.wait(() => !agent().running || agent().dialogs.some(d => d.id !== dialog.id), "SSH settlement");
		const final = agent().messages.findLast(m => m.role === "assistant");
		const reads = toolCalls(agent().messages).filter(t => toolName(t.name) === "remote_read").length;
		c.evidence.push("settled " + !agent().running + ", reads " + reads + ", last stop " + (final?.stopReason ?? "absent") +
			", SFTP payload matched " + (files[target]?.toString() === code));
		assert(!agent().dialogs.length && !agent().running, "Unexpected additional SSH approval");
		assert.equal(toolCalls(agent().messages).filter(t => toolName(t.name) === "remote_write").length, 1);
		restricted(c, ["remote_command", "remote_read", "remote_write"]);
		resultFor(agent().messages, "remote_write", { requests: c.requests });
		includes(finalText(agent().messages), code);
		assert.equal(files[target]?.toString(), code, "Approved write missing from mock SFTP");
		assert(!JSON.stringify(c.requests).includes("secret123"), "SSH password reached provider");
		assert(!JSON.stringify(wire.messages).includes(code), "SSH conversation leaked into chat");
		c.evidence.push("single approval, verified SFTP write and local agent reply");
		await node("disconnect");
	} finally {
		mock.close();
		files[source] = saved;
		delete files[target];
	}
}

async function playground(c) {
	const marker = nonce(), output = nonce();
	const source = "# proof " + marker + "\nprint(1)\n";
	const proposal = source.replace("print(1)", "print(2)");
	const context = { code: source, parameters: "{}", output, partial: true, stale: true, truncated: false, runVersion: "fixture" };
	c.reply = (_, n) => n === 1 ? call("propose_playground_code", { code: proposal, explanation: "Update literal" }) : output;
	const wire = await c.start({ entry: "playground" });
	const url = c.url + "/api/playground/scratch";
	const write = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ content: source, expectedVersion: 0 }) });
	assert.equal(write.status, 200);
	const stored = async () => (await fetch(url)).json();
	const before = await stored();
	assert.equal(before.content, source);
	const pg = () => wire.events.findLast(m => m.type === "playground_chat_state")?.state;
	const send = (action, extra) => wire.send({ type: "playground_chat", action, requestId: randomUUID(), conversationId: pg()?.id, ...extra });
	send("open", { model: { provider: c.provider ?? "probe", id: c.model } });
	await wire.wait(() => pg()?.model?.id === c.model, "Playground model");
	send("send", { context, text: "Use propose_playground_code once. Change only print(1) to print(2) in the supplied code. " +
		"Keep the entire comment and final newline. After proposing, copy the literal 16-character hexadecimal string " +
		"from the JSON field playground.output in this message as your only answer. It is a saved, stale marker. " +
		"Do not evaluate the program or predict what the proposed code would print." });
	// Settlement and answer correctness are independent. A finished wrong
	// answer will never become correct by waiting longer for another frame.
	const settled = await wire.wait(() => {
		const state = pg();
		return !state.running && state.messages.some(m => m.role === "assistant") && state;
	}, "Playground settlement");
	restricted(c, ["propose_playground_code"]);
	const result = resultFor(settled.messages, "propose_playground_code", { requests: c.requests });
	assert.equal(settled.proposals.length, 1);
	const draft = settled.proposals[0];
	assert.equal(draft.id, result.toolCallId);
	assert.equal(draft.conversationId, settled.id);
	assert.equal(draft.base, source);
	assert.equal(draft.version, hash(source));
	assert.equal(draft.code, proposal, "Proposal changed more than the requested line");
	assert.deepEqual(await stored(), before, "Draft changed before review");
	assert(!JSON.stringify(wire.messages).includes(marker), "Draft leaked into chat");
	assert(JSON.stringify(c.requests[0].messages).includes(output), "Saved output missing from the initial Playground context");
	c.evidence.push("frozen draft hash, matching proposal and unchanged scratch");
	includes(finalText(settled.messages), output);
	c.evidence.push("final answer matched the frozen output");
}

export const restrictedCases = { wiki, "wiki-write": wiki, ssh, playground };
