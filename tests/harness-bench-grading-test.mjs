import test from "node:test";
import assert from "node:assert/strict";
import { scoreChecks, grade } from "../evals/harness-bench/lib/grading.mjs";
import { taskPaths } from "../evals/harness-bench/lib/workspace.mjs";
import { bench } from "../evals/harness-bench/lib/build.mjs";

test("equal requirement group means and regressions are distinct", () => {
	const result = scoreChecks([{ name: "g1", group: "a", ok: true }, { name: "g2", group: "a", ok: false },
		{ name: "g3", group: "b", ok: true }, { name: "repo_tests_pass", ok: false }]);
	assert.equal(result.score, 0.75);
	assert.equal(result.regressionRate, 1);
	assert.equal(result.ok, false);
	assert.equal(scoreChecks([]).ok, false);
});
if (process.argv.includes("--docker")) test("the unmodified parser fails the detached, offline verifier", async () => {
	const task = taskPaths(bench, "t1-quick-fix");
	const result = await grade({ workspace: task.repoDir, verifier: task.verifyFile });
	assert.ok(result.score > 0 && result.score < 1, JSON.stringify(result));
	assert.equal(result.ok, false);
	assert.equal(result.total, 8);
});

if (process.argv.includes("--docker")) test("C3 performance measures a fixed workload separately from slow candidate-authored tests", {timeout:60000},async t=>{
	const {mkdtempSync,writeFileSync,rmSync}=await import("node:fs");
	const {join}=await import("node:path");
	const {tmpdir}=await import("node:os");
	const {taskSpec,gradeInputs}=await import("../evals/harness-bench/lib/catalog.mjs");
	const tmp=mkdtempSync(join(tmpdir(),"pi-workload-"));
	t.after(()=>rmSync(tmp,{recursive:true,force:true}));
	const spec=taskSpec("C3",1);
	const workspace=join(tmp,"work");
	gradeInputs(spec,workspace,"reference");
	writeFileSync(join(workspace,"tests","extra.test.js"),"await new Promise(r=>setTimeout(r,1400));\n");
	const score=await grade({workspace,verifier:spec.verifier,stage:1,benchmarkTask:"C3",thresholdMs:1200});
	assert.ok(score.ok,"candidate tests must run without counting against the workload threshold");
	assert.ok(score.verificationMs>=1400);
	assert.ok(score.elapsed<1200);
	assert.equal(score.samples.length,3);
	assert.equal(score.elapsed,score.samples.toSorted((a,b)=>a-b)[1]);
});

if (process.argv.includes("--docker")) test("the independent calendar implementation stays within the calibrated three-times workload bound", {timeout:120000},async t=>{
	const {mkdtempSync,rmSync}=await import("node:fs");
	const {join}=await import("node:path");
	const {tmpdir}=await import("node:os");
	const {taskSpec,gradeInputs}=await import("../evals/harness-bench/lib/catalog.mjs");
	const tmp=mkdtempSync(join(tmpdir(),"pi-calendar-perf-"));
	t.after(()=>rmSync(tmp,{recursive:true,force:true}));
	const spec=taskSpec("C2");
	async function sample(variant,i) {
		const workspace=join(tmp,variant+i);
		gradeInputs(spec,workspace,variant);
		const result=await grade({workspace,verifier:spec.verifier,stage:1,benchmarkTask:"C2"});
		assert.ok(result.ok && result.elapsed>0);
		return result.elapsed;
	}
	const references=[],alternates=[];
	for(let i=0;i<3;i++) {
		references.push(await sample("reference",i));
		alternates.push(await sample("alternate",i));
	}
	const median=a=>a.sort((x,y)=>x-y)[1];
	assert.ok(median(alternates)<=3*median(references),JSON.stringify({references,alternates}));
});
test("calendar alternative reuses only the fixed availability rules on repeated queries across DST",async t=>{
	const {mkdtempSync,rmSync}=await import("node:fs");
	const {join}=await import("node:path");
	const {tmpdir}=await import("node:os");
	const {openCalendar}=await import("../evals/harness-bench/tasks/C2/alternate/src/schedule.js");
	const directory=mkdtempSync(join(tmpdir(),"pi-calendar-dst-"));
	const weekly=Object.fromEntries(Array.from({length:7},(_,i)=>[String(i+1),[["00:00","06:00"]]]));
	const calendar=openCalendar({directory,staff:[{id:"1",zone:"America/New_York",weekly}]});
	t.after(()=>{calendar.close();rmSync(directory,{recursive:true,force:true});});
	const format=t.mock.method(Intl.DateTimeFormat.prototype,"formatToParts");
	const from=Date.UTC(2025,10,2,4);
	const query={from,to:from+7*3600000,staffId:"1",duration:15,zone:"UTC"};
	const before=calendar.slots(query);
	assert.equal(before.length,28);
	format.mock.resetCalls();
	const b=calendar.book({staffId:"1",customer:"abc",start:from+3600000,duration:15,key:"x"});
	const taken=calendar.slots(query);
	assert.equal(taken.length,27);
	assert.ok(!taken.some(s=>s.start===b.start));
	assert.ok(taken.some(s=>s.start===b.start+3600000));
	calendar.cancel(b.id);
	assert.deepEqual(calendar.slots(query),before);
	assert.equal(format.mock.callCount(),taken.length+before.length,"reformatted fixed rules");
});
test("timing is a strict delivery gate, not an extra public functional requirement",()=>{
	const checks=[{name:"type",group:"parse",ok:true},{name:"parse",group:"parse",ok:true},
		{name:"save",group:"io",ok:false},{name:"repo_tests_pass",ok:true}];
	const slow=scoreChecks([...checks,{name:"performance",ok:false}]);
	const fast=scoreChecks([...checks,{name:"performance",ok:true}]);
	assert.equal(slow.score,.5);
	assert.equal(fast.score,.5);
	assert.equal(slow.regressionRate,0);
	assert.equal(scoreChecks([{name:"ok",ok:true},{name:"performance",ok:false}]).ok,false);
	assert.equal(scoreChecks([{name:"performance",ok:true}]).ok,false);
});
