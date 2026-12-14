// Isolated replacement for the manual set_cwd / read_file probe on a running workbench.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("switched-file-preview", async c => {
	const second = join(c.cwd, "..", "second");
	await mkdir(second);
	const path = "README.md";
	const text = "# Switched to second project\n";
	await writeFile(join(c.cwd, path), "initial root");
	await writeFile(join(second, path), text);
	const wire = await c.start();
	assert.equal(await wire.selectWorkspace(second), second);
	const preview = await wire.request({ type: "read_file", path, requestId: "second-preview" },
		e => e.type === "file_content" && e.requestId === "second-preview");
	assert.equal(preview.cwd, second);
	assert.equal(preview.kind, "text");
	assert.equal(preview.truncated, false);
	assert.equal(preview.text, text);
	const url = new URL("/api/file", c.url);
	url.search = new URLSearchParams({ clientId: c.clientId, cwd: c.cwd, path, download: "1" });
	assert.equal((await fetch(url)).status, 409);
	url.searchParams.set("cwd", second);
	const response = await fetch(url);
	assert.equal(response.status, 200);
	assert.equal(await response.text(), text);
}, { noRequests: true });
