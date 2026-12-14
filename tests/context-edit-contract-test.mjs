import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { offlineCase } from "./lib/omp-suite.mjs";
import { call, nonce, read } from "./lib/omp-case-utils.mjs";
import { resultFor, textOf, toolCalls } from "./lib/omp-workbench.mjs";

await offlineCase("hashline", async c => {
	const name = "case.txt", path = join(c.cwd, name);
	const contents = value => 'selected = "' + value + '"\nuntouched = true\n';
	const initial = "original", external = "external", intended = "corrected";
	const disk = () => readFile(path, "utf8");
	await writeFile(path, contents(initial));
	let old;
	c.reply = async (body, n) => {
		const last = JSON.stringify(body.messages.at(-1));
		const tag = () => {
			const match = last.match(/case\.txt#([A-F0-9]{4})/);
			assert(match, "Read did not expose a Hashline snapshot: " + last.slice(0, 300));
			return match[1];
		};
		const edit = hash => call("edit", { input: "[case.txt#" + hash + ']\nPUT 1.=1:\n+selected = "' + intended + '"' });
		switch (n) {
			case 1: return read(name);
			case 2:
				assert(last.includes(initial));
				old = tag();
				await writeFile(path, contents(external));
				return edit(old);
			case 3:
				assert.equal(await disk(), contents(external), "Stale Hashline overwrote a concurrent edit");
				assert(last.includes(external), "Missing diagnostic for the new line: " + last.slice(0, 300));
				return read(name);
			case 4:
				assert.notEqual(tag(), old);
				return edit(tag());
			case 5: return read(name);
			case 6:
				assert(last.includes(intended));
				return "recovered";
			case 7: return "large input delivered";
			case 8: return "restored";
		}
	};
	const wire = await c.start({ settings: { edit: { mode: "hashline" }, compaction: { enabled: false } } });
	const settings = await readFile(join(c.profile, "config.yml"), "utf8");
	assert.equal(await wire.turn("Correct the stale edit after re-reading the file."), "recovered");
	assert.equal(await disk(), contents(intended));
	const bad = resultFor(wire.messages, "edit", { failed: true, contains: external });
	const good = resultFor(wire.messages, "edit");
	assert.notEqual(bad.toolCallId, good.toolCallId);
	assert(wire.messages.indexOf(bad) < wire.messages.indexOf(good));
	assert.equal(toolCalls(wire.messages).length, 5);
	assert(textOf(resultFor(wire.messages, "read", { contains: intended })).includes("untouched"));
	c.evidence.push("stale Hashline failed without a write, refreshed tag succeeded, verified disk and readback");

	const large = "oversized input ".repeat(40000) + nonce();
	assert.equal(await wire.turn(large), "large input delivered");
	assert.equal(c.requests.length, 7);
	assert(JSON.stringify(c.requests.at(-1).messages.at(-1)).includes(large));
	// v19.5.1 session-persistence.ts caps each string at 500,000
	// characters including its notice. Verify the exact retained data on
	// disk and after a cold restart, independently of the active in-memory view.
	const notice = "\n\n[Session persistence truncated large content]";
	const persisted = large.slice(0, 500000 - notice.length) + notice;
	const jsonl = await readFile(wire.state.sessionFile, "utf8");
	assert(jsonl.includes(JSON.stringify(persisted)), "Unexpected native persistence limit or missing marker");
	const preview = wire.messages.findLast(m => m.role === "user").content[0];
	assert(!preview.truncated && (preview.text === large || preview.text === persisted), "Unexpected workbench cutoff");
	const reopened = await c.restart();
	assert.equal(reopened.id, wire.id);
	const restoredInput = reopened.messages.findLast(m => m.role === "user").content[0];
	assert(!restoredInput.truncated && restoredInput.text === persisted, "Missing native truncation notice after reopening");
	assert.equal(await reopened.turn("Check the previous input."), "restored");
	assert.equal(c.requests.length, 8);
	assert(JSON.stringify(c.requests.at(-1).messages).includes(JSON.stringify(persisted)), "Stored input lost on cold reopen");
	assert.equal(await readFile(join(c.profile, "config.yml"), "utf8"), settings);
	c.evidence.push("full first request and original OMP text including its 500k notice after cold reopen");

	// The persistence limit applies to a single string, not the sum of
	// earlier turns. Verify every character after restart, not just markers.
	const prior = reopened.id;
	reopened.send({ type: "new_chat" });
	await reopened.wait(() => reopened.id !== prior && reopened.state.omp.ready && !reopened.messages.length, "empty history");
	const segments = [0, 1, 2].map(i => nonce() + ("行" + i).repeat(165000) + nonce());
	c.reply = () => "received";
	for (const segment of segments) await reopened.turn(segment);
	const saved = await readFile(reopened.state.sessionFile, "utf8");
	for (const segment of segments) assert(saved.includes(JSON.stringify(segment)), "An individual segment was truncated on disk");
	const restored = await c.restart();
	assert.equal(restored.id, reopened.id);
	assert.equal(restored.state.sessionFile, reopened.state.sessionFile);
	await restored.turn("Check the three previous segments.");
	const final = JSON.stringify(c.requests.at(-1).messages);
	let index = -1;
	for (const segment of segments) {
		assert(restored.messages.some(m => m.role === "user" && textOf(m) === segment), "Edited text would not round-trip");
		const next = final.indexOf(segment);
		assert(next > index, "A restored segment was missing or reordered");
		index = next;
	}
	assert.equal(c.requests.length, 12, "Cold restart repeated an earlier prompt");
	c.evidence.push("three separately submitted strings totalling 990096 characters fully preserved across cold restart");
});
