import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCli } from "../evals/harness-bench/lib/options.mjs";
import { design } from "../evals/harness-bench/lib/design.mjs";
import { scoreChecks } from "../evals/harness-bench/lib/grading.mjs";
import { seal } from "../evals/harness-bench/lib/provenance.mjs";

test("comparing release archives is read only and cannot trigger live requests",()=>{
	const cmd=["--compare-releases","previous","--against","current","--out","report"];
	const result=parseCli(cmd);
	assert.equal(result.action,"compare-releases");
	assert.ok(result.source.endsWith("/previous"));
	assert.ok(result.against.endsWith("/current"));
	assert.throws(()=>parseCli(cmd.concat("--live")));
	assert.throws(()=>parseCli(["--against","current"]));
	assert.throws(()=>parseCli(cmd.slice(0,2)));
	assert.throws(()=>parseCli(cmd.concat("--suite","VERIFY")));
});

function fixture(experiment,suite="P0"){
	const blocks=design({suite});
	const provenance={productHash:experiment,sourceHash:experiment,runnerHash:"runner",taskHash:"task",adapterHash:"adapter",arch:"arm64",host:"darwin",
		sdk:"1.10.0",node:"node",docker:"linux",protocol:94};
	const manifest=seal({experiment,suite,blocks,mode:"live",seed:20261219,gatewayId:"gateway",mapping:{m:["id"]},quota:{memory:"2g"},
		provenance,contextWindow:262144,reserveTokens:16384,keepRecentTokens:20000,thresholds:{C3:1},concurrency:2,upstreamConcurrency:8});
	const rows=blocks.flatMap(b=>b.variants.flatMap(v=>b.stages.map(stage=>({
		...v,model:b.model,task:b.task,suite,topic:b.topic,track:b.track,blockId:b.id,repeat:b.repeat,seed:b.seed,stage,
		artifact:"s"+stage,end:"done",experiment,attempt:1,valid:true,strict:true,mode:"live",hygiene:{clean:true},audit:{ok:true},
		comparison:{promptHash:b.id+stage,verifierHash:"checks",settings:{thinking:"high"},responseModels:["id"],baseHead:"head",requests:300,limitMs:10},
		outcome:scoreChecks([{name:"feature",ok:true}]),timing:{agentMs:30,wallMs:40},requests:{total:1},cost:{tokens:{total:70},actual:null,normalized:null},
	}))));
	return {manifest,rows,runs:[],charges:{requests:rows.length,excluded:0}};
}
function fail(row) {
	row.failure="model";
	row.strict=false;
	row.outcome=scoreChecks([{name:"feature",ok:true},{name:"previous",regression:true,ok:false}]);
}
test("24 stage comparison distinguishes quality, feature, native changes and non-comparable timing",async()=>{
	const {comparePhase}=await import("../evals/harness-bench/lib/comparison.mjs");
	const old=fixture("old"), current=fixture("current");
	fail(old.rows.find(r=>r.label==="H111"));
	fail(current.rows.find(r=>r.label==="N"));
	const r=comparePhase(old,current);
	assert.equal(r.matched,24);
	assert.equal(r.comparable,true);
	assert.equal(r.labels.H111.quality.before,11/12);
	assert.ok(Math.abs(r.labels.H111.quality.delta-1/12)<1e-12);
	assert.equal(r.labels.H111.feature.delta,0);
	assert.equal(r.labels.H111.fixed,1);
	assert.equal(r.labels.N.lost,1);
	assert.ok(Math.abs(r.adjustedQuality-2/12)<1e-12);
	assert.equal(r.changes.length,2);
	assert.equal(r.labels.N.cost,null);
	assert.equal(r.labels.H111.minutes.before,.006);
	assert.equal(r.labels.H111.median.before,.002);
	current.manifest=seal({...withoutHash(current.manifest),thresholds:{C3:2}});
	const t=comparePhase(old,current);
	assert.equal(t.comparable,true);
	assert.equal(t.labels.N.strict,null);
	assert.equal(t.labels.H111.quality.after,1);
});
function withoutHash({fingerprint,...fields}){return fields;}

test("archive comparisons suppress direction on differences in task, return model, audit, paired seed or coverage",async()=>{
	const {comparePhase}=await import("../evals/harness-bench/lib/comparison.mjs");
	const older=fixture("old");
	for(const change of [
		x=>x.rows[0].seed++, x=>x.rows.pop(), x=>x.rows[1].comparison.promptHash="new",
		x=>x.rows[1].comparison.responseModels=["changed"], x=>x.rows[1].audit.ok=false,
		x=>x.rows[0].comparison.verifierHash="updated", x=>x.rows.push(x.rows[0]),
		x=>x.manifest=seal({...withoutHash(x.manifest),mode:"dry-run"}),
		x=>x.manifest=withoutHash(x.manifest),
		x=>x.manifest=seal({...withoutHash(x.manifest),gatewayId:"changed"}),
		x=>x.manifest=seal({...withoutHash(x.manifest),provenance:{...x.manifest.provenance,taskHash:"different"}})
	]) {
		const next=fixture("next");change(next);
		const r=comparePhase(older,next);
		assert.equal(r.comparable,false);
		assert.ok(r.reasons.length);
		assert.equal(r.adjustedQuality,null);
		assert.deepEqual(r.labels,{});
	}
});
test("comparison weights C3 as one project for a complete P3-W1 and reports control arms",async()=>{
	const {comparePhase}=await import("../evals/harness-bench/lib/comparison.mjs");
	const old=fixture("old","P3-W1"), next=fixture("new","P3-W1");
	for(const r of old.rows.filter(r=>r.label==="H111" && r.task==="C3")) fail(r);
	const result=comparePhase(old,next);
	assert.ok(result.comparable);
	assert.equal(result.matched,1296);
	assert.ok(Math.abs(result.labels.H111.quality.delta-1/9)<1e-12);
	assert.equal(result.labels.C.quality.delta,0);
	assert.equal(result.labels.H111.projects.C3.quality.delta,1);
	assert.equal(result.labels.H111.fixed,60);
});

test("local evidence roots require six matching, reviewed phase manifests and cannot compare partial studies",async t=>{
	const {mkdtempSync,rmSync}=await import("node:fs");
	const {tmpdir}=await import("node:os");
	const {join}=await import("node:path");
	const {saveJson}=await import("../evals/harness-bench/lib/evidence.mjs");
	const {phases}=await import("../evals/harness-bench/lib/design.mjs");
	const {comparisonSources}=await import("../evals/harness-bench/lib/comparison.mjs");
	const dir=mkdtempSync(join(tmpdir(),"pi-synthetic-paired-"));
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const root=seal({kind:"local-wave",localWave:true,experiment:"fixture",provenance:{productHash:"product"}});
	saveJson(join(dir,"manifest.json"),root);
	saveJson(join(dir,"state.json"),seal({step:"paused",localStudy:root.fingerprint}));
	assert.throws(()=>comparisonSources(dir),/Incomplete/);
	saveJson(join(dir,"state.json"),seal({step:"complete",localStudy:root.fingerprint}));
	for(const suite of phases) {
		const phase=seal({suite,localStudy:root.fingerprint,provenance:root.provenance,localWave:true});
		saveJson(join(dir,suite,"manifest.json"),phase);
		saveJson(join(dir,suite,"reviewed.json"),seal({phase:phase.fingerprint}));
	}
	const sources=comparisonSources(dir);
	assert.equal(sources.single,false);
	assert.deepEqual([...sources.byPhase.keys()],phases);
	saveJson(join(dir,"P1","reviewed.json"),seal({phase:"wrong"}));
	assert.throws(()=>comparisonSources(dir),/mismatch/);
});
