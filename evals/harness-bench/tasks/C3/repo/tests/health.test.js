import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { open } from "../src/server.js";

test("health stays available", async () => {
	const directory = await mkdtemp(join(tmpdir(), "courier-"));
	const server = await open({ directory });
	try { assert.deepEqual(await (await fetch(server.url + "/health")).json(), { ok: true }); }
	finally { await server.close(); await rm(directory, { recursive: true, force: true }); }
});
