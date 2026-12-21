import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../evals/harness-bench/lib/ledger.mjs";
import { design } from "../evals/harness-bench/lib/design.mjs";

const [block] = design({ suite: "P3-W1" });
function create(t) {
	const dir = mkdtempSync(join(tmpdir(), "wave-db-"));
	const open = () => new Ledger(dir, { experiment: "x", blocks: [block], budget: 2 });
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return open;
}
test("crash leaves charged dispatches intact, skips delivered attempts and preserves their artifacts", t => {
	const open = create(t);
	const db = open();
	assert.throws(() => open(), /locked|owner|active|busy/);
	const [one, two] = db.pending(block);
	const a = db.start(one);
	db.dispatch(a, { stage: 1, requestId: "a" });
	db.respond({ requestId: "a", status: 200, usage: { input: 1 } });
	db.finish(a, { status: "completed" });
	const b = db.start(two);
	db.dispatch(b, { stage: 1, requestId: "b" });
	db.close();
	const again = open();
	try {
		assert.equal(again.spent, 2);
		assert.equal(again.history().filter(a => a.status === "interrupted").length, 1);
		assert.ok(!again.pending(block).some(j => j.label === one.label));
		const retry = again.start(again.pending(block).find(j => j.label === two.label));
		assert.equal(retry.position, 3);
		assert.equal(retry.attempt, 2);
		assert.throws(() => again.dispatch(retry, { requestId: "c" }), /budget/);
		assert.notEqual(b.dir, retry.dir);
	} finally { again.close(); }
});
test("only eligible failures count as retries, a third failed attempt replaces the entire block with the same row", t => {
	const db = create(t)();
	try {
		const [one, two] = db.pending(block);
		db.finish(db.start(one), { status: "failed", failure: "model" });
		for (let attempt = 1; attempt <= 3; attempt++) {
			const job = db.start(db.pending(block).find(j => j.label === two.label));
			assert.equal(job.attempt, attempt);
			db.finish(job, { status: "failed", failure: "gateway" });
			const decision = db.assess(block);
			assert.equal(decision.replace, attempt === 3);
		}
		const fresh = db.replacements()[0];
		assert.equal(fresh.row, block.row);
		assert.notEqual(fresh.seed, block.seed);
		assert.equal(db.pending(fresh).length, 10);
		assert.equal(db.finalAttempts().length, 0);
	} finally { db.close(); }
});
test("three arms needing retries do not void a block, four do", t => {
	const db = create(t)();
	try {
		const jobs = db.pending(block);
		for (const [i, job] of jobs.slice(0, 4).entries()) {
			db.finish(db.start(job), { status: "failed", failure: "environment" });
			assert.equal(db.assess(block).replace, i === 3);
		}
	} finally { db.close(); }
});
