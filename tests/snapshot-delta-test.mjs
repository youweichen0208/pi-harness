import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { read } from "./lib/omp-case-utils.mjs";
import { offlineCase } from "./lib/omp-suite.mjs";

await offlineCase("snapshot-delta", async c => {
	await writeFile(join(c.cwd, "sample.txt"), "delta content");
	const firstReply = Promise.withResolvers(), finalReply = Promise.withResolvers();
	c.reply = (_, n) => n === 1 ? firstReply.promise : finalReply.promise;
	const wire = await c.start();
	const full = () => wire.request({ type: "get_state" }, m => m.type === "snapshot");
	const turn = wire.turn("Read sample.txt then produce one answer");
	turn.catch(() => {});
	let first;
	try {
		// A complete fast turn can legitimately fit inside the snapshot debounce.
		// Anchor a full snapshot during the turn, then hold the next provider step
		// until the actual appended tool result has been delivered as a delta.
		await wire.wait(() => c.requests.length === 1 && wire.messages.some(m => m.role === "user"), "held user prompt");
		first = await full();
		assert(Array.isArray(first.state.messages) && Number.isInteger(first.state.rev));
		firstReply.resolve(read("sample.txt"));
		await wire.wait(() => c.requests.length === 2 && wire.events.some(m => m.type === "snapshot_delta" &&
			m.baseRev >= first.state.rev && m.appended.some(a => a.role === "toolResult" && a.toolName === "read" && !a.isError)), "appended read result");
	} finally {
		firstReply.resolve(read("sample.txt"));
		finalReply.resolve("A real fixture answer");
	}
	assert.equal(await turn, "A real fixture answer");
	const last = await full();
	let rev, messages, deltas = 0;
	for (const msg of wire.events.slice(wire.events.indexOf(first), wire.events.indexOf(last) + 1)) {
		if (msg.type === "snapshot") {
			if (rev !== undefined) assert(msg.state.rev > rev);
			if (msg === last) assert.deepEqual(msg.state.messages, messages);
			rev = msg.state.rev;
			messages = [...msg.state.messages];
		} else if (msg.type === "snapshot_delta") {
			assert.equal(msg.baseRev, rev);
			assert(msg.rev > rev);
			assert.equal(msg.state.rev, msg.rev);
			assert.equal("messages" in msg.state, false);
			assert(Array.isArray(msg.appended));
			messages.push(...msg.appended);
			rev = msg.rev;
			deltas++;
		}
	}
	assert(deltas > 0, "Expected incremental delivery");
	assert(messages.some(m => m.role === "assistant"));
	c.evidence.push("get_state, ordered delta revisions, reconstructed messages and full refresh agree");
});
