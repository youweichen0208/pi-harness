import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";

await offlineCase("export", async c => {
	c.reply = () => "EXPORT_DONE";
	const first = await c.start();
	assert.equal(await first.turn("Produce the export fixture."), "EXPORT_DONE");
	const owner = first.id;
	const other = await c.connect({ clientId: "export-other" });
	await other.ready(c.model);
	const files = () => readdirSync(join(c.data, "pi", "exports"));
	const prepare = async () => {
		const at = first.events.length;
		await first.submit("/export jsonl");
		const entry = await first.wait(() => first.events.slice(at).find(e => e.type === "session_export"), "JSONL download");
		assert.equal(entry.sessionId, owner);
		assert.deepEqual(files(), [entry.token + ".jsonl"]);
		return overrides => c.url + "/api/session-export?" + new URLSearchParams({
			clientId: c.clientId, conversationId: owner, sessionId: owner, token: entry.token, ...overrides,
		});
	};
	const url = await prepare();
	// Check the owner while the token is still fresh.
	for (const change of [{ clientId: "export-other" }, { sessionId: other.id }, { conversationId: other.id }]) {
		assert.equal((await fetch(url(change))).status, 404);
	}
	const concurrent = await Promise.all([fetch(url()), fetch(url())]);
	assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 404]);
	assert((await concurrent.find(r => r.ok).text()).includes("EXPORT_DONE"));
	assert.equal((await fetch(url())).status, 404);
	await first.wait(() => !files().length, "single-use cleanup", 3000);
	const cancelled = await prepare();
	const response = await fetch(cancelled());
	assert.equal(response.status, 200);
	await response.body.cancel();
	assert.equal((await fetch(cancelled())).status, 404);
	await first.wait(() => !files().length, "cancelled download cleanup", 3000);
	const stale = await prepare();
	first.send({ type: "new_chat" });
	await first.wait(() => first.id !== owner && first.state.runtime.ready, "new chat");
	assert.equal((await fetch(stale())).status, 404);
	await first.wait(() => !files().length, "undownloaded export removal on session switch", 3000);
	first.send({ type: "switch_conversation", id: owner });
	await first.wait(() => first.id === owner && first.state.runtime.ready, "original conversation");
	assert.equal((await fetch(stale())).status, 404, "Switching back revived an expired export");
	assert.equal(c.requests.length, 1);
	c.evidence.push("ownership, one concurrent delivery, replay, cancellation and switch cleanup");
});
