import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { design,size } from "../evals/harness-bench/lib/design.mjs";
import { paired, decompose, failureProfile, publishStatus } from "../evals/harness-bench/lib/local-report.mjs";

function sample(){
	const runs=[];
	for(const [task,repeat,delta] of [["A1",1,.5],["C3",1,-.25],["C3",2,-.25]]) {
		for(const [label,share] of [["N",0],["C",.25],["H000",.5],["H111",1]]) {
			const quality=.5+share*delta;
			runs.push({task,repeat,label,quality,model:"m",strict:quality===1,score:quality,agentMs:60000,tokens:200,requests:4});
		}
	}
	return runs;
}
test("project weighting and matched controls are robust to unbalanced counts and incomplete pairs",()=>{
	const runs=sample();
	const result=paired(runs);
	assert.equal(result.pairs,3);
	assert.equal(result.metrics.quality.estimate,.125);
	assert.deepEqual(result.outcomes,{win:1,tie:0,loss:2});
	assert.deepEqual(result.leaveOneOut.map(r=>r.quality),[-.25,.5]);
	assert.deepEqual(result.metrics.tokens.estimate,0);
	assert.equal(paired(runs.slice(1)).pairs,2);
	assert.throws(()=>paired([...runs,runs[0]]),/Duplicate/);
	const split=decompose(runs);
	assert.equal(split.length,4);
	assert.equal(split[0].metrics.quality.estimate,.03125);
	assert.equal(split[3].metrics.quality.estimate,split.slice(0,3).reduce((s,r)=>s+r.metrics.quality.estimate,0));
	assert.ok(decompose(runs.filter(r=>r.label!=="H000")).length===0);
});
test("timing-only failures and consecutive functional failures are counted separately",()=>{
	const row=(stage,ok,regression=false)=>({stage,runId:1,label:"H111",model:"m",task:"C3",valid:true,
		qualityPass:ok,strict:false,end:"done",failure:"model",hygiene:{clean:true},audit:{ok:true},
		outcome:{checks:[{name:"test",group:"g",ok,regression},{name:"performance",ok:false}]}});
	const group=failureProfile([row(1,true),row(2,false),row(3,false,true),{...row(4,false),valid:false}])[0];
	assert.equal(group.n,3);
	assert.equal(group.quality,1);
	assert.equal(group.timingOnly,1);
	assert.equal(group.checks[0].stages,2);
	assert.equal(group.checks[0].episodes,1);
	assert.equal(group.regressions,1);
});
test("local progress displays reviewed phases only and makes no early quality claims",t=>{
	const dir=mkdtempSync(join(tmpdir(),"pi-wave-progress-"));
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const wave={experiment:"one",provenance:{productHash:"abc",sdk:"1.10.0",protocol:94}};
	const progress={step:"P0",complete:false,finished:1,stages:5,planned:size(design({suite:"all"})),requests:51,
		gatewayErrors:0,pendingReceipts:0,running:[{}],retryable:0,skipped:0,updatedAt:"2026-12-19T14:00:00Z",
		phases:[{suite:"P0",planned:{runs:6,stages:24},reviewed:false,finished:1,stages:5,requests:51,skipped:0,running:[{}]}]};
	publishStatus(dir,wave,progress);
	const html=readFileSync(join(dir,"index.html"),"utf8");
	assert.match(html,/1,506/);
	assert.doesNotMatch(html,/href="P0|H111 领先|全部完成/);
	assert.ok(existsSync(join(dir,"progress.json")));
});
