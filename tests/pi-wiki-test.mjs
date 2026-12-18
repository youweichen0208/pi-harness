import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";
import { call } from "./lib/pi-case-utils.mjs";
import { requestToolNames } from "./lib/pi-workbench.mjs";

await offlineCase("Wiki tool scope, versioned replacement and disk history", async c => {
	const file = join(c.cwd, "note.md"), outside = join(c.home, "outside.md");
	writeFileSync(file, "# Checked\n");
	writeFileSync(outside, "# Private\n");
	let version;
	const allowed = ["wiki_list_documents", "wiki_read", "wiki_search", "wiki_write"];
	c.reply = (body, n) => {
		assert.deepEqual(requestToolNames(body).sort(), allowed);
		const input = JSON.stringify(body.messages);
		assert(!input.includes("# Private"));
		if (n === 1) return call("wiki_read", { path: "note.md" });
		if (n === 2) {
			assert(input.includes("# Checked"));
			version = input.match(/[a-f0-9]{64}/)?.[0];
			assert(version);
			return call("wiki_write", { path: "note.md", text: "# Changed", version });
		}
		if (n === 3) return call("wiki_write", { path: "note.md", text: "# Stale", version });
		if (n === 4) return call("wiki_read", { path: "../home/outside.md" });
		return "done";
	};
	let wire = await c.start({ entry: "wiki", cycleModels: true });
	assert(wire.state.wiki);
	assert.equal(await wire.turn("/plan"), "done");
	assert.equal(readFileSync(file, "utf8"), "# Changed");
	assert.equal(readFileSync(outside, "utf8"), "# Private\n");
	assert.equal(wire.messages.filter(m => m.role === "toolResult" && m.isError).length, 2);
	assert(!wire.state.plan);
	const first = wire.state.runtime.runtimeId, id = wire.id;
	wire.send({ type: "set_model", conversationId: wire.id, modelId: "fixture/" + c.model + "-second" });
	await wire.wait(() => wire.state.model?.id.endsWith("-second") && wire.state.runtime.runtimeId && wire.state.runtime.runtimeId !== first, "new isolated model");
	const peer = await c.connect({ clientId: randomUUID(), wikiCwd: c.cwd });
	await peer.ready();
	assert.notEqual(peer.id, wire.id);
	const rejected = await fetch(c.url + "/api/wiki", { method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ action: "chat-open", clientId: peer.state.clientId, conversationId: peer.id, cwd: c.cwd, id }) });
	assert.equal(rejected.status, 400);
	wire = await c.restart(undefined, { entry: "wiki" });
	assert.equal(wire.id, id);
	assert(wire.state.runtime.readOnly);
	assert(wire.state.model?.id.endsWith("-second"));
	assert.equal(wire.messages.filter(m => m.role === "toolResult").length, 4);
	assert.equal(c.requests.length, 5);
});
