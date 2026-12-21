import test from "node:test";
import assert from "node:assert/strict";
import { design } from "../evals/harness-bench/lib/design.mjs";
import { taskDecisions } from "../evals/harness-bench/lib/decisions.mjs";

const freeze = { ok: true, fingerprint: "test-only", p0: "p0", seed: 20261219, duration: { maxRepeat: { K: 2, P4: 3 } } };
function sample(suite) {
	const blocks = design({ suite }).filter(b => b.repeat <= (freeze.duration.maxRepeat[suite] ?? 5));
	const manifest = { suite, experiment: suite, mode: "live", freeze: freeze.fingerprint, p0: freeze.p0, seed: freeze.seed, blocks };
	const runs = blocks.flatMap(b => b.variants.map(v => ({
		...b, ...v, experiment: suite, mode: "live", valid: true, audited: true,
		score: .25 + (v.arm[1] === "1" ? .2 : 0) + (v.arm[2] === "1" ? .1 : 0) + (b.repeat > 3 && v.arm === "H111" ? .05 : 0),
	})));
	return { manifest, runs };
}
test("task decisions use balanced primary effects and keep C3 frontend evidence separate from four-stage delivery", () => {
	const { runs } = sample("P3-W1");
	const rows = runs.filter(r => r.task === "C3").map(r => ({ ...r, stage: 4, outcome: { score: .75 }, audit: { ok: true } }));
	const stats = { repeats: 3, hypotheses: { H1: { adjusted: .02, lower: .1, upper: .4 } } };
	const table = taskDecisions({ runs, rows, stats });
	const [, , mature, , product, sustained] = table;
	assert.equal(mature.perArm, 6 * 3 * 5);
	assert.equal(mature.native, .25);
	assert.ok(Math.abs(mature.harness - .57) < 1e-8);
	assert.ok(Math.abs(mature.components.Plan.estimate - .2) < 1e-8);
	assert.ok(Math.abs(mature.components.Subagent.estimate - .1) < 1e-8);
	assert.ok(Math.abs(mature.components.Background.estimate) < 1e-8);
	assert.equal(mature.difference.projects, 6);
	assert.equal(mature.recommendation, "H111");
	assert.equal(product.harness, .75);
	assert.equal(product.native, .75);
	assert.equal(product.difference.lower, null);
	assert.ok(Math.abs(sustained.harness - .57) < 1e-8);
	assert.equal(sustained.recommendation, null);
	assert.equal(taskDecisions({ runs, rows: [], stats })[4].native, null);
	stats.hypotheses.H1.adjusted = .06;
	assert.equal(taskDecisions({ runs, rows, stats })[2].recommendation, null);
	assert.ok(taskDecisions({ runs, rows }).every(r => r.native === null));
});
test("probes and 64K need complete matched live pairs from one freeze and never infer component effects", () => {
	const k = sample("K"), p = sample("P4");
	const source = { runs: [...k.runs, ...p.runs], archives: [k, p], freeze };
	const table = taskDecisions(source);
	for (const i of [0, 1, 3, 6]) {
		const cell = table[i];
		assert.equal(cell.perArm, i === 6 ? 9 : 6);
		assert.equal(cell.components, null);
		assert.equal(cell.recommendation, null);
		assert.equal(cell.native, .25);
		assert.ok(Math.abs(cell.harness - .55) < 1e-8);
	}
	assert.ok(taskDecisions({ ...source, freeze: { ...freeze, fingerprint: "other" } }).every(r => !r.perArm));
	assert.ok(taskDecisions({ ...source, runs: source.runs.map(x => ({ ...x, mode: "dry-run" })) }).every(r => !r.perArm));
	assert.equal(taskDecisions({ ...source, archives: [k, k, p] })[0].native, null);
	const index = source.runs.findIndex(r => r.task === "K1" && r.arm === "N");
	const bad = [...source.runs];
	bad[index] = { ...bad[index], audited: false };
	assert.equal(taskDecisions({ ...source, runs: bad })[0].native, null);
	bad[index] = source.runs.find(r => r.task === "K1" && r.arm === "N" && r !== source.runs[index]);
	assert.equal(taskDecisions({ ...source, runs: bad })[0].native, null);
});
