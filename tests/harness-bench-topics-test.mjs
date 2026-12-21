import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { design, size } from "../evals/harness-bench/lib/design.mjs";
import { schedule } from "../evals/harness-bench/lib/schedule.mjs";
import { loadExperiment } from "../evals/harness-bench/lib/archive.mjs";
import { localInputs, seal } from "../evals/harness-bench/lib/provenance.mjs";
import { readJson, saveJson } from "../evals/harness-bench/lib/evidence.mjs";
import { readTrace } from "../evals/harness-bench/lib/trace.mjs";

if (process.argv.includes("--docker")) test("P4 interventions and reset stages exercise actual SDK paths", {timeout:300000}, async t=>{
	const keep=process.argv.includes("--out");
	const out=keep?resolve(process.argv[process.argv.indexOf("--out")+1]):mkdtempSync(join(tmpdir(),"pi-topics-"));
	if(keep) mkdirSync(out);
	else t.after(()=>rmSync(out,{recursive:true,force:true}));
	const phase=suite=>design({suite,models:["dry-run-model"]}).filter(b=>b.repeat===1);
	const blocks=phase("P4").filter(b=>b.topic!=="forced-plan" || ["B1","C3"].includes(b.task)).concat(phase("P3-R"));
	const inputs=localInputs(blocks.map(b=>b.task));
	const manifest=seal({...inputs,experiment:"integration",mode:"dry-run",blocks,concurrency:2,upstreamConcurrency:8,
		budget:size(blocks).requests,maxRequests:40,timeoutMs:45000});
	saveJson(join(out,"manifest.json"),manifest,{exclusive:true});
	const status=await schedule(out,{...manifest,
		onStage:r=>console.log(r.label,r.stage,r.failure,r.audit.matched+"/"+r.audit.total,r.error??""),
		onFinish:(_,r)=>{if(r.environmentError) console.error(r.environmentError);}});
	assert.equal(status.pending,0);
	assert.equal(status.attempts,18);
	const {rows,charges}=loadExperiment(out,{refresh:true});
	assert.equal(rows.length,21);
	assert.equal(charges.excluded,0);
	assert.equal(charges.unreceipted,0);
	for (const r of rows) {
		const dir=join(out,r.artifact);
		const meta=readJson(join(dir,"manifest.json"));
		const events=readTrace(join(dir,"trace.jsonl"));
		const hint=r.label+" "+r.stage+" "+r.failure+" "+JSON.stringify(r.audit);
		assert.ok(r.strict && r.audit.ok && r.hygiene.clean,hint);
		assert.equal(r.audit.matched,r.audit.total,hint);
		if(r.topic==="strategy" && r.arm==="H111" || r.topic==="forced-plan" && r.stage===1) {
			const plan=events.find(e=>e.type==="plan_approved");
			assert.ok(plan,hint);
			const strategy=r.topic==="strategy"?r.label.slice(5):"execute";
			assert.equal(plan.action,strategy,hint);
			assert.equal(plan.from!==plan.to,strategy==="execute",hint);
			assert.equal(meta.planTrigger,"slash");
			assert.equal(meta.approval,strategy);
			if(strategy==="compact")assert.ok(r.activity.summaryTokens>0,hint);
		}
		if (r.topic==="forced-plan" && r.stage>1) {
			assert.equal(meta.planTrigger,"natural",hint);
			assert.equal(r.activity.plans,0,hint);
			assert.equal(r.activity.workflowApprovals,0,hint);
		}
		if(r.topic==="isolation") {
			assert.equal(meta.childIsolation,r.label.slice(5),hint);
			assert.equal(r.activity.subagentCalls,1,hint);
			assert.equal(new Set(events.filter(e=>e.type==="subagent_status").map(e=>e.id)).size,3,hint);
			assert.ok(r.activity.childTokens>0,hint);
			const isolation=events.filter(e=>e.type==="worktree_diagnostic" && /pi-subagent\//.test(e.detail));
			assert.equal(isolation.length>0,r.label==="H111-worktree",hint);
		}
		if(r.topic==="background") {
			assert.equal(r.activity.backgroundCommands,r.label==="H111-job"?1:0,hint);
			assert.ok(r.activity.shell>0,hint);
			assert.equal(r.activity.jobFailures,0,hint);
			assert.ok(events.some(e=>e.type==="tool_end" && e.toolName==="bash" && !e.isError),hint);
			assert.ok(!events.some(e=>e.type==="tool_end" && e.isError),hint);
		}
		if(r.topic==="64k")assert.deepEqual([meta.settings.contextWindow,meta.settings.reserveTokens,meta.settings.keepRecentTokens],[65536,16384,20000]);
		if(r.track==="reset") {
			assert.equal(r.topic,"reset-"+r.stage);
			assert.equal(readTrace(join(dir,"session.jsonl")).filter(e=>e.message?.role==="user").length,1);
			assert.ok(readFileSync(join(dir,"changes.patch"),"utf8").includes("src/server.js"));
		}
	}
});
