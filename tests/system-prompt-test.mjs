import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";
import { nonce } from "./lib/omp-case-utils.mjs";

await offlineCase("system-prompt", async c => {
	const first = nonce(), next = nonce(), foreign = nonce();
	const agents = join(c.cwd, "AGENTS.md");
	await writeFile(agents, "Project convention " + first);
	const sibling = join(c.cwd, "..", "other-project");
	await mkdir(sibling);
	await writeFile(join(sibling, "AGENTS.md"), "Other project " + foreign);
	c.reply = () => "Acknowledged";
	const wire = await c.start();
	const conversationId = wire.id;
	async function instructions() {
		const start = wire.events.length;
		wire.send({ type: "get_settings" });
		return wire.wait(() => wire.events.slice(start).find(e => e.type === "settings_state")?.settings.effectiveSystemPrompt, "native prompt");
	}
	const initial = await instructions();
	assert(initial.includes(first) && !initial.includes(foreign), "Project context missing or unrelated context leaked");
	await writeFile(agents, "Project convention " + next);
	assert.equal(await instructions(), initial, "Showing the active prompt should not reload files");
	wire.send({ type: "session_reopen", conversationId, reqId: "reopen" });
	const reopened = await wire.wait(() => wire.events.find(e => e.type === "tree_navigate_result" && e.reqId === "reopen"), "reload");
	assert.equal(reopened.status, "ok");
	assert.equal(wire.id, conversationId);
	const updated = await instructions();
	assert(updated.includes(next) && !updated.includes(first));
	assert.equal(await readFile(agents, "utf8"), "Project convention " + next);
	assert.equal(c.requests.length, 0, "Inspecting the loaded prompt must not run the model");
	assert.equal(await wire.turn("Acknowledge the project conventions."), "Acknowledged");
	assert.equal(c.requests.length, 1);
	const system = JSON.stringify(c.requests[0].system);
	assert(system.includes(next) && !system.includes(first) && !system.includes(foreign));
	c.evidence.push("active OMP context, explicit reload in same conversation, updated provider instructions");
});
