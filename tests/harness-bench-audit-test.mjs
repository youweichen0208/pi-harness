import test from "node:test";
import assert from "node:assert/strict";
import { auditRequests, costOf } from "../evals/harness-bench/lib/audit.mjs";

const usage = { input: 10, output: 2, cacheRead: 4, cacheWrite: 2 };
const request = (id, extra) => ({ requestId: id, model: "m", status: 200, responseModel: "v1", usage, upstreamAt: 100, endedAt: 140, ...extra });
const attempt = (id, httpStatus = 200) => ({ safeResponseHeaders: { "x-request-id": id }, httpStatus, outcome: httpStatus === 200 ? "ok" : "http_error" });
const raw = { actor: "parent-normal", source: "hook", rawUsage: usage };
const main = { ...raw, seq: 1, sessionId: "a", attempts: [attempt("a", 429), attempt("b")] };
const child = { ...raw, actor: "subagent", seq: 1, sessionId: "b", attempts: [attempt("c")] };
const records = [request("c"), request("a", { status: 429, usage: undefined }), request("b")];
const mapping = { m: ["v1"] };

test("parallel child/parent and 429 retries reconcile by attempt, independent of usage ties and reused upstream IDs", () => {
	const data = { arm: "H111", mapping, records, hooks: [main, child] };
	const audit = auditRequests(data);
	assert.equal(audit.ok, true, JSON.stringify(audit));
	assert.equal(audit.actors.c, "subagent");
	assert.equal(audit.mainCoverage, 1);
	assert.equal(audit.matched, 3);
	assert.equal(auditRequests({ ...data, hooks: [main] }).ok, false);
	assert.equal(auditRequests({ ...data, hooks: [main, child, { ...main, sessionId: "z" }] }).ok, false);
	assert.equal(auditRequests({ ...data, mapping: { m: ["v2"] } }).drift.length, 2);
	assert.equal(auditRequests({ ...data, droppedCount: 1 }).ok, false);
});
test("split compaction consumes two wire requests and one summary, duplicated warm row costs only once", () => {
	const records = ["p", "q", "b"].map((id, i) => request(id, { summaryRequest: true, upstreamAt: 90 + i * 50, endedAt: 120 + i * 50 }));
	records.push(request("w"));
	const transcript = [{ type: "compaction", sessionId: "s", at: 177, usage: { input: 20, output: 4, cacheRead: 8, cacheWrite: 4 } },
		{ type: "branch_summary", sessionId: "s", at: 230, usage }, { type: "usage", kind: "cache_warm", at: 147, usage }];
	const events = [{ type: "compaction_start", sessionId: "s", at: 78 }, { type: "compaction_end", sessionId: "s", at: 180 },
		{ type: "branch_summary_start", sessionId: "s", at: 182 }, { type: "branch_summary_end", sessionId: "s", at: 240 }];
	const data = { arm: "C", mapping, records, hooks: [{ ...raw, actor: "cache-warm", attempts: [attempt("w")] }], transcript, events };
	const a = auditRequests(data);
	assert.equal(a.ok, true, JSON.stringify(a));
	assert.deepEqual(a.summaries.map(s => s.requestIds), [["p", "q"], ["b"]]);
	assert.equal(a.matched, 4);
	assert.equal(a.actors.w, "cache-warm");
	assert.equal(auditRequests({ ...data, transcript: transcript.slice(1) }).ok, false);
});
test("CLI RPC usage must match both transcript and relay", () => {
	const rec = request("a", { responseId: "msg-x" });
	const msg = { role: "assistant", usage, responseId: rec.responseId, timestamp: 98, stopReason: "stop" };
	const data = { arm: "N", records: [rec], mapping, transcript: [{ type: "message", message: msg }], events: [{ type: "rpc_assistant", ...msg }] };
	assert.equal(auditRequests(data).ok, true);
	assert.equal(auditRequests({ ...data, events: [] }).ok, false);
	assert.equal(auditRequests({ ...data, transcript: [] }).ok, false);
	assert.equal(auditRequests({ ...data, records: [{ ...rec, usage: { ...usage, input: 11 } }] }).ok, false);
});
test("a streamed HTTP 200 error and its successful retry use separate immutable usage snapshots",async t=>{
	const { auditArchive }=await import("../evals/harness-bench/lib/audit.mjs");
	const { mkdtempSync,mkdirSync,rmSync,writeFileSync }=await import("node:fs");
	const { tmpdir }=await import("node:os");
	const { join }=await import("node:path");
	const dir=mkdtempSync(join(tmpdir(),"pi-audit-retry-"));
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	for (const name of ["mirror","sessions"]) mkdirSync(join(dir,name));
	const save=(name,entries)=>writeFileSync(join(dir,name),entries.map(e=>JSON.stringify(e)+"\n").join(""));
	const partial={input:101,output:0,cacheRead:0,cacheWrite:0};
	const first={...attempt("a"),outcome:"stream_error",attempt:1};
	const hook={...raw,localSeq:3,runtimeId:"r",actorKey:"parent",attempts:[first],stopReason:"error",rawUsage:partial};
	const last={...hook,stopReason:"toolUse",rawUsage:usage,attempts:[first,{...attempt("b"),attempt:2}]};
	const message={role:"assistant",stopReason:"error",responseId:"p",timestamp:55,usage:partial};
	const data={wire:[request("a",{seq:1,usage:partial,responseId:"p",stopReason:""}),request("b",{seq:2,responseId:"q"})],
		monitor:[hook,last,last],messages:[{type:"session",id:"s"},{type:"message",message}]};
	function check({wire,monitor,messages}){
		save("trace.jsonl",wire.map(r=>({...r,type:"llm_response"})));
		save("mirror/s.jsonl",monitor);
		save("sessions/s.jsonl",messages);
		return auditArchive(dir,{arm:"C",mapping});
	}
	const result=check(data);
	assert.equal(result.ok,true,JSON.stringify(result));
	assert.deepEqual(result.streamErrors,["a"]);
	assert.equal(result.matched,2);
	assert.equal(result.total,2);
	assert.equal(costOf(data.wire).tokens.input,111);
	for (const change of [
		x=>x.monitor.shift(),
		x=>x.messages.pop(),
		x=>x.monitor[0].rawUsage={...usage},
		x=>x.monitor.at(-1).rawUsage={...partial},
		x=>x.monitor[0].actorKey="other",
		x=>x.messages[1].message.responseId="q",
		x=>x.wire[0].stopReason="tool_use",
		x=>x.wire[0].usage={...usage},
		x=>x.messages[1].message.usage={...usage},
		x=>x.monitor[0].attempts[0].outcome="ok",
	]) {
		const altered=structuredClone(data);
		change(altered);
		assert.equal(check(altered).ok,false,String(change));
	}
});
test("native Pi streamed HTTP errors must match both the RPC and the saved error by identity and usage",()=>{
	const partial={input:100,output:0,cacheRead:0,cacheWrite:0};
	const m={role:"assistant",model:"m",usage:partial,stopReason:"error",responseId:"p",timestamp:101};
	const next={...m,stopReason:"toolUse",responseId:"q",timestamp:200,usage};
	const records=[request("a",{seq:1,responseId:"p",usage:partial,stopReason:""}),request("b",{seq:2,responseId:"q"})];
	const d={arm:"N",records,mapping,events:[m,next].map(x=>({...x,type:"rpc_assistant"})),
		transcript:[m,next].map(message=>({type:"message",message}))};
	assert.deepEqual(auditRequests(d).streamErrors,["a"]);
	assert.equal(auditRequests(d).ok,true);
	assert.equal(auditRequests({...d,events:d.events.slice(1)}).ok,false);
	assert.equal(auditRequests({...d,transcript:d.transcript.slice(1)}).ok,false);
	assert.equal(auditRequests({...d,records:[{...records[0],usage},records[1]]}).ok,false);
});
test("a CLI timeout can append one local empty abort after a cancelled shell with no other dispatch", () => {
	const rec=request("a",{responseId:"a"});
	const msg={role:"assistant",usage,responseId:"a",model:"m",timestamp:99,stopReason:"toolUse"};
	const aborted={role:"assistant",stopReason:"aborted",model:"m",timestamp:170,
		usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0}};
	const end={toolCallId:"cmd",toolName:"bash",isError:true};
	const data={arm:"N",records:[rec],mapping,
		transcript:[msg,{...end,role:"toolResult"},{...aborted,content:[]}].map(message=>({type:"message",message})),
		events:[{type:"dispatch",requestId:"a"},{type:"rpc_assistant",...msg},
			{type:"tool_end",...end,detail:"Command aborted"},{type:"rpc_assistant",...aborted},
			{type:"run_error",message:"Agent timeout"},{type:"run_end",error:"Agent timeout"}]};
	const audit=auditRequests(data);
	assert.equal(audit.ok,true);
	assert.equal(audit.matched,1);
	assert.equal(audit.total,1);
	assert.equal(audit.localAbort.toolCallId,"cmd");
	for (const mutate of [
		x=>x.events.splice(3,0,{type:"dispatch",requestId:"unexpected"}),
		x=>x.events.splice(2,1),
		x=>x.events[3].timestamp++,
		x=>x.events[3].responseId="provider",
		x=>x.events[3].usage.input++,
		x=>x.events[5].error=undefined,
		x=>x.transcript[1].message.toolCallId="other",
		x=>x.transcript[2].message.content.push({type:"text",text:"received"}),
		x=>x.transcript.push(x.transcript[2]),
		x=>x.records.push(request("b")),
	]) {
		const copy=structuredClone(data);
		mutate(copy);
		assert.equal(auditRequests(copy).ok,false,String(mutate));
	}
});
test("prices apply to four disjoint categories and only cache reads change under normalization", () => {
	const schedule = { semantics: "inclusive-input", input: 1, output: 2, cacheRead: 0.5, cacheWrite: 3 };
	const cost = costOf([request("a")], schedule);
	assert.equal(cost.actual, (4 + 4 + 2 + 6) / 1e6);
	assert.equal(cost.normalized, (4 + 4 + 4 + 6) / 1e6);
	assert.equal(cost.tokens.total, 12);
	assert.equal(costOf([request("a")]).actual, null);
	assert.throws(() => costOf([request("a")], { ...schedule, input: -1 }));
});

test("append-only stage archives count a drop event once and reject edited prefixes", async t => {
	const { auditArchive } = await import("../evals/harness-bench/lib/audit.mjs");
	const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const root = mkdtempSync(join(tmpdir(), "audit-prefix-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	function setup(stage, counts) {
		const dir = join(root, stage);
		mkdirSync(join(dir, "mirror"), { recursive: true });
		writeFileSync(join(dir, "trace.jsonl"), "");
		writeFileSync(join(dir, "mirror/events.jsonl"), counts.map(count => JSON.stringify({ type: "dropped", count }) + "\n").join(""));
		return dir;
	}
	const first = setup("s1", [1, 2]), next = setup("s2", [1, 2, 3, 4]);
	assert.equal(auditArchive(next, { arm: "H111", previous: first }).droppedCount, 2);
	setup("s2", [2, 2, 3, 4]);
	assert.throws(() => auditArchive(next, { arm: "H111", previous: first }), /truncated|changed/);
});

test("a serial CLI retry event remains reusable for offline reanalysis", () => {
	const data = { arm: "N", records: [request("a", { status: 429, usage: undefined })],
		events: [{ type: "auto_retry_start", at: 120 }] };
	assert.deepEqual(auditRequests(data), auditRequests(data));
});

test("monitor entry uses exact stage evidence even when historical time matching would accept the wrong ID", async t => {
	const { auditArm, renderAuditMarkdown } = await import("../evals/harness-bench/lib/monitor-audit.mjs");
	const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = mkdtempSync(join(tmpdir(), "wave-wire-"));
	t.after(() => rmSync(dir, { recursive:true,force:true }));
	const save = (name,entry) => writeFileSync(join(dir,name), JSON.stringify(entry) + "\n");
	save("manifest.json", { stage:1,model:"m",arm:"H111",mapping:["v1"] });
	save("trace.jsonl",{ ...request("actual"),type:"llm_response" });
	mkdirSync(join(dir,"mirror"));
	save("mirror/s.jsonl", { ...raw, attempts:[attempt("wrong")] });
	assert.equal(auditArm(dir).ok,false);
	save("mirror/s.jsonl", { ...raw, attempts:[attempt("actual")] });
	const current = auditArm(dir);
	assert.equal(current.ok,true);
	assert.match(renderAuditMarkdown("case",current),/1\/1/);
});
