// Upload through the public socket. OMP stores attachment tags in the user entry.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";
import { textOf } from "./lib/omp-workbench.mjs";

await offlineCase("file-upload", async c => {
	c.reply = () => "upload received";
	const wire = await c.start();
	const files = [
		["small.txt", Buffer.from("你好\nattachment 123"), "inline"],
		["big.txt", Buffer.alloc(30 * 1024, "x"), "reference"],
		["bin.dat", Buffer.from([255, 0, 1, 2, 3, 4]), "reference"],
	];
	const attachments = files.map(([name, data]) => ({ name, path: "", fileData: data.toString("base64"), size: data.length }));
	assert.equal(await wire.turn("看看这些文件", { attachments }), "upload received");
	assert.equal(c.requests.length, 1);
	const sent = textOf(c.requests[0].messages.findLast(m => m.role === "user"));
	const user = await wire.wait(() => wire.messages.find(m => m.role === "user" && m.entryId), "persisted upload entry");
	assert.equal(user.questionText.trim(), "看看这些文件");
	assert.equal(user.userAttachments?.length, 3);
	const root = join(c.data, "uploads", c.clientId);
	assert.equal((await readdir(root)).length, files.length);
	for (const [index, [name, data, mode]] of files.entries()) {
		const card = user.userAttachments[index];
		assert.equal(card.mode, mode);
		assert(card.path.startsWith(root.replaceAll("\\", "/") + "/") && card.path.endsWith("-" + name));
		assert.deepEqual(card.nativeRef, { entryId: user.entryId, index });
		assert.deepEqual(await readFile(card.path), data);
		if (mode === "inline") {
			assert.equal(card.preview, data.toString());
			assert(sent.includes(data.toString()) && sent.includes(card.path));
		} else {
			assert(sent.includes('<file path="' + card.path + '" size="' + data.length + '" />'));
			assert(!sent.includes(data.toString()));
		}
	}
	assert(!sent.includes(files[2][1].toString("base64")));
});
