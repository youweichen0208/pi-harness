import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";
import { mcpFixture } from "./lib/pi-mcp-fixture.mjs";
import { call, nonce } from "./lib/pi-case-utils.mjs";
import { resultFor, toolName } from "./lib/pi-workbench.mjs";

await offlineCase("mcp-recovery", async c => {
	const { code, log } = await mcpFixture(c, { failOnce: true });
	const configPath = join(c.profile, "mcp.json");
	const config = await readFile(configPath, "utf8");
	let name;
	c.reply = (body, n) => {
		const last = JSON.stringify(body.messages.at(-1));
		if (n === 1) {
			name = toolName(body.tools.find(t => t.name.endsWith("fixture_code"))?.name);
			assert(name);
			assert(!JSON.stringify(body).includes(code));
			return call(name, {});
		}
		if (n === 2) {
			assert(last.includes("Fixture temporarily unavailable"));
			return call(name, {});
		}
		if (n === 3) {
			assert(last.includes(code));
			return code;
		}
	};
	const wire = await c.start();
	assert.equal(await wire.turn("Ask the fixture for its code, retry once if unavailable."), code);
	const bad = resultFor(wire.messages, name, { failed: true, contains: "temporarily unavailable" });
	const good = resultFor(wire.messages, name, { contains: code });
	assert.notEqual(bad.toolCallId, good.toolCallId);
	assert.equal((await readFile(log, "utf8")).match(/tools\/call fixture_code/g)?.length, 2);
	assert.equal(await readFile(configPath, "utf8"), config);
	c.evidence.push("MCP failure and retry observed by both peers, no configuration mutation");
});

// Ordinary chat has no SDK knowledge mode. A historical evidence id cannot
// grant a read or fall back to a caller-supplied path.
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
