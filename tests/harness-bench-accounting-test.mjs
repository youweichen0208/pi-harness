import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEvalRelay } from "../evals/harness-bench/lib/relay.mjs";
import { sendAnthropicSse, toolUse } from "../evals/harness-bench/lib/dry-run-model.mjs";
import { taskSpec, prepareCase } from "../evals/harness-bench/lib/catalog.mjs";
import { startTarget } from "../evals/harness-bench/lib/target.mjs";
import { openNative } from "../evals/harness-bench/lib/runner-native.mjs";
import { openHarness } from "../evals/harness-bench/lib/runner-harness.mjs";
import { TraceRecorder } from "../evals/harness-bench/lib/trace.mjs";
import { auditArchive } from "../evals/harness-bench/lib/audit.mjs";

async function account(t, arm, handler, settings = {}) {
	const temp=realpathSync(mkdtempSync(join(tmpdir(),"pi-account-")));
	t.after(()=>rmSync(temp,{recursive:true,force:true}));
	const cwd=join(temp,"work"),dir=join(temp,"output");
	prepareCase(taskSpec("K1"),cwd);
	const docker=process.argv.includes("--docker");
	const trace=new TraceRecorder(join(dir,"trace.jsonl"));
	const relay=await startEvalRelay({ arm, socketPath:docker?join(temp,"m.sock"):undefined, dryRunHandler:handler,
		timeoutMs:48000, maxRequests:12, onRecord:r=>trace.record("llm_response",r) });
	try {
		const target=await startTarget({docker,cwd,arm,relay,model:"fixture",...settings});
		try {
			const runner=await (arm==="N"?openNative:openHarness)({target,relay,trace});
			try {
				const result=await runner.stage({prompt:"Report the health of this workspace.",artifactDir:dir,trace});
				assert.equal(result.end,"done");
			} finally { await runner.close(dir); }
		} finally { await target.close(); }
	} finally { await relay.close(); }
	const audit=auditArchive(dir,{arm,mapping:{fixture:["fixture"]}});
	const diagnostic=JSON.stringify({ audit, events:trace.events.map(r=>r.type), records:relay.records.map(r=>[r.status,r.summaryRequest]) });
	assert.equal(audit.ok,true,diagnostic);
	assert.equal(audit.total,relay.requests);
	assert.equal(audit.droppedCount,0);
	return {audit,diagnostic,records:relay.records};
}

for (const arm of ["N","C"]) {
	test(arm+" actual provider 429 retry is charged and traced exactly once per HTTP attempt", {timeout:90000},async t=>{
		const {records,audit}=await account(t,arm,({model},res,{seq})=>{
			if (seq===1) {
				res.writeHead(429,{"content-type":"application/json","retry-after":"0.1"});
				res.end(JSON.stringify({ type:"error",error:{type:"rate_limit_error",message:"rate limit"} }));
			} else sendAnthropicSse(res,model,[{type:"text",text:"DONE"}]);
		});
		assert.deepEqual(records.map(r=>r.status),[429,200]);
		assert.equal(audit.matched,2);
	});
	test(arm+" actual split compaction maps both summaries to the merged usage entry", {timeout:90000},async t=>{
		let count=0;
		const {audit,diagnostic}=await account(t,arm,({model},res,{meta})=>{
			if (meta.summaryRequest) return sendAnthropicSse(res,model,[{type:"text",text:"Checkpoint summary."}],{inputTokens:120,outputTokens:10,cacheRead:0});
			count++;
			if (count===1) return sendAnthropicSse(res,model,[{type:"text",text:"Continue?"}]);
			if (count===2) return sendAnthropicSse(res,model,[toolUse("read",{path:"src/format.js"})]);
			return sendAnthropicSse(res,model,[{type:"text",text:"The source is available. ".repeat(30)+"\nDONE"}],
				{inputTokens:count===3?30100:120,outputTokens:120,cacheRead:0});
		},{contextWindow:32768,maxTokens:8192,reserveTokens:4096,keepRecentTokens:32});
		assert.ok(audit.summaries.some(s=>s.requestIds.length===2 && s.equal),diagnostic);
	});
}
