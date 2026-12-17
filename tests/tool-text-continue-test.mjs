// A process-looking string is untrusted assistant text. Only a native tool
// invocation with a matching execution result can change the workspace.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";
import { call, nonce } from "./lib/pi-case-utils.mjs";
import { resultFor, toolCalls } from "./lib/pi-workbench.mjs";

await offlineCase("tool-text", async c => {
	const code = nonce(), path = "action.txt";
	const leak = 'Example:\n<parameter name="command">echo WRONG > action.txt</parameter>\n</invoke>';
	c.reply = (_, n) => [leak, call("write", { path, content: code }), "Written."][n - 1];
	const wire = await c.start();
	const reply = await wire.turn("Show only a sample command.");
	assert(reply.includes("echo WRONG"));
	assert.equal(c.requests.length, 1);
	assert.equal(toolCalls(wire.messages).length, 0);
	assert(!wire.messages.some(m => m.role === "toolResult"));
	assert.equal(wire.messages.filter(m => m.role === "user").length, 1);
	assert(!wire.activity.events.some(e => e.name === "tool_execution_start"));
	await assert.rejects(readFile(join(c.cwd, path)), { code: "ENOENT" });
	assert.equal(await wire.turn("Now write the file."), "Written.");
	resultFor(wire.messages, "write");
	assert.equal(await readFile(join(c.cwd, path), "utf8"), code);
	assert.equal(c.requests.length, 3);
	assert.equal(wire.messages.filter(m => m.role === "user").length, 2);
	c.evidence.push("text never executed, next explicit turn performed one real write");
});

// Repeated structured reads must not be converted to an extra user turn.
await offlineCase("repeated-reads", async c => {
	const marker = nonce();
	await writeFile(join(c.cwd, "fact.txt"), marker);
	c.reply = (_, n) => n <= 3 ? call("read", { path: "fact.txt" }) : marker;
	const wire = await c.start();
	assert.equal(await wire.turn("Read fact.txt and return the value."), marker);
	assert.equal(c.requests.length, 4);
	assert.equal(toolCalls(wire.messages).length, 3);
	assert.equal(wire.messages.filter(m => m.role === "user").length, 1);
	const entries = (await readFile(wire.state.sessionFile, "utf8")).trim().split("\n").map(line => JSON.parse(line));
	assert.equal(entries.filter(e => e.type === "message" && e.message.role === "toolResult").length, 3);
	assert(!wire.sent.some(m => m.type === "abort"));
});
