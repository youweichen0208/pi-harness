import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { design } from "../evals/harness-bench/lib/design.mjs";
import { Ledger } from "../evals/harness-bench/lib/ledger.mjs";
import { UpstreamPool } from "../evals/harness-bench/lib/budget.mjs";
import { runAttempt, rescoreStage } from "../evals/harness-bench/lib/driver.mjs";

for (const arm of ["N", "H111"]) test(arm + " four stages preserve one session and regrade incrementally", { timeout: 180000 }, async t => {
	const dir = mkdtempSync(join(tmpdir(), "pi-four-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const blocks = design({ tasks: ["C3"], models: ["fixture"], matrix: [arm] });
	const db = new Ledger(dir, { experiment: "unit", blocks, budget: 100 });
	try {
		const attempt = db.start(db.pending(blocks[0])[0]);
		const result = await runAttempt(attempt, { ledger: db, pool: new UpstreamPool(2, 100), mode: "dry-run", tokenLimits: { L6: 3000 } });
		assert.equal(result.status, "completed", JSON.stringify(result));
		assert.equal(db.spent, 8);
		const ids = [];
		for (const s of [1, 2, 3, 4]) {
			const out = join(attempt.dir, "s" + s);
			const summary = JSON.parse(readFileSync(join(out, "summary.json")));
			ids.push(JSON.parse(readFileSync(join(out, "session.jsonl"), "utf8").split("\n")[0]).id);
			assert.equal(summary.requests.total, 2);
			assert.ok(summary.audit.ok, JSON.stringify(summary.audit));
			assert.ok(summary.hygiene.clean, JSON.stringify(summary.hygiene));
			assert.equal(summary.outcome.score, 1);
			assert.ok(existsSync(join(out, "changes.patch")));
			assert.equal(summary.snapshots.checkpoints.length, 4);
			assert.equal((await rescoreStage(out)).score, summary.outcome.score);
		}
		assert.equal(new Set(ids).size, 1);
	} finally { db.close(); }
});

test("scorer queue and evaluation cannot time out a settled submission", { timeout: 120000 }, async t => {
	const dir = mkdtempSync(join(tmpdir(), "pi-grade-time-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const blocks = design({ tasks: ["K1"], models: ["fixture"], matrix: ["N"] });
	const db = new Ledger(dir, { experiment: "grade-time", blocks, budget: 100 });
	try {
		const attempt = db.start(db.pending(blocks[0])[0]);
		const now = performance.now.bind(performance);
		let delay = 0;
		t.mock.method(performance, "now", () => now() + delay);
		const graders = { async acquire() { delay += blocks[0].ms * 2; return () => {}; } };
		const result = await runAttempt(attempt, { ledger: db, pool: new UpstreamPool(2, 100), mode: "dry-run", graders });
		const summary = JSON.parse(readFileSync(join(attempt.dir, "s1/summary.json"), "utf8"));
		assert.equal(summary.end, "done");
		assert.ok(summary.timing.agentMs < blocks[0].ms);
		assert.ok(summary.outcome.ok && summary.audit.ok);
		assert.equal(summary.failure, null);
		assert.equal(summary.requests.exhausted, false);
		assert.equal(result.status, "completed");
	} finally { db.close(); }
});

for (const arm of ["N", "H111"]) test(arm + " startup is outside the agent budget and a true timeout still yields a scored patch", { timeout: 120000 }, async t => {
	const dir = mkdtempSync(join(tmpdir(), "pi-stage-time-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const blocks = design({ tasks: ["K1"], models: ["fixture"], matrix: [arm] });
	const db = new Ledger(dir, { experiment: "timeout", blocks, budget: 100 });
	try {
		const attempt = db.start(db.pending(blocks[0])[0]);
		const result = await runAttempt(attempt, { ledger: db, pool: new UpstreamPool(2, 100), mode: "dry-run", timeoutMs: 1 });
		assert.equal(result.failure, "timeout", JSON.stringify(result));
		const out = join(attempt.dir, "s1");
		const summary = JSON.parse(readFileSync(join(out, "summary.json"), "utf8"));
		assert.equal(summary.requests.exhausted, true);
		assert.equal(summary.strict, false);
		assert.ok(summary.timing.agentMs >= 1 && summary.timing.coldStartMs > 1);
		assert.ok(existsSync(join(out, "changes.patch")));
		assert.equal(JSON.parse(readFileSync(join(out, "score.json"), "utf8")).score, summary.outcome.score);
	} finally { db.close(); }
});
