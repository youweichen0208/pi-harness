// Drive a fresh session through hello, root listing and the scoped media URL.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("workspace-media", async c => {
	const bytes = await readFile(new URL("../build/icon.png", import.meta.url));
	const path = "示例 image.png";
	await writeFile(join(c.cwd, path), bytes);
	const wire = await c.start();
	const root = await wire.request({ type: "list_files" }, e => e.type === "files");
	assert.equal(root.cwd, c.cwd);
	assert(root.entries.some(entry => entry.name === path));
	const url = new URL("/api/file", c.url);
	url.search = new URLSearchParams({ path, cwd: c.cwd, clientId: c.clientId });
	const response = await fetch(url);
	assert.equal(response.status, 200);
	assert.match(response.headers.get("content-type"), /^image\/png/);
	assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
	url.searchParams.delete("clientId");
	assert.equal((await fetch(url)).status, 403);
}, { noRequests: true });
