import test from "node:test";
import assert from "node:assert/strict";
import { arms, williams, design, size, batches } from "../evals/harness-bench/lib/design.mjs";

test("the r3 design has exactly the preregistered runs, stages and request ceilings", () => {
	const expected = { P0: [6, 24, 7200], P1: [108, 162, 56160], "P3-W1": [972, 1296, 466560], "P3-R": [54, 54, 16200],
		K: [162, 162, 33480], P4: [204, 231, 74280], all: [1506, 1929, 653880] };
	for (const [suite, [runs, stages, requests]] of Object.entries(expected)) {
		const blocks = design({ suite, seed: 42 });
		assert.deepEqual(size(blocks), { runs, stages, requests });
		assert.equal(new Set(blocks.map(b => b.id)).size, blocks.length);
	}
	const reset = design({ suite: "P3-R" });
	assert.deepEqual(new Set(reset.map(b => b.stages[0])), new Set([2, 3, 4]));
	assert.ok(reset.every(b => b.track === "reset" && b.stages.length === 1));
});
test("ten-position Williams rows balance positions and every directed immediate predecessor", () => {
	const matrix = williams(48);
	assert.deepEqual(matrix, williams(48));
	assert.notDeepEqual(matrix, williams(47));
	const pairs = new Set();
	for (const [i, row] of matrix.entries()) {
		assert.deepEqual(new Set(row), new Set(arms));
		assert.equal(new Set(matrix.map(r => r[i])).size, 10);
		for (let j = 1; j < row.length; j++) pairs.add(row[j-1] + ":" + row[j]);
	}
	assert.equal(pairs.size, 90);
});
test("repetition slices complete before subsequent slices, pilots remain paired and 4–5 use three arms", () => {
	const rows = design({ suite: "P3-W1" });
	assert.deepEqual(rows.map(b => b.repeat), rows.map(b => b.repeat).sort());
	assert.ok(rows.filter(b => b.repeat > 3).every(b => b.variants.map(v => v.arm).sort().join() === "C,H111,N"));
	for (const n of [2, 3, 4]) {
		const parts = batches(rows[0].variants, n);
		assert.ok(parts.every(p => p.length >= 2 && p.length <= n));
		assert.deepEqual(parts.flat(), rows[0].variants);
	}
	assert.throws(() => design({ suite: "P2" }));
});
