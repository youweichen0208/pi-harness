import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { design, random } from "../evals/harness-bench/lib/design.mjs";
import { primaryData, effectPairs, mean, factorial } from "../evals/harness-bench/lib/statistics.mjs";
import { confirmatory } from "../evals/harness-bench/lib/analysis.mjs";
import { analyzeArchives } from "../evals/harness-bench/lib/reporting.mjs";
import { writeReports } from "../evals/harness-bench/lib/outputs.mjs";
import { imageId } from "../evals/harness-bench/lib/provenance.mjs";

const rand=random(9001);
function fixture() {
	const projects=new Map(),pairs=new Map();
	return design({suite:"P3-W1"}).flatMap(b=>b.variants.map(({arm},i)=>{
		const key=b.task+b.model;
		if (!projects.has(b.task)) projects.set(b.task,rand()*.2);
		if (!pairs.has(key)) pairs.set(key,rand()*.1);
		const a=Number(arm[1]??0),s=Number(arm[2]??0),j=Number(arm[3]??0);
		const score=.25+projects.get(b.task)+pairs.get(key)+a*.1+s*.05-j*.03+.01*a*j+rand()*.08;
		return { task:b.task,category:b.task[0],model:b.model,repeat:b.repeat,topic:b.topic,track:b.track,mode:"live",suite:"P3-W1",
			arm,label:arm,position:i+1,rerun:b.repeat===1 && i===3,score,cost:1+.1*s+rand()*.1,valid:true,audited:true,strict:rand()<score };
	}));
}
test("full balanced mixed model agrees with direct contrasts and exposes degrees of freedom, sensitivity and H5", {timeout:300000},()=>{
	const rows=fixture();
	const result=confirmatory(rows);
	const data=primaryData(rows);
	const h1=mean(effectPairs(data.h1).map(p=>p.H111.score-p.N.score));
	const components=factorial(data.components);
	for(const [key,estimate] of Object.entries({H1:h1,H2:components.Plan.estimate,H3:components.Subagent.estimate,H4:components.Background.estimate})) {
		const h=result.hypotheses[key];
		assert.ok(Math.abs(h.estimate-estimate)<1e-6,JSON.stringify(h));
		assert.equal(h.method,"Kenward-Roger");
		assert.ok(h.df>0 && h.p>=0 && h.adjusted>=h.p && h.adjusted<=1);
		assert.ok(h.lower<h.estimate && h.upper>h.estimate);
		assert.equal(h.permutation.n,512);
		assert.ok(Number.isFinite(h.sensitivity.estimate));
	}
	assert.equal(result.hypotheses.H5.interval.samples,10000);
	assert.equal(result.hypotheses.H5.test.n,512);
	assert.equal(result.counts.h1,270);
	assert.equal(result.counts.components,648);
	assert.deepEqual(result.models.map(x=>x.model).sort(),[...new Set(rows.map(r=>r.model))].sort());
});

test("a synthetic 1,296-stage archive exercises the entire formal report and withholds conclusions when incomplete", { timeout: 300000 }, async t => {
	const dir = mkdtempSync(join(tmpdir(), "pi-synthetic-analysis-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const freeze = { ok: true, fingerprint: "synthetic-only", seed: 20261219, p0: "fixture", analysisImage: imageId("pi-bench:analysis") };
	const suite = "P3-W1", experiment = "synthetic-report-test";
	const manifest = { mode: "live", suite, experiment, freeze: freeze.fingerprint, p0: freeze.p0, analysisImage: freeze.analysisImage,
		seed: freeze.seed, blocks: design({ suite, seed: freeze.seed }) };
	const runs = fixture().map((r, index) => ({ ...r, experiment, runId: index, attempt: 1, wave: 1,
		blockId: [suite, r.topic, r.task, r.model, r.repeat].join(":"), startedAt: index, endedAt: index + 1, status: "completed" }));
	const rows = runs.flatMap(r => {
		const n = r.task === "C3" ? 4 : 1;
		return Array.from({ length: n }, (_, index) => ({
			...r, key: r.runId + "/" + index, stage: index + 1, audit: { ok: true, matched: 1, total: 1 },
			requests: { total: 1 }, timing: { wallMs: 2000, agentMs: 1800 }, hygiene: { clean: true },
			cost: { actual: r.cost / n, normalized: r.cost / n, tokens: { total: 120 } },
			outcome: { ok: r.strict, score: r.score, checks: [], passed: 1, total: 2 },
		}));
	});
	assert.equal(rows.length, 1296);
	const archive = { dir, manifest, rows, runs, charges: { requests: rows.length, excluded: 0, tokens: 120 * rows.length } };
	assert.equal(analyzeArchives([{ ...archive, runs: runs.slice(1) }], { freeze }).confirmatory, null);
	assert.throws(() => analyzeArchives([archive], { freeze: { ...freeze, seed: 0 } }), /freeze/);
	const analysis = analyzeArchives([archive], { freeze });
	assert.equal(analysis.projectRuns.length, 972);
	assert.equal(analysis.confirmatory.hypotheses.H5.test.n, 512);
	assert.equal(analysis.decisionTable[2].perArm, 90);
	assert.equal(analysis.decisionTable[4].perArm, 15);
	assert.equal(analysis.decisionTable[0].native, null);
	await writeReports(analysis, dir);
	assert.deepEqual(JSON.parse(readFileSync(join(dir, "analysis.json"))).decisionTable, analysis.decisionTable);
	assert.match(readFileSync(join(dir, "report.md"), "utf8"), /512 种排列/);
	assert.match(readFileSync(join(dir, "decisions.md"), "utf8"), /C3 四阶段等权 \| 15 \|/);
	const unpriced={...archive,manifest:{...manifest,localWave:true,formal:false},
		rows:rows.map(row=>({...row,cost:{...row.cost,actual:null,normalized:null}}))};
	assert.equal(analyzeArchives([unpriced],{freeze}).confirmatory,null);
	const local=analyzeArchives([unpriced],{freeze:{...freeze,localWave:true,formal:false}});
	assert.ok(Number.isFinite(local.confirmatory.hypotheses.H1.estimate));
	assert.equal(local.confirmatory.hypotheses.H5.estimate,null);
	assert.equal(local.confirmatory.hypotheses.H5.adjusted,null);
	await writeReports(local,dir);
	const text=readFileSync(join(dir,"report.md"),"utf8");
	assert.match(text,/本机全量评测，结果用于探索/);
	assert.doesNotMatch(text,/枚举 0 种排列/);
});
