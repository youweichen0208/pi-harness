import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";
import { textOf } from "./lib/pi-workbench.mjs";

await offlineCase("slash-commands", async c => {
	await mkdir(join(c.cwd, "subdir"));
	await writeFile(join(c.cwd, "subdir", "secret.txt"), "DO_NOT_INLINE");
	c.reply = () => "Received";
	const wire = await c.start();
	const initial = wire.id;
	const after = wire.events.length;
	wire.send({ type: "get_commands" });
	const commands = await wire.wait(() => wire.events.slice(after).find(e => e.type === "slash_commands")?.commands, "command inventory");
	const builtins = commands.filter(cmd => cmd.source === "builtin");
	for (const name of ["tree", "fork", "compact", "reload", "export", "queue"]) {
		assert.equal(builtins.filter(item => item.name === name && item.route === "workbench").length, 1);
	}
	for (const text of ["/tree", "/fork"]) {
		const before = wire.events.length;
		const { requestId } = await wire.submit(text, { attachments: [{ path: "subdir", mode: "reference" }] });
		const response = wire.events.slice(before);
		assert(response.some(e => e.type === "tree_open" && e.conversationId === initial && e.mode === text.slice(1)));
		assert(response.some(e => e.type === "prompt_result" && e.requestId === requestId && e.commandExecuted && e.attachmentsConsumed === false));
	}
	for (const text of ["/new", "/resume", "/session delete", "/session:delete", "/branch x", "/fork x", "/export invalid", "/exit", "/queue /export", "/not-registered"]) {
		const requestId = randomUUID();
		const result = await wire.request({ type: "prompt", text, requestId }, e => e.type === "prompt_result" && e.requestId === requestId);
		assert.equal(result.receipt, "rejected", text);
	}
	assert.equal(c.requests.length, 0, "Local commands and rejections must not invoke a provider");
	assert.equal(wire.id, initial);
	assert.equal(await wire.turn("Check file references.", { attachments: [{ path: "subdir", mode: "reference" }] }), "Received");
	assert.equal(c.requests.length, 1);
	const message = textOf(c.requests[0].messages.at(-1));
	assert(message.includes("subdir"));
	assert(!message.includes("DO_NOT_INLINE"));
});
