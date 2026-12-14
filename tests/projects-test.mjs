import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("project-order", async c => {
	const second = join(c.cwd, "..", "second");
	await mkdir(second);
	let wire = await c.start();
	async function list() {
		const reply = await wire.request({ type: "list_projects" }, e => e.type === "projects");
		return reply.projects.map(p => p.path);
	}
	const before = await list();
	assert(before.includes(c.cwd));
	await wire.selectWorkspace(second);
	assert.deepEqual(await list(), [second, ...before]);
	await wire.selectWorkspace(c.cwd);
	assert.deepEqual(await list(), [c.cwd, second, ...before.filter(path => path !== c.cwd)]);
	await wire.selectWorkspace(second);
	wire = await c.restart();
	assert.equal(wire.state.cwd, second);
	assert.deepEqual(await list(), [second, ...before]);
}, { noRequests: true });
