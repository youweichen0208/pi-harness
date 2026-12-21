import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { design } from "../evals/harness-bench/lib/design.mjs";
import { Ledger } from "../evals/harness-bench/lib/ledger.mjs";
import { saveJson } from "../evals/harness-bench/lib/evidence.mjs";
import { loadExperiment, safeArtifact } from "../evals/harness-bench/lib/archive.mjs";

test("only completed attempts contribute to analysis, every dispatch contributes to cost including ungraded interruptions", t => {
	const out = mkdtempSync(join(tmpdir(),"archive-"));
	t.after(() => rmSync(out,{recursive:true,force:true}));
	const blocks = design({tasks:["K1"],models:["fixture"],matrix:["N"],repeats:2});
	const manifest = {experiment:"example",suite:"custom",blocks,budget:10,prices:{
		fixture:{semantics:"standard", input:1,output:2,cacheRead:3,cacheWrite:4},
	}};
	saveJson(join(out,"manifest.json"),manifest);
	const db = new Ledger(out,manifest);
	try {
		for (const [i,b] of [blocks[0],...blocks].entries()) {
			const a = db.start(db.pending(b)[0]);
			const item={requestId:"request"+i,stage:1,status:200,model:"fixture",usage:{input:100,output:10}};
			db.dispatch(a,item);
			db.respond(item);
			if (!i) { db.finish(a,{status:"interrupted",failure:"environment"}); continue; }
			const artifact=join(a.relative,"s1");
			const summary={experiment:"example",arm:a.arm,task:b.task,repeat:b.repeat,label:a.label,stage:1,attempt:a.attempt,
				model:b.model,strict:true,outcome:{ok:true,score:1},audit:{ok:true},timing:{},cost:{}};
			saveJson(join(out,artifact,"manifest.json"),{ ...summary,id:["example","K1","fixture","N",b.repeat,1,a.attempt] });
			saveJson(join(out,artifact,"summary.json"),summary);
			db.stage(a,1,artifact);
			db.finish(a,{status:"completed"});
		}
	} finally { db.close(); }
	const archive = loadExperiment(out);
	assert.equal(archive.charges.requests,3);
	assert.equal(archive.charges.actual,360/1e6);
	assert.equal(archive.charges.excluded,1);
	assert.equal(archive.rows.length,2);
	assert.equal(new Set(archive.rows.map(x=>x.key)).size,2);
	assert.equal(archive.rows[0].cost.actual,120/1e6);
	assert.equal(archive.rows[0].rerun,true);
	assert.equal(archive.rows[1].rerun,false);
	assert.throws(()=>safeArtifact(out,"../otherwise"), /archive/);
	assert.throws(()=>safeArtifact(out,"/outside"), /archive/);
});
test("reports bind each replay and its budget scores to the archived experiment, row and immutable patch", async t=>{
	const {writeFileSync}=await import("node:fs");
	const {digest}=await import("../evals/harness-bench/lib/relay.mjs");
	const {scoreChecks}=await import("../evals/harness-bench/lib/grading.mjs");
	const {attachReplays}=await import("../evals/harness-bench/lib/archive.mjs");
	const {seal}=await import("../evals/harness-bench/lib/provenance.mjs");
	const dir=mkdtempSync(join(tmpdir(),"pi-replay-links-"));
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const artifact="case",key="a",patchHash=digest("patch");
	const snapshot="snapshots/"+patchHash+".patch";
	const checkpoint={name:"time-25",limit:1000,agentMs:252,tokens:34,type:"turn_end",snapshot};
	const result=scoreChecks([{name:"api",ok:true},{name:"performance",ok:false}]);
	const outcome=scoreChecks([{name:"api",ok:true},{name:"performance",ok:true}]);
	const proof={key,artifact,patchHash,result,valid:true,identical:false,
		checkpoints:[{...checkpoint,score:result.score,ok:result.ok,passed:result.passed,total:result.total,checks:result.checks}]};
	const packet={experiment:"experiment",results:[proof],identical:0,checkpoints:1,count:1,allowUpdatedVerifier:false};
	const input=()=>({dir,manifest:{experiment:"experiment"},rows:[{key,artifact,valid:true,outcome,snapshots:{snapshot,checkpoints:[checkpoint]}}]});
	const file=join(dir,"rescore.json");
	const save=data=>saveJson(file,seal(data));
	saveJson(join(dir,artifact,"summary.json"),{});
	saveJson(join(dir,artifact,"snapshots","index.json"),{});
	writeFileSync(join(dir,artifact,"changes.patch"),"patch");
	writeFileSync(join(dir,artifact,snapshot),"patch");
	save(packet);
	const archive=input();
	attachReplays([archive],[dir]);
	assert.equal(archive.rows[0].outcome.ok,true);
	assert.equal(archive.rows[0].rescore.result.ok,false);
	assert.equal(archive.rows[0].rescore.checkpoints[0].score,1);
	assert.equal(archive.replays[0].performanceOnly,1);
	for(const wrong of [{experiment:"other"},{results:[]},{results:[{...proof,artifact:"different"}]},
		{results:[{...proof,patchHash:"other"}]},{results:[{...proof,checkpoints:[{...proof.checkpoints[0],score:0}]}]}]) {
		save({...packet,...wrong});
		assert.throws(()=>attachReplays([input()],[dir]));
	}
	save(packet);
	writeFileSync(join(dir,artifact,snapshot),"modified");
	assert.throws(()=>attachReplays([input()],[dir]),/patch/i);
	writeFileSync(join(dir,artifact,snapshot),"patch");
	writeFileSync(join(dir,artifact,"changes.patch"),"modified");
	assert.throws(()=>attachReplays([input()],[dir]),/patch/i);
});
