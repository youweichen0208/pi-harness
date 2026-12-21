import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setImmediate as tick } from "node:timers/promises";
import { parseCli } from "../evals/harness-bench/lib/options.mjs";
import { design, size } from "../evals/harness-bench/lib/design.mjs";
import { schedule } from "../evals/harness-bench/lib/schedule.mjs";
import { readProgress } from "../evals/harness-bench/lib/progress.mjs";
import { saveJson } from "../evals/harness-bench/lib/evidence.mjs";
import { seal } from "../evals/harness-bench/lib/provenance.mjs";

const fresh = t => {
	const dir = mkdtempSync(join(tmpdir(), "pi-local-wave-"));
	t.after(() => rmSync(dir, {recursive:true,force:true}));
	return dir;
};
const options = (suite, blocks) => seal({
	localWave:true, suite, mode:"live", experiment:"local-test", blocks, budget:size(blocks).requests, concurrency:6,
});
test("local full is an explicit, complete, fixed live experiment", () => {
	const args = ["--local-full","--live","--out","archive","--evidence","evidence","--report-dir","Desktop/bench","--auth-stdin"];
	const task = parseCli(args);
	assert.equal(task.action, "local-full");
	assert.equal(task.concurrency, 6);
	assert.equal(task.seed, 20261219);
	assert.ok(task.reportDir.endsWith("Desktop/bench"));
	for (const extra of ["--tasks","--seed","--concurrency","--model","--global-request-budget","--suite"]) {
		assert.throws(() => parseCli([...args,extra,"1"]));
	}
	assert.throws(() => parseCli(args.filter(x=>x!=="--live")));
	assert.throws(() => parseCli(["--live","--suite","P1","--report-dir","unused"]));
	assert.throws(() => parseCli(["--live","--suite","P1","--concurrency","6"]));
	assert.equal(parseCli(["--calibrate-local"]).action,"calibrate-local");
});
test("parallel local P0 dispatch fills six slots in three consecutive pairs", async t => {
	const dir = fresh(t), blocks = design({suite:"P0"});
	const manifest = options("P0",blocks);
	saveJson(join(dir,"manifest.json"),manifest);
	const starts=[];
	let active=0, peak=0;
	const execute=async job => {
		starts.push([job.block.id, job.label]);
		peak=Math.max(++active,peak);
		await tick();
		active--;
		return {status:"completed"};
	};
	for (let i=0; i<2; i++) {
		const result=await schedule(dir,{...manifest,execute});
		assert.equal(result.valid,6);
		assert.equal(result.pending,0);
	}
	assert.deepEqual(starts,blocks.flatMap(b=>b.variants.map(v=>[b.id,v.label])));
	assert.equal(peak,6);
	assert.equal(readProgress(dir).finished,6);
});
test("parallel primary rounds preserve Williams order, block retries, interim checkpoints and resume", async t=>{
	const dir=fresh(t);
	const blocks=design({suite:"P3-W1"}).filter(b=>b.task==="B1");
	const manifest=options("P3-W1",blocks);
	let active=0, peak=0, replaced=0;
	const seen=new Map(), checkpoints=[];
	const execute=async job=>{
		assert.ok(job.repeat<=checkpoints.length+1 || checkpoints.length===2);
		const key=job.block.id+"-"+job.generation;
		if (!seen.has(key)) seen.set(key,[]);
		seen.get(key).push(job.label);
		peak=Math.max(++active,peak);
		await tick();
		active--;
		if(job.block.id===blocks[0].id && !job.generation && job.label==="N") return {status:"failed",failure:"environment"};
		return {status:"completed"};
	};
	const interim=(repeat,attempts)=>{
		assert.equal(active,0);
		checkpoints.push([repeat,attempts.length]);
		const term={lower:-.01,upper:repeat===1?.07:.02};
		return {H2:term,H3:term,H4:term};
	};
	const result=await schedule(dir,{...manifest,execute,interim,onReplace:()=>{replaced++;}});
	assert.equal(result.valid,87);
	assert.deepEqual(checkpoints,[[1,30],[2,60]]);
	assert.equal(result.skipped,21);
	assert.equal(replaced,1);
	assert.equal(peak,6);
	for(const b of blocks) {
		const arms=b.variants.map(v=>v.label).filter(a=>b.repeat<=2 || ["N","C","H111"].includes(a));
		assert.deepEqual(seen.get(b.id+"-"+Number(b===blocks[0])),arms);
	}
	const again=await schedule(dir,{...manifest,execute:()=>{throw Error("duplicate attempt");},interim});
	assert.equal(again.valid,87);
	assert.deepEqual(checkpoints,[[1,30],[2,60]]);
});
test("local schedule drains active jobs on safety pause and retains unfinished work",async t=>{
	const dir=fresh(t), blocks=design({suite:"P1"}).slice(0,7);
	const result=await schedule(dir,{...options("P1",blocks),async execute(job,{ledger}){
		if(job.runId===1) {
			const receipt={stage:1,requestId:"r",status:503};
			ledger.dispatch(job,receipt);
			ledger.respond(receipt);
			return {status:"failed",failure:"gateway"};
		}
		await tick();
		return {status:"completed"};
	}});
	assert.deepEqual(result.paused,["gateway"]);
	assert.equal(result.valid,5);
	assert.equal(result.pending,9);
});

test("an upstream access refusal pauses new dispatch before the same seed spends two retries",async t=>{
	for(const suite of ["P1","C3-D"]) {
		const dir=fresh(t),blocks=design({suite}).slice(0,7);
		const manifest=options(suite,blocks);
		const seen=[];
		const first=await schedule(dir,{...manifest,async execute(job,{ledger}){
			seen.push(job);
			await tick();
			if(job.runId!==1)return {status:"completed"};
			for(let i=0;i<=25;i++){
				const receipt={stage:1,requestId:"r"+i,status:i===25?403:200};
				ledger.dispatch(job,receipt);
				ledger.respond(receipt);
			}
			return {status:"failed",failure:"gateway"};
		}});
		assert.deepEqual(first.paused,["gateway HTTP 403"]);
		assert.equal(first.valid,5);
		assert.equal(first.spent,26);
		assert.equal(seen.length,6);
		const resumed=[];
		const second=await schedule(dir,{...manifest,async execute(job){
			resumed.push(job);
			return {status:"completed"};
		}});
		assert.equal(second.valid,size(blocks).runs);
		assert.equal(resumed.filter(j=>j.attempt>1).length,1);
		assert.equal(resumed.find(j=>j.attempt===2).seed,seen[0].seed);
		assert.equal(second.pending,0);
		assert.deepEqual(second.paused,[]);
	}
});

test("the six-slot forecast never trims the approved local design or infers prices", async () => {
	const { planSize }=await import("../evals/harness-bench/lib/pilot.mjs");
	const timings=Object.fromEntries(["L4","L5","L6"].map(k=>[k,{
		medianMs:300000,p90Ms:9000000,meanCost:null,meanNormalized:null,meanTokens:50,
	}]));
	assert.throws(()=>planSize(timings,6));
	const plan=planSize(timings,6,{localWave:true});
	assert.equal(plan.selected.runs,1392);
	assert.equal(plan.selected.cost,null);
	assert.equal(plan.selected.stages,1743);
	assert.deepEqual(plan.reductions,[]);
});
test("six simultaneous local host probes use unique IDs, labels and blocks",async()=>{
	const { loadBlocks }=await import("../evals/harness-bench/lib/capacity.mjs");
	const blocks=loadBlocks(6,true);
	assert.equal(size(blocks).runs,6);
	assert.equal(new Set(blocks.map(b=>b.id)).size,blocks.length);
	assert.equal(new Set(blocks.flatMap(b=>b.variants.map(v=>v.arm))).size,6);
	assert.equal(blocks.every(b=>b.task==="K1" && b.model==="dry-run-model"),true);
});
test("a local analysis requires both local manifests and intact audit evidence even if USD is missing",async()=>{
	const { verifyPrimary }=await import("../evals/harness-bench/lib/reporting.mjs");
	const blocks=design({suite:"P3-W1"});
	const frozen={ok:true,localWave:true,seed:20261219,fingerprint:"frozen",p0:"p0",analysisImage:"image"};
	const archive={manifest:{...options("P3-W1",blocks),seed:20261219,p0:"p0",analysisImage:"image",freeze:"frozen"},
		runs:Array.from({length:size(blocks).runs},()=>({valid:true})),rows:[{valid:true,audit:{ok:true},cost:{actual:null}}]};
	assert.equal(verifyPrimary(archive,frozen).repeats,3);
	assert.ok(verifyPrimary(archive,{...frozen,localWave:false}).reason);
	archive.rows[0].audit.ok=false;
	assert.ok(verifyPrimary(archive,frozen).reason);
});

test("local evidence accepts explicit mappings and task review only after all technical checks",async()=>{
	const { localPrerequisites, phaseInputs }=await import("../evals/harness-bench/lib/local-wave.mjs");
	const values={probes:{gatewayId:"id",mapping:{q:["q"]}},mapping:{q:["q"]},recall:{rows:[]},calibration:{thresholds:{}},parity:{},gates:{}};
	const q={approval:{tasks:true,mapping:true,prices:false,rotation:false},
		findings:Object.fromEntries(Object.entries(values).map(([k,value])=>[k,{ok:true,value}]))};
	const proof=localPrerequisites(q,"id");
	assert.equal(proof.localWave,true);
	assert.equal(proof.formal,false);
	for (const key of Object.keys(q.findings)) {
		const copy=structuredClone(q);
		copy.findings[key].ok=false;
		assert.throws(()=>localPrerequisites(copy,"id"),/Missing/);
	}
	assert.throws(()=>localPrerequisites(q,"another"));
	assert.throws(()=>localPrerequisites({...q,approval:{mapping:true}},"id"));
	assert.throws(()=>localPrerequisites({...q,approval:{tasks:true}},"id"));
	const wave=seal({...proof,experiment:"one",seed:20261219,concurrency:6,upstreamConcurrency:8,gatewayId:"id",analysisImage:"image"});
	const phase=phaseInputs(wave,"P0");
	assert.equal(phase.mode,"live");
	assert.equal(phase.budget,7200);
	assert.equal(phase.localWave,true);
	assert.deepEqual(phase.blocks,design({suite:"P0"}));
	assert.throws(()=>phaseInputs(wave,"P1"));
	assert.throws(()=>phaseInputs(wave,"P3-W1",{ok:true,fingerprint:"p0"}));
	assert.throws(()=>phaseInputs(wave,"VERIFY"));
	assert.throws(()=>phaseInputs(wave,"P3-W1",{ok:true,fingerprint:"p0"},{ok:true,p0:"p0",fingerprint:"f"}));
});
test("only the approved phases can be marked complete and a partial sample cannot be published as final", async t=>{
	const { waveProgress }=await import("../evals/harness-bench/lib/local-wave.mjs");
	const dir=fresh(t);
	const root=seal({experiment:"test",kind:"local-wave",mode:"live",seed:20261219});
	saveJson(join(dir,"manifest.json"),root);
	const initial=waveProgress(dir);
	assert.equal(initial.planned.runs,1506);
	assert.equal(initial.planned.stages,1929);
	assert.equal(initial.finished,0);
	assert.equal(initial.complete,false);
	assert.deepEqual(initial.phases.map(p=>p.suite),["P0","P1","P3-W1","P3-R","K","P4"]);
});
test("capacity resume reuses only whole audited bursts and rejects a missing receipt or mixed gateway",async()=>{
	const { probeSchedule, recoverBursts }=await import("../evals/harness-bench/lib/capacity.mjs");
	const mapping={},events=[];
	for(const [batch,{model,u}] of probeSchedule().slice(0,3).entries()){
		mapping[model]=["returned"];
		for(let i=0;i<u;i++){
			const entry={requestId:batch+"-"+i,model,batch,u,upstreamAt:710};
			events.push({...entry,type:"dispatch"},{...entry,responseModel:"returned",status:200,usage:{input:1}});
		}
	}
	const recovered=recoverBursts(events,mapping);
	assert.equal(recovered.next,3);
	assert.equal(recovered.records.length,21);
	assert.throws(()=>recoverBursts(events.slice(0,-1),mapping));
	assert.throws(()=>recoverBursts([...events,events[0]],mapping));
	assert.throws(()=>recoverBursts(events,{}));
	assert.throws(()=>recoverBursts(events.map((r,i)=>i===1?{...r,model:"other"}:r),mapping));
});
test("local phases verify the assigned model, variant, quota, workload, generation length and hidden scorer for every stage",async()=>{
	const { checkLocalStage }=await import("../evals/harness-bench/lib/archive.mjs");
	const { taskSpec, readPrompt }=await import("../evals/harness-bench/lib/catalog.mjs");
	const { fingerprint }=await import("../evals/harness-bench/lib/evidence.mjs");
	const { digest }=await import("../evals/harness-bench/lib/relay.mjs");
	const { workloadHash }=await import("../evals/harness-bench/lib/grading.mjs");
	const block=design({suite:"P4"}).find(b=>b.topic==="64k");
	const variant=block.variants[0], spec=taskSpec(block.task,1);
	const manifest={mode:"live",localWave:true,suite:"P4",images:{C3:"image"},quota:{memory:"1g"},mapping:{[block.model]:["returned"]},
		provenance:{productHash:"product"},thresholds:{"C3-1":123},tokenLimits:{L6:100},contextWindow:262144,reserveTokens:16384,keepRecentTokens:20000};
	const meta={...block,...variant,mode:"live",blockId:block.id,stage:1,image:"image",scorerImage:"image",quota:manifest.quota,
		productHash:"product",settings:{contextWindow:65536,reserveTokens:16384,keepRecentTokens:20000,thinkingLevel:"high",maxTokens:32768},
		promptHash:digest(readPrompt(spec)),verifierHash:fingerprint(spec.verifier),workloadHash,thresholdMs:123,tokenLimit:100,
		mapping:["returned"],limitMs:block.ms};
	const run={label:variant.label};
	checkLocalStage(manifest,meta,block,run);
	for(const change of [{settings:{...meta.settings,contextWindow:262144}},{productHash:"other"},{quota:{}},{verifierHash:"changed"},
		{workloadHash:"changed"},{arm:"other"},{model:"other"},{mapping:["other"]},{promptHash:"other"},{limitMs:999},{tokenLimit:999}]){
		assert.throws(()=>checkLocalStage(manifest,{...meta,...change},block,run));
	}
});
