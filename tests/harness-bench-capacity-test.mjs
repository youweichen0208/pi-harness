import test from "node:test";
import assert from "node:assert/strict";
import { resourceSlots, selectCapacity, probeSchedule, validateLoad } from "../evals/harness-bench/lib/capacity.mjs";
import { waveModels } from "../evals/harness-bench/lib/gateway.mjs";
import { quota } from "../evals/harness-bench/lib/provenance.mjs";

test("Docker quotas reserve one independent scorer and cap agents at four",()=>{
	assert.equal(resourceSlots({cpus:18,memory:8319410176},quota),2);
	assert.equal(resourceSlots({cpus:8,memory:100*1024**3},quota),3);
	assert.equal(resourceSlots({cpus:48,memory:100*1024**3},quota),4);
	assert.equal(resourceSlots({cpus:2,memory:1024},quota),0);
});
test("throughput qualification requires simultaneous, fully audited agent runs",()=>{
	const runs=[{startedAt:10,endedAt:30,status:"completed",valid:true},{startedAt:20,endedAt:50,status:"completed",valid:true}];
	const rows=[{audit:{ok:true},strict:true},{audit:{ok:true},strict:true}];
	assert.equal(validateLoad({runs,rows},2).overlapMs,10);
	assert.throws(()=>validateLoad({runs:[runs[0],{...runs[1],startedAt:31}],rows},2));
	assert.throws(()=>validateLoad({runs,rows:rows.slice(1)},2));
});
test("the largest passing concurrency has no model exceeding 1.20 of its own sequential p95",()=>{
	const sequence=probeSchedule();
	const records=sequence.flatMap(({model,u})=>Array.from({length:u},()=>({model,u,status:200,ttftMs:u===16&&model===waveModels[1]?121:u===12?120:100})));
	assert.equal(records.length,312);
	assert.equal(selectCapacity(records,2).upstreamConcurrency,12);
	assert.equal(selectCapacity(records.map(r=>({...r,ttftMs:100})),2).upstreamConcurrency,16);
	assert.throws(()=>selectCapacity(records.slice(1),2));
	const bad=records.map(r=>({...r,ttftMs:r.u===1?100:121}));
	assert.equal(selectCapacity(bad,2).ok,false);
});
