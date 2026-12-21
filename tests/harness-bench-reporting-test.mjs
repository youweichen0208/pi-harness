import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { analyzeArchives, describeRuns, stageMetrics, timeOverlap } from "../evals/harness-bench/lib/reporting.mjs";
import { writeReports } from "../evals/harness-bench/lib/outputs.mjs";

test("overlap and planning metrics use union time, exact actor attribution, and do not copy message text",()=>{
	assert.equal(timeOverlap([[1,9],[2,8],[8,12]],[[0,5],[6,13]]),10);
	const value=stageMetrics([
		{type:"llm_response",actorHint:"parent-plan",upstreamAt:1,endedAt:4,usage:{input:10,output:10}},
		{type:"llm_response",actorHint:"subagent",upstreamAt:2,endedAt:7,usage:{input:20,output:30}},
		{type:"job_status",status:"running",elapsedMs:3,id:"1",ts:new Date(3).toISOString()},
		{type:"job_status",status:"completed",elapsedMs:6,id:"1",ts:new Date(6).toISOString()},
		{type:"ask_answered",detail:"NEVER_EMBED"},
	], "standard");
	assert.equal(value.parentTokens,20);
	assert.equal(value.planningTokens,20);
	assert.equal(value.childTokens,50);
	assert.equal(value.backgroundOverlapMs,3);
	assert.equal(value.ask,1);
	assert.ok(!JSON.stringify(value).includes("NEVER_EMBED"));
});
test("project metrics weight runs within project first and report costs only when measured",()=>{
	const run=(task,score)=>({task,model:"m",label:"N",arm:"N",suite:"P1",topic:"pilot",wave:1,score,strict:score===1,agentMs:40,tokens:2,cost:null});
	const data=describeRuns([run("A1",0),run("B1",1),run("B1",1)]);
	assert.equal(data.length,1);
	assert.equal(data[0].score,.5);
	assert.equal(data[0].delivered,2);
	assert.equal(data[0].perDelivery,null);
});
test("P0 alone cannot produce confirmatory claims, dashboard escapes untrusted labels, raw traces and reviewer input",async t=>{
	const dir=mkdtempSync(join(tmpdir(),"pi-report-"));
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const model="</script><script>bad()</script>";
	const old={dir,manifest:{mode:"live",suite:"P0",experiment:"smoke",observed:{credential:"DO_NOT_EXPOSE"}},
		charges:{requests:3,excluded:0,tokens:10,actual:null,normalized:null},runs:[],voids:[],
		rows:[{key:"key",task:"K1",artifact:"example",model,mode:"live",suite:"P0",level:"K1",topic:"soak",track:"natural",experiment:"smoke",
			label:"N",arm:"N",repeat:1,attempt:1,stage:1,wave:1,blockId:"x",valid:true,strict:false,timing:{agentMs:90,wallMs:90},
			outcome:{ok:false,score:.25,passed:1,total:4,checks:[{name:"red",ok:false,detail:"DO_NOT_EXPOSE"}]},
			requests:{total:3},audit:{ok:true,matched:3,total:3},traffic:[],failure:"model",hygiene:{clean:true},cost:{actual:null,normalized:null,tokens:{total:10}}}]};
	const result=analyzeArchives([old]);
	assert.equal(result.confirmatory,null);
	assert.throws(()=>analyzeArchives([old,old]),/uplicate/);
	await writeReports(result,dir);
	const page=readFileSync(join(dir,"dashboard.html"),"utf8");
	assert.ok(!page.includes("DO_NOT_EXPOSE") && !page.includes("bad()</script>"));
	assert.match(page,/预算检查点/);
	for (const name of ["report.md","components.md","decisions.md","cases.md"]) assert.ok(readFileSync(join(dir,name),"utf8").length>60);
	assert.match(readFileSync(join(dir,"report.md"),"utf8"),/尚无确证性结论/);
	const decisions=readFileSync(join(dir,"decisions.md"),"utf8");
	for (const name of ["简单 Bug 修复","强耦合深度推理","大型成熟仓库维护","多模块并行开发","前后端完整产品","长时间持续开发","超长上下文任务"]) {
		assert.ok(decisions.includes(name),name);
	}
	const table=JSON.parse(readFileSync(join(dir,"analysis.json"),"utf8")).decisionTable;
	assert.equal(table.length,7);
	assert.ok(table.every(r=>r.native===null && r.harness===null && r.recommendation===null));
});
test("task footer activity is based on wire evidence and is unknown for historical traces",()=>{
	const request={type:"llm_response",actorHint:"parent-normal",usage:{input:50,cacheRead:20,output:10}};
	assert.equal(stageMetrics([request]).taskContexts,null);
	assert.equal(stageMetrics([{...request,taskContext:false}]).taskContexts,0);
	const activity=stageMetrics([{...request,taskContext:true},{...request,taskContext:false},{...request,taskContext:true}]);
	assert.equal(activity.taskContexts,2);
	assert.equal(activity.taskContextCacheRead,40);
	assert.equal(activity.taskContextPrompt,140);
});
test("block spans include failed attempts and first-request hit rates only use the opening stage of a run",async ()=>{
	const {blockSpans,processSummary}=await import("../evals/harness-bench/lib/reporting.mjs");
	const attempt={experiment:"x",blockId:"b",generation:0,suite:"P0",task:"C3",model:"m"};
	const spans=blockSpans([{...attempt,startedAt:2,endedAt:3,valid:false},{...attempt,startedAt:6,endedAt:15,valid:true},
		{...attempt,generation:1,startedAt:27,endedAt:29,valid:true}]);
	assert.deepEqual(spans.map(r=>r.spanMs),[13,2]);
	const stage={...attempt,mode:"live",topic:"soak",valid:true,label:"N",cost:{tokens:{},firstHit:.5}};
	const rows=[{...stage,stage:1,runId:1},{...stage,stage:2,runId:1,cost:{tokens:{},firstHit:1}},{...stage,stage:1,runId:2}];
	assert.equal(processSummary(rows)[0].meanFirstHit,.5);
});
