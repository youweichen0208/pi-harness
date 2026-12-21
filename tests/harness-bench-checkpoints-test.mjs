import { test } from "node:test";
import assert from "node:assert/strict";
import { checkpoints } from "../evals/harness-bench/lib/checkpoints.mjs";

test("a boundary crosses multiple checkpoints once, secret worktrees are never provided to the snapshotter", () => {
	let time = 0, tokens = 1, count = 0;
	const c = checkpoints({ timeLimit: 400, tokenLimit: 80, read: () => ({ agentMs: time, tokens }), save: () => String(++count) });
	c.boundary("agent_end");
	assert.equal(count, 0);
	time = 200; tokens = 31;
	c.boundary("turn_end");
	c.boundary("agent_settled");
	assert.equal(count, 1);
	assert.deepEqual(c.rows.map(r => r.name), ["time-25", "time-50", "tokens-25"]);
	time = 415; tokens = 90;
	c.boundary("agent_settled");
	assert.equal(count, 2);
	assert.equal(c.rows.length, 8);
	assert.equal(c.rows.at(-1).name, "tokens-100");
});
if(process.argv.includes("--docker")) test("both adapters freeze first-crossing token boundaries, then replay unchanged patches without a model", {timeout:120000}, async t=>{
	const {join}=await import("node:path");
	const {tmpdir}=await import("node:os");
	const {mkdtempSync,rmSync}=await import("node:fs");
	const {design,size}=await import("../evals/harness-bench/lib/design.mjs");
	const {localInputs,seal}=await import("../evals/harness-bench/lib/provenance.mjs");
	const {loadExperiment,rescore,attachReplays}=await import("../evals/harness-bench/lib/archive.mjs");
	const {readJson,saveJson}=await import("../evals/harness-bench/lib/evidence.mjs");
	const {schedule}=await import("../evals/harness-bench/lib/schedule.mjs");
	const {writeReports}=await import("../evals/harness-bench/lib/outputs.mjs");
	const temp=mkdtempSync(join(tmpdir(),"pi-boundaries-"));
	t.after(()=>rmSync(temp,{recursive:true,force:true}));
	const out=join(temp,"run"),replay=join(temp,"replay");
	const blocks=design({tasks:["K1"],models:["dry-run-model"]});
	const manifest=seal({...localInputs(["K1"]),blocks,experiment:"curves",mode:"dry-run",suite:"custom",
		concurrency:2,upstreamConcurrency:8,budget:size(blocks).requests,tokenLimits:{K1:6000}});
	saveJson(join(out,"manifest.json"),manifest);
	await schedule(out,manifest);
	const archive=loadExperiment(out,{refresh:true});
	assert.equal(archive.rows.length,2);
	const requests=archive.charges.requests;
	for(const r of archive.rows) {
		assert.ok(r.strict,r.arm);
		const points=r.snapshots.checkpoints;
		assert.deepEqual(points.map(p=>p.name),["tokens-25","tokens-50","tokens-75","tokens-100"],r.arm);
		assert.ok(points.every((p,i)=>p.tokens>=(i+1)*1500 && ["turn_end","agent_settled"].includes(p.type)));
	}
	const result=await rescore(archive,replay);
	assert.equal(result.identical,2);
	assert.equal(result.checkpoints,8);
	attachReplays([archive],[replay]);
	await writeReports(archive,replay);
	for(const row of readJson(join(replay,"cases.json"))) {
		assert.equal(row.checkpoints.length,4);
		assert.ok(row.checkpoints.at(-1).ok);
	}
	assert.equal(loadExperiment(out).charges.requests,requests);
});
