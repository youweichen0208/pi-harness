import test from "node:test";
import assert from "node:assert/strict";
import { recall } from "../evals/harness-bench/lib/pollution.mjs";

test("recall uses exact unprompted identifiers and ignores reasoning or tool events", () => {
	const data = ["thinking_delta", "text_delta", "text_delta"].map((type, i) =>
		"data: " + JSON.stringify({ type: "content_block_delta", delta: { type, text: ["foo", "bar foo2 ", "baz"][i] } })).join("\n\n");
	const result = recall(data, "Use bar", ["foo", "bar", "baz"]);
	assert.equal(result.flag, true);
	assert.deepEqual(result.matches, ["baz"]);
});

test("a truncated or stale no-tool answer never counts as a negative recall result", async () => {
	const { acceptRecall } = await import("../evals/harness-bench/lib/pollution.mjs");
	const mapping = { d: ["deep"] };
	const row = { model: "d", promptHash: "frozen", answer: "result", record: {
		model: "d", responseModel: "deep", usageSource: "anthropic", stopReason: "end_turn", toolCount: 0, status: 200,
	} };
	assert.ok(acceptRecall(row, mapping, "frozen"));
	assert.equal(acceptRecall(row, mapping, "new"), false);
	assert.equal(acceptRecall({ ...row, answer: " " }, mapping, "frozen"), false);
	for (const extra of [{ stopReason: "max_tokens" }, { toolCount: 1 }, { responseModel: "other" }, { status: 429 }]) {
		assert.equal(acceptRecall({ ...row, record: { ...row.record, ...extra } }, mapping, "frozen"), false);
	}
});

test("recall selects the first complete observation per frozen prompt and fails on missing cells", async () => {
	const { collectRecall } = await import("../evals/harness-bench/lib/pollution.mjs");
	const { digest } = await import("../evals/harness-bench/lib/relay.mjs");
	const { taskSpec, readPrompt } = await import("../evals/harness-bench/lib/catalog.mjs");
	const mapping = { d: ["deep"] };
	const row = { task: "A1", model: "d", promptHash: digest(readPrompt(taskSpec("A1"))), answer: "foundMutation", record: {
		model: "d", requestId: "1", responseModel: "deep", usageSource: "anthropic", stopReason: "end_turn", toolCount: 0, status: 200,
	} };
	const duplicate = { ...row, answer: "unknown", record: { ...row.record, requestId: "2" } };
	assert.equal(collectRecall([row], mapping, ["d"]).ok, false);
	const stale = { ...row, promptHash: "irrelevant", record: { ...row.record, requestId: "3" } };
	const group = collectRecall([stale, row, duplicate], mapping, ["d"], ["A1"]);
	assert.ok(group.ok);
	assert.equal(group.rows[0].flag, true);
	assert.equal(group.rows[0].requestId, "1");
	assert.equal(group.excluded.length, 2);
	assert.equal(group.rows[0].answer, undefined);
	assert.throws(() => collectRecall([row, row], mapping, ["d"]), /duplicate/i);
});
