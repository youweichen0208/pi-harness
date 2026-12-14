// Ordinary chat has no SDK knowledge mode. A historical evidence id cannot
// grant a read or fall back to a caller-supplied path.
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { offlineCase } from "./lib/omp-suite.mjs";
import { nonce } from "./lib/omp-case-utils.mjs";
import { toolName } from "./lib/omp-workbench.mjs";

await offlineCase("knowledge-boundary", async c => {
	const marker = nonce();
	await writeFile(join(c.cwd, "example.txt"), marker);
	c.reply = () => "No sources requested.";
	const wire = await c.start();
	const requestId = "old-citation";
	wire.send({ type: "read_file", conversationId: wire.id, requestId, cwd: c.cwd, path: "example.txt",
		evidenceId: "ev_" + "a".repeat(32), line: 1 });
	const denied = await wire.wait(() => wire.events.find(e => e.requestId === requestId), "unavailable citation");
	assert.equal(denied.type, "file_result");
	assert.equal(denied.ok, false);
	assert.equal(denied.errorCode, "evidence_unavailable");
	assert.equal(await wire.turn("Answer directly without using tools."), "No sources requested.");
	const declared = c.requests[0].tools.map(t => toolName(t.name));
	assert(declared.includes("bash") && declared.includes("write"));
	assert(!declared.some(name => /^(knowledge_|source_)/.test(name)));
	assert(!JSON.stringify(c.requests).includes(marker));
	assert(!JSON.stringify(wire.events).includes(marker));
	c.evidence.push("ordinary tool set, unauthorized historical citation refused");
});
