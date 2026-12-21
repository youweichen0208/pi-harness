import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waveModels } from "../evals/harness-bench/lib/gateway.mjs";
import { approvalTemplate, verifyMapping, verifyApproval, verifyCalibration } from "../evals/harness-bench/lib/qualification.mjs";
import * as gates from "../evals/harness-bench/lib/gates.mjs";
import { workloadHash } from "../evals/harness-bench/lib/grading.mjs";
import { checkReceipts } from "../evals/harness-bench/lib/archive.mjs";

const observed = { gatewayId:"a".repeat(64),models:waveModels,repeats:20,requests:60,
	mapping:Object.fromEntries(waveModels.map(m=>[m,["response-"+m]])) };
const probes=Array.from({length:60},(_,i)=>{
	const model=waveModels[i%3];
	return {requestId:"probe"+i,model,responseModel:"response-"+model,status:200,usageSource:"anthropic",usage:{input:1,output:1}};
});
test("mapping needs twenty distinct successful receipts per requested model and the exact reviewed return set",()=>{
	assert.doesNotThrow(()=>verifyMapping(observed,probes));
	for(const change of [{requestId:"probe1"},{model:waveModels[1]},{status:429},{usage:null},{responseModel:"unknown"}]){
		assert.throws(()=>verifyMapping(observed,[{...probes[0],...change},...probes.slice(1)]));
	}
	const review=approvalTemplate(observed,"tasks");
	assert.equal(verifyApproval(review,observed,"tasks").mapping,false);
	review.mappingConfirmed=true;
	assert.equal(verifyApproval(review,observed,"tasks").mapping,true);
	assert.equal(verifyApproval(review,observed,"other").tasks,false);
	assert.equal(verifyApproval(review,observed,"tasks").prices,false);
	review.prices=Object.fromEntries(waveModels.map(m=>[m,{semantics:"standard",input:1,output:4,cacheRead:.1,cacheWrite:0}]));
	assert.equal(verifyApproval(review,observed,"tasks").prices,true);
	review.mapping[waveModels[1]].push("other");
	assert.equal(verifyApproval(review,observed,"tasks").mapping,false);
});
test("a claimed green calibration cannot override a surviving mutant or malformed performance bound",()=>{
	const checks = Object.fromEntries(["initial","reference","alternate","mutant1","mutant2","mutant3"].map(k=>{
		const ok=["reference","alternate"].includes(k);
		return [k,{valid:true,expected:ok,ok,elapsed:4,checks:[{name:"property",ok}]}];
	}));
	const sample={ok:true,task:"C3",stage:1,promptHash:"a",checks,performanceSamples:[4,2,5],thresholdMs:12,workloadHash};
	assert.doesNotThrow(()=>verifyCalibration(sample,"C3",1,"a"));
	assert.throws(()=>verifyCalibration({...sample,thresholdMs:14},"C3",1,"a"));
	checks.mutant2.checks[0].ok=true;
	assert.throws(()=>verifyCalibration(sample,"C3",1,"a"));
});
test("matching counts do not hide swapped IDs, duplicate records or billing changes",()=>{
	const receipts=probes.slice(0,2);
	assert.doesNotThrow(()=>checkReceipts(receipts,[...receipts].reverse()));
	assert.throws(()=>checkReceipts(receipts,[receipts[1],receipts[1]]));
	assert.throws(()=>checkReceipts(receipts,[receipts[1],{...receipts[0],usage:{input:2}}]));
});
test("repository gates include all nine project commands, integration evidence and diff checks",()=>{
	const commands=gates.gateCommands().map(c=>c.name);
	for(const key of ["check:lockfile","check:protocol","check:testenv","check:test-integrity","typecheck","test","build",
		"test:pi-contract","test:smoke","bench","diff","docker-interaction","docker-accounting"]) assert.ok(commands.includes(key));
});
test("wiki smoke screenshots on a clean checkout do not invalidate gate inputs, other test changes still do", t=>{
	const dir=mkdtempSync(join(tmpdir(),"bench-gate-"));
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const source=join(dir,"wiki-bootstrap-model-test.mjs");
	writeFileSync(source,"initial");
	const baseline=gates.gateInputs(dir);
	mkdirSync(join(dir,"scratch"));
	for(const platform of ["win32","linux"]) for(const width of [720,900,1100]) {
		writeFileSync(join(dir,"scratch",`wiki-controls-${platform}-${width}.png`),"generated");
	}
	assert.equal(gates.gateInputs(dir),baseline);
	for(const file of ["scratch/other.png","scratch/wiki-controls-win32-600.png","wiki-controls-linux-900.png","scratch/a.mjs"]) {
		writeFileSync(join(dir,file),"changed");
		assert.notEqual(gates.gateInputs(dir),baseline,file);
		rmSync(join(dir,file));
	}
	writeFileSync(source,"edited");
	assert.notEqual(gates.gateInputs(dir),baseline);
});

test("gateway probes bind the outbound names to all 60 receipts without changing registered IDs", () => {
	const names = Object.fromEntries(waveModels.map(m => [m,m.split("/").at(-1)]));
	const plain = { ...observed,upstreamModels:names };
	const rows = probes.map(row => ({...row,upstreamModel:names[row.model]}));
	assert.doesNotThrow(()=>verifyMapping(plain,rows));
	assert.throws(()=>verifyMapping(observed,rows));
	assert.throws(()=>verifyMapping(plain,probes));
	assert.throws(()=>verifyMapping(plain,[...rows.slice(0,-1),{...rows.at(-1),upstreamModel:"different"}]));
	const unknown = {...names,[waveModels[0]]:"another-model"};
	assert.throws(()=>verifyMapping({...observed,upstreamModels:unknown},probes.map(r=>({...r,upstreamModel:unknown[r.model]}))));
});
