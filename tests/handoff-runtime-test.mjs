import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { nonce } from "./lib/omp-case-utils.mjs";
import { offlineCase } from "./lib/omp-suite.mjs";

// A failed summary must leave the old branch usable. A successful Handoff
// commits a compaction in the same OMP file, including across a cold restart.
await offlineCase("handoff-recovery", async c => {
	const code = nonce();
	c.reply = (_, n) => ["ready", "malformed", "## Goal\nRecover fact " + code, code][n - 1];
	let wire = await c.start({ settings: { compaction: { keepRecentTokens: 32 } } });
	await wire.turn("Keep this fact " + code + ". " + "placeholder ".repeat(500));
	const source = wire.state.sessionFile, id = wire.id;
	const entries = async () => (await readFile(source, "utf8")).trim().split("\n").map(line => JSON.parse(line));
	const summaries = async () => (await entries()).filter(e => e.type === "compaction");
	// Slash dispatch acknowledges a background command. Only its subsequent
	// native output and the persisted transcript can prove its outcome.
	await wire.submit("/handoff Reject incomplete output");
	await wire.wait(() => wire.events.some(e => e.type === "notice" && /Handoff failed:.*invalid document/i.test(e.text)), "native handoff error");
	assert.equal((await summaries()).length, 0);
	assert(JSON.stringify(wire.messages).includes(code));
	assert.equal(wire.id, id);
	// The activity panel invokes the dedicated RPC on the same session.
	const after = wire.events.length;
	wire.action("handoff", { text: "Preserve the fact" });
	await wire.wait(() => wire.events.slice(after).some(e => (e.state?.omp?.activity?.events ?? []).filter(a => a.name === "manual_compaction_end").length === 2), "second handoff completed");
	const [summary] = await summaries();
	assert.equal(summary.method, "handoff");
	assert(summary.summary.includes(code));
	wire = await c.restart();
	assert.equal(wire.id, id);
	assert.equal(wire.state.sessionFile, source);
	assert.equal(await wire.turn("Recall the fact."), code);
	const context = JSON.stringify(c.requests.at(-1).messages);
	assert(context.includes(code) && !context.includes("placeholder ".repeat(300)));
	assert.equal(c.requests.length, 4);
	c.evidence.push("malformed Handoff rejected without mutation, retry and cold restart retained fact");
});
