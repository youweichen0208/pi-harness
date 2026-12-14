// Versioned files and forbidden editor context over a bound OMP socket.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("file-editor-protocol", async c => {
	const note = join(c.cwd, "note.txt");
	writeFileSync(note, "before");
	// The file exists so the boundary check cannot pass on a missing file.
	writeFileSync(join(c.cwd, "..", "outside.txt"), "outside");
	const wire = await c.start();
	const { cwd, conversationId, sessionId } = wire.state;
	const request = (type, extra = {}) => {
		const requestId = randomUUID();
		return wire.request({ type, requestId, path: "note.txt", cwd, ...extra }, e => e.requestId === requestId);
	};
	const content = await request("read_file");
	assert.equal(content.type, "file_content");
	assert.equal(content.cwd, cwd);
	assert.equal(content.text, "before");
	assert(content.version);
	const saved = await request("write_file", { expectedVersion: content.version, text: "after" });
	assert.equal(saved.type, "file_result");
	assert.equal(saved.ok, true);
	assert(saved.version && saved.version !== content.version);
	assert.equal(readFileSync(note, "utf8"), "after");
	const stale = await request("write_file", { expectedVersion: content.version, text: "stale" });
	assert.equal(stale.conflict, true);
	assert.equal((await request("write_file", { cwd: cwd + "-wrong", force: true, text: "wrong workspace" })).ok, false);
	assert.equal((await request("read_file", { path: "missing" })).ok, false);
	assert.equal(readFileSync(note, "utf8"), "after");
	for (const [path, workspace, reason] of [
		["note.txt", cwd + "-wrong", "当前文件快照身份或类型无效"],
		["../outside.txt", cwd, "当前文件路径超出工作区"],
	]) {
		const requestId = randomUUID(), before = wire.events.length;
		const result = await wire.request({
			type: "prompt", requestId, target: { cwd, conversationId, sessionId }, text: "must reject before calling agent",
			attachments: [{ path, editorSnapshot: { cwd: workspace, text: "draft", dirty: true } }],
		}, e => e.type === "prompt_result" && e.requestId === requestId && e.receipt !== "processing");
		assert.equal(result.ok, false);
		assert.equal(result.receipt, "rejected");
		await wire.wait(() => wire.events.slice(before).some(e => e.type === "notice" && e.level === "error" && e.text.includes(reason)), reason);
	}
	assert(!wire.messages.some(m => m.role === "user"));
}, { noRequests: true });
