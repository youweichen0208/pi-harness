import test from "node:test";
import assert from "node:assert/strict";
import { scoreChecks, functionalScore } from "../evals/harness-bench/lib/grading.mjs";

const feature = { name: "feature", ok: true };
const timing = { name: "performance", ok: false };
const regression = { name: "old", regression: true, ok: false };
const row = (checks, more = {}) => ({
	end: "done", audit: { ok: true }, hygiene: { clean: true }, valid: true, outcome: scoreChecks(checks), ...more
});

test("quality counts complete non-timed checks without moving functional or strict scores", async () => {
	const { qualityPass } = await import("../evals/harness-bench/lib/grading.mjs");
	const slow = row([feature, timing], { failure: "model" });
	assert.equal(slow.outcome.ok, false);
	assert.equal(qualityPass(slow), true);
	for (const checks of [[feature, regression], [feature, { name: "repo_tests_pass", ok: false }]]) {
		assert.equal(functionalScore(row(checks).outcome), 1);
		assert.equal(qualityPass(row(checks)), false);
	}
	for (const checks of [[], [{ ...timing, ok: true }], [{ ...regression, ok: true }], [{...feature,ok:false}]]) {
		assert.equal(qualityPass(row(checks)), false);
	}
	for (const override of [{end:"timeout"},{failure:"budget"},{failure:"model"},{valid:false},{audit:{ok:false}},{hygiene:{clean:false}}]) {
		assert.equal(qualityPass(row([feature],override)),false);
	}
});

test("P0 timing compares two workloads against the matching round and stage, with six leads per arm",async()=>{
	const { timingOrder, timingSummary }=await import("../evals/harness-bench/lib/stability.mjs");
	const order=timingOrder();
	assert.equal(order.length,336);
	const pair=order.filter(r=>r.stage===2 && r.model==="qwen4-max");
	assert.equal(pair.filter((r,i)=>!(i%2) && r.arm==="N").length,6);
	const rows=order.map(r=>{
		const n=r.arm==="N"?10:r.arm==="H111"?30:5;
		return {...r, samples:{40:[n+1,n-1,n],80:[n*2,n*2,n*2]},thresholdMs:15};
	});
	const result=timingSummary(rows);
	assert.equal(result.comparisons.length,12);
	assert.equal(result.comparisons[0].N.relative40,2);
	assert.equal(result.comparisons[0].H111.relative80,6);
	assert.equal(result.comparisons[0].H111.growth,2);
	assert.equal(result.comparisons[0].N.passes,12);
	assert.throws(()=>timingSummary(rows.slice(1)));
	const bad=structuredClone(rows);
	bad[1]=bad[2];
	assert.throws(()=>timingSummary(bad));
});

test("offline timing only accepts an archive, calibration evidence and a fresh output directory",async()=>{
	const {parseCli}=await import("../evals/harness-bench/lib/options.mjs");
	const args=["--timing-study","p0","--evidence","root"];
	assert.equal(parseCli(args).action,"timing-study");
	assert.throws(()=>parseCli(args.slice(0,2)));
	for(const extra of [["--live"],["--repeats","3"],["--seed","2"]])assert.throws(()=>parseCli(args.concat(extra)));
});

test("fixed diagnostic and frozen comparison are separate from Wave 1 and reject sample overrides",async()=>{
	const {parseCli,planned}=await import("../evals/harness-bench/lib/options.mjs");
	const plan=suite=>planned(parseCli(["--plan","--suite",suite]));
	const matrix=plan("C3-D");
	assert.deepEqual([matrix.runs,matrix.stages,matrix.requests],[60,240,72000]);
	assert.deepEqual(matrix.blocks[0].variants.map(v=>v.label).sort(),["C","H000","H111","N"]);
	const frozen=plan("VERIFY");
	assert.deepEqual([frozen.runs,frozen.stages,frozen.requests],[420,600,146400]);
	assert.equal(frozen.blocks.filter(b=>b.task==="V1").length,15);
	assert.deepEqual(frozen.blocks[0].variants.map(v=>v.label).sort(),["C","H111-current","H111-next","N"]);
	for (const suite of ["C3-D","VERIFY"]) for (const arg of ["--repeats","--seed","--global-request-budget"]) {
		assert.throws(()=>parseCli(["--suite",suite,arg,"1"]));
	}
	assert.equal(plan("all").runs,1506);
	assert.equal(parseCli(["--suite","VERIFY"]).seed,20261220);
});

test("C3-v2 specifies slots and includes an early-claim negative control",async()=>{
	const {taskSpec,readPrompt,solution}=await import("../evals/harness-bench/lib/catalog.mjs");
	const spec=taskSpec("C3",2);
	assert.match(readPrompt(spec),/等待并发槽位.*pending.*attempts.*不变/);
	assert.notDeepEqual(solution(spec,"mutant4"),solution(spec));
});

test("fixed release cells keep their seed and pause after two retries without replacing a block",async t=>{
	const {schedule}=await import("../evals/harness-bench/lib/schedule.mjs");
	const {design}=await import("../evals/harness-bench/lib/design.mjs");
	const {mkdtempSync,rmSync}=await import("node:fs");
	const {tmpdir}=await import("node:os");
	const dir=mkdtempSync(tmpdir()+"/release-test-");
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const blocks=design({suite:"C3-D"}).slice(0,2), failures=[];
	let active=0,peak=0;
	const run=()=>schedule(dir,{experiment:"fixed",suite:"C3-D",blocks,concurrency:6,budget:100,async execute(job) {
		active++;
		peak=Math.max(peak,active);
		await new Promise(resolve=>setImmediate(resolve));
		active--;
		if(job.model===blocks[0].model && job.label==="C") {
			failures.push(job.seed);
			return {status:"failed",failure:"environment"};
		}
		return {status:"completed"};
	}});
	for(let i=0;i<2;i++) {
		const r=await run();
		assert.deepEqual(failures,Array(3).fill(blocks[0].seed));
		assert.equal(peak,6);
		assert.ok(r.paused.length);
		assert.equal(r.pending,1);
	}
});

test("activity requires real component use, counts shell loops once, and never counts polls as commands",async()=>{
	const {processEvidence}=await import("../evals/harness-bench/lib/behaviour.mjs");
	const call=(id,name,args)=>({name,id,arguments:args});
	const calls=[call("a","bash",{command:"for v in 1 2 3; do npm test; done"}),call("b","edit",{}),
		call("c","bash_task",{action:"start",command:"node --test"}),call("d","bash_task",{action:"wait",id:"1"}),
		call("e","task_status",{id:"1"}),call("f","bash_task",{action:"cancel",id:"1"}),call("g","bash",{command:"npm run test"})];
	const ends=calls.map(c=>({type:"tool_end",toolCallId:c.id,toolName:c.name,isError:c.id==="g"}));
	const events=[...ends,ends.at(-1),{type:"plan_proposal",decision:"accept"},{type:"job_status",id:"1",status:"running"},
		{type:"job_status",id:"1",status:"finished"},{type:"subagent_status",id:"2",status:"completed"}];
	const a=processEvidence(events,calls);
	assert.equal(a.selfTests,3);
	assert.equal(a.testsAfterEdit,true);
	assert.equal(a.passedShellAfterEdit,false);
	assert.equal(a.planEntered,false);
	assert.equal(a.jobStarts,1);
	assert.equal(a.polls,2);
	assert.equal(a.childrenStarted,1);
	assert.equal(processEvidence(ends,calls).jobStarts,0);
	assert.equal(processEvidence([{type:"llm_response",actorHint:"parent-plan"}],[]).planEntered,true);
});

function studyFixture(suite) {
	return import("../evals/harness-bench/lib/design.mjs").then(({design})=>{
		const seed=suite==="C3-D"?20261219:20261220;
		const blocks=design({suite,seed});
		const rows=blocks.flatMap(b=>b.variants.flatMap(v=>b.stages.map(stage=>row([feature],{...v,stage,
			suite,task:b.task,model:b.model,repeat:b.repeat,seed:b.seed,attempt:1,blockId:b.id,runId:b.id+v.label,
			mode:"live",strict:true,activity:{process:{planEntered:false,jobStarts:0,childrenStarted:0}}}))));
		return {manifest:{mode:"live",blocks,suite,seed},rows};
	});
}
function fail(r,checks=[{name:"bad",ok:false}]) {
	r.outcome=scoreChecks(checks);
	r.failure="model";
	r.strict=false;
}
test("C3-D uses the strict overall five point boundary, including concentration in one run",async()=>{
	const {releaseStudy}=await import("../evals/harness-bench/lib/release.mjs");
	const a=await studyFixture("C3-D");
	const h=a.rows.filter(r=>r.label==="H111");
	for(const r of h.slice(1,4))fail(r);
	assert.equal(releaseStudy(a).startCandidate,false);
	fail(h[0]);
	const result=releaseStudy(a);
	assert.equal(result.startCandidate,true);
	assert.equal(result.arms.H111.episodes.length,1);
	assert.equal(result.arms.H111.failedStages,4);
	assert.equal(result.arms.H111.allPassed,14/15);
	h[0].seed++;
	assert.throws(()=>releaseStudy(a),/seed|mismatch/i);
	h[0].seed--;
	a.rows.pop();
	assert.throws(()=>releaseStudy(a),/Missing|Incomplete/i);
});

test("C3 exploratory precision treats four linked stages as one pair and keeps each model's weight fixed",async()=>{
	const {diagnosticPairs}=await import("../evals/harness-bench/lib/release.mjs");
	const {rows}=await studyFixture("C3-D");
	const cases=rows.map(r=>({...r,quality:true,feature:1,checksOnly:true,agentMs:60000,process:{selfTests:2}}));
	const h=cases.filter(c=>c.label==="H111");
	for(const r of h.slice(0,4)) Object.assign(r,{quality:false,strict:false,agentMs:120000,process:{selfTests:1}});
	const results=diagnosticPairs(cases);
	assert.equal(results.length,4);
	const item=results.at(-1);
	assert.deepEqual([item.left,item.right,item.wins,item.ties,item.losses],["H111","N",0,14,1]);
	assert.equal(item.quality,-1/15);
	assert.equal(item.agentMinutes,4/15);
	assert.equal(item.selfTests,-4/15);
	assert.equal(item.strict,-1/15);
	assert.equal(item.checksOnly,0);
	assert.equal(item.feature,0);
	assert.equal(item.permutation.n,32768);
	assert.equal(item.permutation.p,1);
	assert.equal(item.upper,0);
	assert.ok(item.lower<item.quality);
	assert.deepEqual(item.leaveOne,[-1/12,0]);
	assert.deepEqual(diagnosticPairs(cases.toReversed()),results);
	assert.throws(()=>diagnosticPairs(cases.slice(1)),/pair/i);
	for(const r of h)r.quality=r.model!==h[0].model;
	const constant=diagnosticPairs(cases).at(-1);
	assert.equal(constant.lower,-1/3);
	assert.equal(constant.upper,-1/3);
	assert.equal(constant.permutation.p,2/32);
});

test("seven projects weigh equally, a weaker holdout warns, and only a fall to zero or a lower overall score blocks",async()=>{
	const {releaseStudy}=await import("../evals/harness-bench/lib/release.mjs");
	const a=await studyFixture("VERIFY");
	const current=a.rows.filter(r=>r.label==="H111-current");
	const next=a.rows.filter(r=>r.label==="H111-next");
	for (const r of next.filter(r=>r.task==="V1").slice(0,4))fail(r);
	assert.equal(releaseStudy(a).canSwitch,false);
	const oldK5=current.filter(r=>r.task==="K5");
	fail(oldK5[0]);
	let s=releaseStudy(a);
	assert.ok(s.holdoutWarning);
	assert.equal(s.arms["H111-next"].quality,s.arms["H111-current"].quality);
	assert.equal(s.canSwitch,true);
	oldK5[0].activity.process.jobStarts=1;
	assert.equal(releaseStudy(a).canSwitch,false);
	next.find(r=>r.task==="K2").activity.process.jobStarts=1;
	assert.equal(releaseStudy(a).canSwitch,true);
	for (const label of ["H111-current","H111-next"]) {
		const arm=a.rows.filter(r=>r.label===label);
		for (const r of arm.filter(r=>r.task==="K1").slice(0,5))fail(r);
	}
	s=releaseStudy(a);
	assert.equal(s.canSwitch,true);
	assert.equal(s.meetsTarget,false);
	assert.equal(s.guards.Background.current.hits,1);
	assert.equal(s.guards.Background.current.n,30);
	assert.equal(s.guards.Plan.assessable,false);
	assert.ok(s.holdoutWarning);
});

test("a four-stage holdout is one project and regressions lower quality without changing the r3 score",async()=>{
	const {aggregateRuns}=await import("../evals/harness-bench/lib/statistics.mjs");
	const {describeRuns}=await import("../evals/harness-bench/lib/reporting.mjs");
	const a=await studyFixture("VERIFY");
	for(const r of a.rows) {
		r.timing={agentMs:1,wallMs:1};
		r.requests={total:1};
		r.cost={actual:1,normalized:1,tokens:{total:1}};
	}
	const items=a.rows.filter(r=>r.label==="H111-next" && r.model==="qwen4-max" && r.repeat===1);
	const sample=items.filter(r=>r.task==="V1");
	fail(sample[0],[feature,regression]);
	const runs=aggregateRuns(items);
	assert.equal(runs.length,7);
	assert.equal(runs.find(r=>r.task==="V1").quality,0.75);
	assert.equal(describeRuns(runs)[0].quality,6.75/7);
	assert.equal(describeRuns(runs)[0].score,1);
});
const source=process.argv.indexOf("--p0-archive");
if(source>=0)test("frozen Mac P0 retains all 24 historical judgments and 286 matched real receipts",async()=>{
	const {loadExperiment}=await import("../evals/harness-bench/lib/archive.mjs");
	const {describeQuality}=await import("../evals/harness-bench/lib/release.mjs");
	const a=loadExperiment(process.argv[source+1],{refresh:true});
	const valid=a.rows.filter(r=>r.valid);
	assert.equal(valid.length,24);
	assert.equal(valid.reduce((n,r)=>n+r.audit.matched,0),286);
	const {N,H111}=describeQuality(valid);
	const stats=r=>[r.passed,r.strictPassed,r.failedStages,r.episodes.length,r.functional,r.timingOnly,r.selfTests];
	assert.deepEqual(stats(N),[12,10,0,0,1,2,50]);
	assert.deepEqual(stats(H111),[7,3,5,3,0.9375,4,41]);
	assert.deepEqual(Object.values(H111.models).map(r=>r.selfTests).sort((a,b)=>a-b),[8,16,17]);
});

test("preregistered quality sensitivity uses the P3 cells only and cannot change primary scores",async()=>{
	const {design}=await import("../evals/harness-bench/lib/design.mjs");
	const {qualitySensitivity}=await import("../evals/harness-bench/lib/analysis.mjs");
	const {primaryData}=await import("../evals/harness-bench/lib/statistics.mjs");
	const rows=design({suite:"P3-W1"}).flatMap(b=>b.variants.map(({arm})=>({...b,arm,mode:"live",valid:true,audited:true,
		cost:1,score:1,quality:arm==="H111"?.5:1})));
	const mix=primaryData([...rows,{...rows[0],quality:0,suite:"VERIFY"}]);
	const result=qualitySensitivity(mix,20261219);
	assert.equal(result.H1.estimate,-.5);
	assert.equal(result.H1.permutation.n,512);
	assert.equal(result.H2.estimate,-.125);
	assert.equal(result.H5.estimate,Math.log(.5));
	assert.equal(result.H5.test.n,512);
	assert.ok(mix.h1.every(r=>r.score===1));
});

test("v1 archives can select only their original verifier and workload without overriding v2",async()=>{
	const {replayInputs}=await import("../evals/harness-bench/lib/grading.mjs");
	const {fingerprint}=await import("../evals/harness-bench/lib/evidence.mjs");
	const {digest}=await import("../evals/harness-bench/lib/relay.mjs");
	const {readFileSync}=await import("node:fs");
	const {taskSpec}=await import("../evals/harness-bench/lib/catalog.mjs");
	const {fileURLToPath}=await import("node:url");
	const base=fileURLToPath(new URL("../evals/harness-bench/versions/v1/",import.meta.url));
	const spec=taskSpec("C3",2);
	const hash=digest(readFileSync(base+"workload.mjs")), verifierHash=fingerprint(base+"C3/grader");
	const old=replayInputs(spec,{verifierHash,workloadHash:hash});
	assert.equal(old.verifier,base+"C3/grader");
	assert.equal(old.workloadFile,base+"workload.mjs");
	assert.equal(replayInputs(spec,{verifierHash:fingerprint(spec.verifier)}).verifier,spec.verifier);
	assert.throws(()=>replayInputs(spec,{verifierHash:"stale"}));
	assert.throws(()=>replayInputs(spec,{verifierHash,workloadHash:"stale"}));
});

test("release reports are offline and preserve terminal causes separately from pure check results",async()=>{
	const {parseCli}=await import("../evals/harness-bench/lib/options.mjs");
	const {stageCause}=await import("../evals/harness-bench/lib/release-output.mjs");
	const cmd=["--release-report","in","--study","timing","--out","out"];
	assert.equal(parseCli(cmd).action,"release-report");
	assert.throws(()=>parseCli(cmd.concat("--live")));
	assert.throws(()=>parseCli(cmd.concat("--seed","17")));
	assert.equal(stageCause(row([feature,timing],{failure:"model",strict:false})),"仅计时");
	assert.equal(stageCause(row([feature],{failure:"model",hygiene:{clean:false}})),"资源残留");
	assert.equal(stageCause(row([feature,regression],{failure:"model"})),"回归");
	assert.equal(stageCause(row([feature],{failure:"timeout"})),"超时");
	assert.equal(stageCause(row([feature],{strict:true})),"严格通过");
});

if(source>=0)test("local P0 packet attaches immutable patches, all 672 timing observations and historical tool costs",async t=>{
	const {loadExperiment}=await import("../evals/harness-bench/lib/archive.mjs");
	const {releaseOutput}=await import("../evals/harness-bench/lib/release-output.mjs");
	const {mkdtempSync,rmSync,readFileSync}=await import("node:fs");
	const {tmpdir}=await import("node:os");
	const dir=mkdtempSync(tmpdir()+"/p0-packet-");
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const a=loadExperiment(process.argv[source+1],{refresh:true});
	const packet=await releaseOutput(a,dir,process.argv[source+2]);
	assert.equal(packet.cases.length,24);
	assert.equal(packet.telemetry.N.requests,138);
	assert.equal(packet.telemetry.H111.requests,148);
	assert.deepEqual(packet.telemetry.H111.schemaBytes,[8083]);
	assert.equal(packet.telemetry.H111.calls.todo,13);
	assert.equal(packet.timing.comparisons.length,12);
	assert.equal(packet.telemetry.H111.taskContexts,null);
	assert.equal(packet.timing.comparisons.reduce((n,r)=>n+r.N.count40+r.N.count80+r.H111.count40+r.H111.count80,0),576);
	assert.equal(readFileSync(dir+"/stages.csv","utf8").trim().split("\n").length,25);
	assert.match(readFileSync(dir+"/index.html","utf8"),/58\.33%/);
	assert.match(readFileSync(dir+"/report.md","utf8"),/12\/12/);
});

test("local review notes must bind to the experiment and remain plain text in both formats",async()=>{
	const {reviewNotes}=await import("../evals/harness-bench/lib/release-output.mjs");
	const notes={source:"case",findings:["The short note"]};
	assert.deepEqual(reviewNotes("case",notes),["The short note"]);
	assert.throws(()=>reviewNotes("unrelated",notes));
	assert.throws(()=>reviewNotes("case",{...notes,findings:[{}]}));
});

test("V1 is a four-step external holdout and never included with the r3 corpus or custom runs",async()=>{
	const {taskSpec,readPrompt,solution}=await import("../evals/harness-bench/lib/catalog.mjs");
	const {design}=await import("../evals/harness-bench/lib/design.mjs");
	const {existsSync}=await import("node:fs");
	const {join}=await import("node:path");
	assert.throws(()=>design({tasks:["V1"]}));
	assert.throws(()=>taskSpec("V1",5));
	const seen=new Set();
	for(const stage of [1,2,3,4]) {
		const spec=taskSpec("V1",stage);
		assert.match(spec.dir,/holdouts\/V1$/);
		seen.add(readPrompt(spec));
		assert.ok(existsSync(join(spec.source,"src","timeline.js")));
		assert.ok(!existsSync(join(spec.source,"grader")));
		assert.ok(existsSync(join(spec.verifier,"verify.mjs")));
		assert.notDeepEqual(solution(spec),solution(spec,"alternate"));
		for(const m of ["mutant1","mutant2","mutant3"]) assert.notDeepEqual(solution(spec),solution(spec,m));
	}
	assert.equal(seen.size,4);
});

test("a live holdout requires its two frozen builds and the completed diagnostic",async()=>{
	const {parseCli}=await import("../evals/harness-bench/lib/options.mjs");
	const live=["--suite","VERIFY","--live","--evidence","review"];
	assert.throws(()=>parseCli(live),/candidate-build/);
	const options=parseCli(live.concat(["--candidate-build","build.json","--baseline","finished"]));
	assert.ok(options.candidateBuild.endsWith("build.json"));
	assert.ok(options.baseline.endsWith("finished"));
	assert.throws(()=>parseCli(["--suite","K","--candidate-build","build.json"]));
});

test("the alternate image applies only to H111-next, detached scoring remains common, and one holdout cannot be spent twice",async t=>{
	const {executionBuild,reserveHoldout}=await import("../evals/harness-bench/lib/release-build.mjs");
	const {mkdtempSync,rmSync}=await import("node:fs");
	const {tmpdir}=await import("node:os");
	const dir=mkdtempSync(tmpdir()+"/holdout-guard-");
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const plan={suite:"VERIFY",mode:"live",experiment:"fixture",fingerprint:"demo",provenance:{productHash:"a",holdoutHash:"f".repeat(64)},
		images:{V1:"old"},candidate:{image:"compact",productHash:"b",gitHead:"new-head"}};
	for (const label of ["N","C","H111-current","H111-next"]) {
		const b=executionBuild({suite:"VERIFY",task:"V1",label},plan);
		assert.equal(b.image,label==="H111-next"?"compact":"old");
		assert.equal(b.scorerImage,"old");
		assert.equal(b.provenance.productHash,label==="H111-next"?"b":"a");
		assert.equal(b.provenance.gitHead,label==="H111-next"?"new-head":undefined);
	}
	assert.throws(()=>executionBuild({suite:"VERIFY",task:"V1",label:"H111-next"},{...plan,candidate:null}));
	reserveHoldout(dir,{...plan,mode:"dry-run"});
	reserveHoldout(dir,plan);
	assert.throws(()=>reserveHoldout(dir,{...plan,experiment:"new"}),/retired|consumed|EEXIST/);
});

test("preparing a candidate never retags production and requires an explicit offline build",async()=>{
	const {parseCli}=await import("../evals/harness-bench/lib/options.mjs");
	const {candidateTags}=await import("../evals/harness-bench/lib/provenance.mjs");
	assert.equal(parseCli(["--prepare-candidate","--out","tmp"]).action,"prepare-candidate");
	assert.throws(()=>parseCli(["--prepare-candidate","--live"]));
	assert.throws(()=>parseCli(["--prepare-candidate","--candidate-build","x"]));
	assert.throws(()=>candidateTags("short"));
	const tags=candidateTags("b".repeat(64));
	assert.deepEqual(Object.keys(tags).sort(),["pi-bench:product","pi-bench:wave1"]);
	assert.equal(new Set(Object.values(tags)).size,2);
	for(const tag of Object.values(tags)) assert.match(tag,/^pi-bench:verify-b{64}-(product|agent)$/);
});

test("the candidate archive must seal both distinct immutable runtime and benchmark images from a clean commit",async t=>{
	const {candidateBuild}=await import("../evals/harness-bench/lib/release-build.mjs");
	const {seal}=await import("../evals/harness-bench/lib/provenance.mjs");
	const {mkdtempSync,rmSync,writeFileSync}=await import("node:fs");
	const {tmpdir}=await import("node:os");
	const dir=mkdtempSync(tmpdir()+"/candidate-build-"),file=dir+"/candidate.json";
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const product="sha256:"+"d".repeat(64), agent="sha256:"+"e".repeat(64), current="sha256:"+"0".repeat(64);
	const provenance={sdk:"1.10.0",protocol:94,adapterHash:"c".repeat(64),arch:"arm64",host:"darwin",node:"v22",docker:"linux",
		sourceHash:"a".repeat(64),productHash:"b".repeat(64)};
	const inputs={provenance,images:{K1:current}};
	const stamp={...provenance,kind:"candidate",gitHead:"a".repeat(40),clean:true,productHash:"c".repeat(64),sourceHash:"7".repeat(64),
		images:{"pi-bench:product":product,"pi-bench:wave1":agent}};
	function load(change,resolve=id=>id) {
		writeFileSync(file,JSON.stringify(seal({...stamp,...change})));
		return candidateBuild(file,inputs,resolve);
	}
	assert.equal(load({}).productImage,product);
	assert.equal(load({}).image,agent);
	for(const wrong of [{clean:false},{gitHead:"no"},{kind:"test"},{sourceHash:provenance.sourceHash},{protocol:95},
		{images:{"pi-bench:wave1":agent}},{images:{...stamp.images,"pi-bench:product":agent}},
		{images:{...stamp.images,"pi-bench:wave1":current}},{productHash:provenance.productHash}]) assert.throws(()=>load(wrong));
	assert.throws(()=>load({},id=>id===product?current:id));
});

test("C3-D timings use one matched reference for each four-arm stage, and never pool missing timings with zeros",async()=>{
	const {timingOrder,timingSummary}=await import("../evals/harness-bench/lib/stability.mjs");
	const order=timingOrder("C3-D");
	assert.equal(order.length,300);
	const first=[];
	for(let i=0;i<order.length;i+=5){
		const group=order.slice(i,i+5);
		first.push(group[0].arm);
		assert.equal(new Set(group.map(r=>r.stage+"-"+r.round)).size,1);
		assert.deepEqual(group.map(r=>r.arm).sort(),["C","H000","H111","N","reference"]);
	}
	for(const label of ["N","C","H000","H111","reference"]) assert.equal(first.filter(v=>v===label).length,12);
	const rows=order.map(r=>{
		const base=(1+r.round)*3;
		const n=base*({N:1,C:2,H000:3,H111:4,reference:1})[r.arm];
		return {...r,samples:{40:[n,n,n],80:r.arm==="C"?null:[2*n,2*n,4*n]},thresholdMs:80};
	});
	const result=timingSummary(rows,"C3-D");
	assert.equal(result.comparisons.length,12);
	for(const r of result.comparisons){
		assert.equal(r.H111.relative40,4);
		assert.equal(r.H000.relative80,3);
		assert.equal(r.C.count80,0);
		assert.equal(r.C.relative80,null);
		assert.equal(r.N.count40,5);
	}
	assert.throws(()=>timingSummary(rows));
	assert.throws(()=>timingSummary(rows.slice(5),"C3-D"));
	rows.find(r=>r.arm==="reference").samples[40]=null;
	assert.throws(()=>timingSummary(rows,"C3-D"));
});

test("paired input parity checks the entire normal conversation and excludes child and plan contexts", async()=>{
	const {requestAgreement}=await import("../evals/harness-bench/lib/release-output.mjs");
	const labels=["N","C","H000","H111"];
	const receipt={actorHint:"parent-normal",systemHash:"sys",coreToolsHash:"core",generationHash:"settings"};
	const items=labels.map(label=>({sample:{label,task:"C3",repeat:1,stage:1,model:"same",first:{
		promptHash:"prompt",settingsHash:"meta",systemHash:"sys"}},receipts:[receipt,{...receipt}]}));
	items[3].receipts.push({actorHint:"subagent",systemHash:"other"},{actorHint:"parent-plan"});
	const a=requestAgreement(items,labels);
	assert.equal(a.pairs,1);
	assert.deepEqual(a.normal.coreToolsHash,{known:1,equal:1});
	assert.deepEqual(a.normal.systemHash,{known:1,equal:1});
	items[3].receipts[1].generationHash="changed";
	assert.deepEqual(requestAgreement(items,labels).normal.generationHash,{known:1,equal:0});
	delete items[3].receipts[1].coreToolsHash;
	assert.deepEqual(requestAgreement(items,labels).normal.coreToolsHash,{known:0,equal:0});
	assert.deepEqual(requestAgreement(items.slice(1),labels).normal.generationHash,{known:0,equal:0});
});

test("stage provenance rejects swapped builds, scoring images, labels, quotas or settings",async()=>{
	const {checkStageBuild}=await import("../evals/harness-bench/lib/release-build.mjs");
	const manifest={suite:"VERIFY",mode:"live",images:{V1:"old"},quota:{memory:"1g"},contextWindow:262144,reserveTokens:16384,
		keepRecentTokens:20000,provenance:{sourceHash:"old",productHash:"P",buildId:"1",holdoutHash:"V1"},
		candidate:{sourceHash:"new",productHash:"Q",buildId:"2",image:"alt"}};
	const stage={...manifest.provenance, ...manifest.candidate,suite:"VERIFY",task:"V1",arm:"H111",label:"H111-next",scorerImage:"old",
		quota:manifest.quota,settings:{contextWindow:262144,reserveTokens:16384,keepRecentTokens:20000,thinkingLevel:"high",maxTokens:32768}};
	checkStageBuild(manifest,stage);
	for(const wrong of [{sourceHash:"old"},{scorerImage:"alt"},{image:"old"},{buildId:"1"},{quota:{}},{label:"H111-current"},{holdoutHash:"V2"},
		{settings:{...stage.settings,thinkingLevel:"medium"}}]) assert.throws(()=>checkStageBuild(manifest,{...stage,...wrong}));
});

test("request accounting also protects parity fields and latency against changes",async()=>{
	const {checkReceipts}=await import("../evals/harness-bench/lib/archive.mjs");
	for (const key of ["toolsHash","systemHash","toolCount","ttftMs","queueMs","durationMs"]) {
		assert.throws(()=>checkReceipts([{requestId:"a",[key]:1}],[{requestId:"a",[key]:2}]),/mismatch/);
	}
});

test("release decisions use a complete terminal attempt history without resampling model failures",async()=>{
	const {releaseStudy}=await import("../evals/harness-bench/lib/release.mjs");
	const a=await studyFixture("C3-D");
	a.runs=a.rows.filter(r=>r.stage===1).map(r=>({blockId:r.blockId,label:r.label,attempt:1,valid:true,status:"completed",failure:null,generation:0}));
	const first=a.runs[0];
	const block=a.rows.filter(r=>r.blockId===first.blockId && r.label===first.label);
	assert.equal(releaseStudy(a).startCandidate,false);
	a.runs.shift();
	assert.throws(()=>releaseStudy(a),/attempt|ledger/i);
	a.runs.unshift({...first,valid:false,status:"failed",failure:"gateway"},{...first,attempt:2});
	for(const r of block) r.attempt=2;
	assert.equal(releaseStudy(a).startCandidate,false);
	a.runs[0].failure="model";
	assert.throws(()=>releaseStudy(a),/attempt|retry/i);
	a.runs[0].failure="environment";
	block.at(-1).attempt=1;
	assert.throws(()=>releaseStudy(a),/attempt/i);
	block.at(-1).attempt=2;
	a.runs[1].generation=1;
	assert.throws(()=>releaseStudy(a),/attempt|replacement/i);
});

test("a paused diagnostic counts complete runs and complete four-way blocks but cannot decide the release",async()=>{
	const {pausedDiagnostic,releaseStudy}=await import("../evals/harness-bench/lib/release.mjs");
	const {parseCli}=await import("../evals/harness-bench/lib/options.mjs");
	const a=await studyFixture("C3-D");
	a.runs=a.rows.filter(r=>r.stage===1).map(r=>({blockId:r.blockId,label:r.label,attempt:1,valid:true,status:"completed",generation:0}));
	assert.throws(()=>pausedDiagnostic(a));
	const failed=a.runs.find(r=>r.label==="H111");
	Object.assign(failed,{failure:"gateway",status:"failed",valid:false});
	const missing=a.rows.filter(r=>r.blockId===failed.blockId && r.label===failed.label);
	for(const r of missing)r.valid=false;
	const report=pausedDiagnostic(a);
	assert.equal(report.paused.absent.length,1);
	assert.equal(report.paused.pairedBlocks,14);
	assert.equal(report.paused.paired.N.stages,56);
	assert.equal(report.arms.H111.stages,56);
	assert.equal(report.arms.N.stages,60);
	assert.deepEqual(report.paused.bounds,[-4/60,0]);
	assert.equal(report.startCandidate,undefined);
	assert.equal(report.gap,undefined);
	assert.throws(()=>releaseStudy(a));
	for(const failure of ["model","timeout","harness"]){
		failed.failure=failure;
		assert.throws(()=>pausedDiagnostic(a));
	}
	failed.failure="gateway";
	missing[0].valid=true;
	assert.throws(()=>pausedDiagnostic(a));
	missing[0].valid=false;
	a.runs.at(-1).status="running";
	assert.throws(()=>pausedDiagnostic(a));
	assert.equal(parseCli(["--release-report","archive","--paused"]).paused,true);
	assert.equal(parseCli(["--timing-study","archive","--paused","--evidence","cal"]).paused,true);
	assert.throws(()=>parseCli(["--suite","C3-D","--live","--paused"]));
	assert.throws(()=>parseCli(["--resume","archive","--paused"]));
});

test("read-only progress shows the fixed sample, charges and running attempts without interim quality or credentials",async t=>{
	const {mkdtempSync,rmSync}=await import("node:fs");
	const {tmpdir}=await import("node:os");
	const out=mkdtempSync(tmpdir()+"/progress-");
	const {parseCli}=await import("../evals/harness-bench/lib/options.mjs");
	t.after(()=>rmSync(out,{recursive:true,force:true}));
	assert.equal(parseCli(["--progress",out]).action,"progress");
	assert.throws(()=>parseCli(["--progress",out,"--live"]));
	assert.throws(()=>parseCli(["--progress",out,"--out",out]));
	const {readProgress}=await import("../evals/harness-bench/lib/progress.mjs");
	const {Ledger}=await import("../evals/harness-bench/lib/ledger.mjs");
	const {design}=await import("../evals/harness-bench/lib/design.mjs");
	const {saveJson}=await import("../evals/harness-bench/lib/evidence.mjs");
	const {seal}=await import("../evals/harness-bench/lib/provenance.mjs");
	const manifest=seal({experiment:"fixture",suite:"C3-D",mode:"live",budget:72000,blocks:design({suite:"C3-D"})});
	saveJson(out+"/manifest.json",manifest);
	const db=new Ledger(out,manifest);
	t.after(()=>db.close());
	const [a,b]=db.pending(manifest.blocks[0]);
	const failed=db.start(a);
	db.stage(failed,1,"retry");
	db.finish(failed,{status:"failed",failure:"gateway"});
	const retry=db.start(a);
	for(const n of [1,2,3,4]) db.stage(retry,n,"valid-"+n);
	db.finish(retry,{status:"failed",failure:"model"});
	const active=db.start(b);
	db.dispatch(active,{requestId:"never-print-me",stage:1});
	const p=readProgress(out);
	assert.equal(p.planned.stages,240);
	assert.equal(p.planned.runs,60);
	assert.equal(p.attempts,3);
	assert.equal(p.finished,1);
	assert.equal(p.stages,4);
	assert.equal(p.retryable,1);
	assert.equal(p.running.length,1);
	assert.equal(p.queued,58);
	assert.equal(p.requests,1);
	assert.equal(p.pendingReceipts,1);
	assert.ok(!JSON.stringify(p).match(/never-print-me|quality|passRate|failed|modelFailure|score/));
	assert.equal(db.spent,1);
	db.respond({requestId:"never-print-me",status:200});
	assert.equal(readProgress(out).pendingReceipts,0);
});

test("reviewed roots can merge overlapping failed checks in one run and never double count a regression",async()=>{
	const {reviewCauses}=await import("../evals/harness-bench/lib/release-output.mjs");
	const {releaseStudy}=await import("../evals/harness-bench/lib/release.mjs");
	const a=await studyFixture("C3-D");
	const rows=a.rows.filter(r=>r.label==="H111").slice(0,4);
	fail(rows[0],[{name:"parse",ok:false}]);
	fail(rows[1],[{name:"parse",ok:false,regression:true},{name:"save",ok:false}]);
	fail(rows[2],[{name:"parse",ok:true,regression:true},{name:"restore",ok:false}]);
	fail(rows[3],[{name:"parse",ok:false,regression:true}]);
	const result=releaseStudy(a);
	const {model,task,repeat,label}=rows[0];
	const entry={model,task,repeat,label,description:"Missing values are not validated",checks:[["parse",1],["save",2]]};
	const one=reviewCauses(result,[entry]);
	assert.equal(one.confirmed.length,1);
	assert.deepEqual(one.confirmed[0].stages,[1,2]);
	assert.equal(one.unassigned,2);
	assert.equal(one.affectedStages,2);
	assert.throws(()=>reviewCauses(result,[entry,entry]));
	assert.throws(()=>reviewCauses(result,[{...entry,repeat:4}]));
	assert.throws(()=>reviewCauses(result,[{...entry,checks:[["parse",2]]}]));
	assert.throws(()=>reviewCauses(result,[{...entry,checks:[]}]));
	assert.equal(reviewCauses(result,[entry,{...entry,checks:[["parse",4]]}]).affectedStages,3);
});

test("gateway waits and errors stay visible even after a successful in-session retry",async()=>{
	const {requestHealth}=await import("../evals/harness-bench/lib/release-output.mjs");
	const h=requestHealth([{status:502,durationMs:300000},{status:200,durationMs:90000,ttftMs:64000},
		{status:200,durationMs:25000,ttftMs:1200},{status:499,durationMs:5100}]);
	assert.deepEqual(h.statuses,{"200":2,"502":1,"499":1});
	assert.equal(h.gatewayErrors,1);
	assert.equal(h.gatewayMs,300000);
	assert.equal(h.cancelled,1);
	assert.equal(h.slowWaits,1);
	assert.equal(h.slowFirstTokenMs,64000);
	assert.equal(h.missingTTFT,2);
	const partial=requestHealth([{status:200,streamError:true,durationMs:602033,ttftMs:250}]);
	assert.equal(partial.gatewayErrors,0);
	assert.equal(partial.streamErrors,1);
	assert.equal(partial.streamMs,602033);
});
