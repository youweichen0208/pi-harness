// Old clients, restored uploads and fresh attachments when editing an OMP entry.
import assert from "node:assert/strict";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";
import { nonce } from "./lib/omp-case-utils.mjs";
import { textOf } from "./lib/omp-workbench.mjs";

await offlineCase("edit-attachments", async c => {
	const original = nonce(), fresh = nonce(), local = nonce();
	const upload = (name, value) => ({ path: "", name, fileData: Buffer.from(value).toString("base64") });
	const image = { path: "", name: "image.png", mimeType: "image/png",
		imageData: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" };
	await writeFile(join(c.cwd, "local.txt"), local);
	c.reply = (_, n) => "answer-" + n;
	const wire = await c.start({ vision: true });
	assert.equal(await wire.turn("Original question", { attachments: [upload("original.txt", original)] }), "answer-1");
	// session_settled can precede the history refresh that binds native references.
	const parent = await wire.wait(() => wire.messages.find(m => m.role === "user" && m.entryId), "persisted original entry");
	assert.equal(parent.userAttachments?.length, 1);
	assert.deepEqual(parent.userAttachments[0].nativeRef, { entryId: parent.entryId, index: 0 });
	const restored = { path: "", uploadPath: parent.userAttachments[0].path, name: "original.txt" };
	assert(restored.uploadPath.endsWith("original.txt"));
	const edit = { type: "edit_message", conversationId: wire.id, messageId: parent.id, entryId: parent.entryId, text: "Edited question" };
	const files = [image, upload("fresh.txt", fresh), restored, { path: "local.txt", mode: "inline" }];
	for (const extra of [
		{ messageId: "absent" },
		{ messageId: "absent", attachments: files.slice(0, 2) },
		{ entryId: "wrong", attachments: files.slice(2) },
		{ text: "", attachments: files },
	]) {
		const notice = await wire.request({ ...edit, ...extra }, e => e.type === "notice" && e.level === "error");
		assert.match(notice.text, /Original OMP entry unavailable/);
		assert.equal(c.requests.length, 1);
		assert.equal((await readdir(join(c.data, "uploads", c.clientId))).length, 1);
		assert.equal(textOf(wire.messages.at(-1)), "answer-1");
	}
	wire.send({ ...edit, attachments: files });
	await wire.wait(() => !wire.state.isStreaming && textOf(wire.messages.at(-1)) === "answer-2", "edited answer");
	assert.equal(wire.id, edit.conversationId);
	assert.equal(c.requests.length, 2);
	const message = c.requests[1].messages.findLast(m => m.role === "user");
	for (const value of [edit.text, original, fresh, local]) assert(textOf(message).includes(value));
	assert.equal(message.content.filter(part => part.type === "image").length, 1);
	assert.equal(wire.messages.filter(m => m.role === "user").length, 1);
	assert(!JSON.stringify(c.requests[1].messages).includes("Original question"));
	assert.equal((await readdir(join(c.data, "uploads", c.clientId))).length, 2, "restored upload must not be copied again");
});
