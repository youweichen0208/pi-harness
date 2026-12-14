import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("preview", async c => {
	const samples = {
		"notes.weird": "hello from an unknown extension\nline2\n",
		"data.jsonl": '{"k":1}\n',
		"app.zip": Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02]),
		"mixed.txt": Buffer.from([0x61, 0x62, 0x00, 0x63]),
		"pixel.png": Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"),
		"empty.bin": "",
	};
	for (const [path, content] of Object.entries(samples)) await writeFile(join(c.cwd, path), content);
	const wire = await c.start();
	for (const [path, content] of Object.entries(samples)) {
		const requestId = randomUUID();
		const file = await wire.request({ type: "read_file", path, cwd: wire.state.cwd, requestId },
			e => e.type === "file_content" && e.requestId === requestId);
		assert.equal(file.path, path);
		if (typeof content === "string") {
			assert.equal(file.kind, "text");
			assert(!file.binary);
			assert.equal(file.text, content);
		} else if (path === "pixel.png") {
			assert.equal(file.kind, "image");
			assert.equal(file.binary, true);
			assert.equal(file.text, "");
		} else {
			assert.equal(file.binary, true);
			assert.match(file.text, path === "mixed.txt" ? /61 62 00 63/ : /50 4b 03 04/);
		}
	}
	c.evidence.push("text, empty file, JSONL, binary/NUL hex dump and metadata-only image");
}, { noRequests: true });
