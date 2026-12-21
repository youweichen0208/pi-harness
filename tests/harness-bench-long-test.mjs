import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestTelemetryStore } from "../dist/server/pi/request-telemetry-store.js";
import { createBuildProfile } from "../evals/harness-bench/lib/build-profile.mjs";
import { startEvalRelay } from "../evals/harness-bench/lib/relay.mjs";
import { sendAnthropicSse } from "../evals/harness-bench/lib/dry-run-model.mjs";
import { TraceRecorder, readTrace } from "../evals/harness-bench/lib/trace.mjs";
import { auditArchive } from "../evals/harness-bench/lib/audit.mjs";

test("all 1200 wire IDs survive a single trimmed conversation with no telemetry drops", { timeout:60000 }, async t=>{
	const dir=mkdtempSync(join(tmpdir(),"pi-long-"));
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const id="11111111-2222-4444-8888-aaaaaaaaaaaa";
	const host={sessionId:id,runtimeId:"r1",entryType:"chat"};
	const profile=createBuildProfile("H111",join(dir,"mirror"));
	let now=100000;
	const store=new RequestTelemetryStore(join(dir,"data"),()=>now,profile);
	const trace=new TraceRecorder(join(dir,"trace.jsonl"));
	const relay=await startEvalRelay({maxRequests:1200,allowedModels:["fixture"],onRecord:r=>trace.record("llm_response",r),
		dryRunHandler:(payload,response)=>sendAnthropicSse(response,payload.model,[{type:"text",text:"DONE"}]),
	});
	try {
		for (let i=1;i<=1200;i++) {
			const response=await fetch(relay.baseUrl+"/v1/messages",{
				method:"POST",headers:{"x-api-key":relay.leaseToken,"content-type":"application/json"},
				body:JSON.stringify({model:"fixture",messages:[{role:"user",content:"turn "+i}],stream:true,max_tokens:512}),
			});
			assert.equal(response.status,200);
			await response.arrayBuffer();
			now+=250;
			const id=response.headers.get("x-request-id");
			const rec=store.ingest(host,{localSeq:i,source:"hook",actor:"parent-normal",actorKey:"parent",provider:"eval",model:"fixture",
				api:"anthropic-messages",thinkingLevel:"high",cacheRetention:"short",startedAt:now,endedAt:now+2,stopReason:"stop",ttlMs:300000,
				usage:{input:1200,output:240,cacheRead:600,cacheWrite:0,totalTokens:2040,promptTokens:1800},
				attempts:[{attempt:1,startedAt:now,httpStatus:200,outcome:"ok",safeResponseHeaders:{"x-request-id":id}}]});
			assert.equal(rec?.seq,i);
		}
	} finally { await relay.close(); }
	assert.equal(store.droppedCount,0);
	assert.equal(store.getHookRecords(id).records.length,500);
	assert.equal(readTrace(join(dir,"mirror",id+".jsonl")).length,1200);
	const audit=auditArchive(dir,{arm:"H111",mapping:{fixture:["fixture"]}});
	assert.equal(audit.ok,true,JSON.stringify(audit.issues.slice(0,5)));
	assert.equal(audit.matched,1200);
	assert.equal(audit.mainCoverage,1);
});
