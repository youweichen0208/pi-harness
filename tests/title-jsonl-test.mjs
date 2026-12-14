import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { offlineCase } from "./lib/omp-suite.mjs";
import { textOf } from "./lib/omp-workbench.mjs";

await offlineCase("title-jsonl", async c => {
	const other = join(c.home, "other-project"), title = "Project A question";
	await mkdir(other);
	const text = '{"a":1}\n{"a":2}\n';
	await writeFile(join(c.cwd, "data.jsonl"), text);
	c.reply = () => "Project A answer";
	const wire = await c.start(), id = wire.id;
	const requestId = randomUUID();
	const file = await wire.request({ type: "read_file", path: "data.jsonl", cwd: wire.state.cwd, requestId },
		e => e.type === "file_content" && e.requestId === requestId);
	assert.equal(file.path, "data.jsonl");
	assert.equal(file.kind, "text");
	assert.equal(file.text, text);
	const sessions = async () => (await wire.request({ type: "list_sessions" }, e => e.type === "sessions" && e.cwd === wire.state.cwd)).sessions;
	assert.equal(await wire.turn(title), "Project A answer");
	const [saved] = await sessions();
	assert.equal(saved.firstMessage, title);
	await wire.selectWorkspace(other);
	assert.notEqual(wire.id, id);
	assert.equal(wire.messages.length, 0);
	assert.deepEqual(await sessions(), []);
	await wire.selectWorkspace(c.cwd);
	assert.equal(wire.id, id);
	const [restored] = await sessions();
	assert.equal(restored.firstMessage, title);
	assert.equal(restored.path, saved.path);
	assert.equal(textOf(wire.messages.at(-1)), "Project A answer");
	assert.equal(c.requests.length, 1);
	c.evidence.push("JSONL preview, scoped history, same conversation and answer after return");
});
