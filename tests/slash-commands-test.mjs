import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";
import { textOf } from "./lib/omp-workbench.mjs";

await offlineCase("slash-commands", async c => {
	await mkdir(join(c.cwd, "subdir"));
	await writeFile(join(c.cwd, "subdir", "secret.txt"), "DO_NOT_INLINE");
	c.reply = () => "Received";
	const wire = await c.start();
	const initial = wire.id;
	const after = wire.events.length;
	wire.send({ type: "get_commands" });
	const commands = await wire.wait(() => wire.events.slice(after).find(e => e.type === "slash_commands")?.commands, "command inventory");
	assert(commands.some(cmd => cmd.source === "builtin" && cmd.name === "security"));
	const builtins = commands.filter(cmd => cmd.source === "builtin");
	const primary = builtins.filter(cmd => !cmd.canonical);
	assert.equal(new Set(builtins.map(cmd => cmd.name)).size, 105, "95 commands plus 10 aliases");
	assert.equal(primary.length, 95);
	assert.equal(primary.filter(cmd => cmd.route).length, 44);
	assert.equal(primary.filter(cmd => cmd.subcommands?.length).length, 30);
	assert.equal(primary.reduce((n, cmd) => n + (cmd.subcommands?.length ?? 0), 0), 162);
	assert.equal(builtins.find(cmd => cmd.name === "precise").route, "interactive");
	assert.deepEqual(builtins.find(cmd => cmd.name === "modelpreset").subcommands.map(s => s.name), ["list","save","switch","clear","delete"]);
	assert(builtins.find(cmd => cmd.name === "effort").subcommands.some(s => s.name === "persistent"));
	assert.deepEqual(builtins.find(cmd => cmd.name === "plugin").subcommands.map(s => s.name), ["list","enable","disable"]);
	assert.equal(builtins.find(cmd => cmd.name === "plan").route, "interactive");
	// Native /trace is distinct from the retired Harness trace store.
	for (const name of ["model", "export", "trace"]) assert(commands.some(cmd => cmd.name === name && cmd.source === "builtin"));

	for (const text of ["/session", "/session info", "/session:info"]) {
		const before = wire.events.length;
		const { requestId } = await wire.submit(text, { attachments: [{ path: "subdir", mode: "reference" }] });
		const response = wire.events.slice(before);
		assert(response.some(e => e.type === "notice" && e.text.includes("Session: " + initial)), text);
		assert(response.some(e => e.type === "prompt_result" && e.requestId === requestId && e.commandExecuted && e.attachmentsConsumed === false));
	}
	for (const text of ["/new", "/resume", "/session delete", "/session:delete", "/branch x", "/fork x", "/live", "/dictation", "/export invalid", "/exit", "/q", "/fork tab", "/debug request", "/secrets add", "/plan-review"]) {
		const requestId = randomUUID();
		wire.send({ type: "prompt", text, requestId });
		const reply = await wire.wait(() => wire.events.find(e => e.type === "prompt_result" && e.requestId === requestId && e.receipt !== "processing"), text);
		assert.equal(reply.ok, false, text);
		assert.equal(reply.receipt, "rejected");
		assert.equal(wire.id, initial);
	}
	for (const text of ["/tree", "/fork", "/btw"]) {
		const before = wire.events.length;
		const { requestId } = await wire.submit(text);
		const events = wire.events.slice(before);
		assert(events.some(e => e.conversationId === initial && (text === "/btw"
			? e.type === "omp_activity_open" : e.type === "tree_open" && e.mode === text.slice(1))));
		assert(events.some(e => e.type === "prompt_result" && e.requestId === requestId && e.commandExecuted && e.attachmentsConsumed === false));
	}
	assert.equal(c.requests.length, 0, "Local commands and rejections cannot invoke a provider");
	assert.equal(wire.id, initial);
	const unknown = "/unknown-fixture-command plain input";
	await wire.submit(unknown, { attachments: [{ path: "subdir", mode: "reference" }] });
	await wire.wait(() => !wire.state.isStreaming && textOf(wire.messages.at(-1)) === "Received" &&
		wire.activity.events.some(e => e.name === "session_settled"), "unknown slash prompt with folder");
	assert.equal(c.requests.length, 1);
	const input = c.requests[0].messages.at(-1).content.map(b => b.text).join("");
	assert(input.includes(unknown));
	assert(input.includes('<folder path="subdir" />'), "Expected an actual folder reference");
	assert(!input.includes("DO_NOT_INLINE"));
	const file = wire.state.sessionFile;
	const start = wire.events.length;
	await wire.submit("/handoff --local");
	const notice = await wire.wait(() => wire.events.slice(start).find(e => e.type === "notice" && e.text.startsWith("Local handoff: ")), "OMP local handoff", 5000);
	assert.match(notice.text, /No model was called/);
	assert.equal(c.requests.length, 1, "An explicit local handoff may not invoke a model");
	assert.equal(wire.state.sessionFile, file);
	assert.equal(wire.id, initial);
	c.evidence.push("native catalog, session and audio guards, tree actions, plain unknown slash and folder reference");
});
