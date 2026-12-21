import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { testEnv } from "../../../tests/lib/test-env.mjs";
import { startEvalRelay } from "./relay.mjs";
import { waveModels } from "./gateway.mjs";
import { quantile, sum } from "./statistics.mjs";
import { design, size } from "./design.mjs";
import { schedule } from "./schedule.mjs";
import { loadExperiment } from "./archive.mjs";
import { readJson, saveJson } from "./evidence.mjs";
import { seal, verifySeal, localInputs } from "./provenance.mjs";
import { costOf } from "./audit.mjs";

const levels=[1,8,12,16];
const sampleCount=u=>Math.ceil(24/u)*u;
export function resourceSlots(host,quota,maxSlots=4) {
	const parts=quota.memory.match(/^(\d+)([kmg])$/);
	if (!parts || !Number.isFinite(host.memory) || !Number.isFinite(host.cpus) || !quota.cpus) throw Error("Unresolved Docker resources");
	const limit=Number(parts[1])*1024**(" kmg".indexOf(parts[2]));
	return Math.max(0,Math.min(maxSlots,Math.floor(host.cpus/quota.cpus)-1,Math.floor(host.memory/limit)-1));
}
export function dockerResources() {
	const [cpus,memory]=execFileSync("docker",["info","--format","{{.NCPU}} {{.MemTotal}}"],
		{ env:testEnv(),encoding:"utf8",timeout:30000 }).trim().split(/\s+/).map(Number);
	return {cpus,memory};
}
export function validateLoad({runs,rows},count) {
	const overlapMs=Math.min(...runs.map(r=>r.endedAt))-Math.max(...runs.map(r=>r.startedAt));
	if (count<2 || runs.length!==count || rows.length!==count || !(overlapMs>0) ||
		!runs.every(r=>r.status==="completed" && r.valid) || !rows.every(r=>r.strict && r.audit?.ok)) throw Error("Host load check failed");
	return {overlapMs,slots:count,peaks:rows.map(r=>r.hygiene?.peakBytes)};
}
export function loadBlocks(concurrency,localWave=false) {
	if (!Number.isInteger(concurrency) || concurrency<2 || concurrency>(localWave?6:4)) throw Error("Invalid load width");
	const matrix=["H111","N","H011","H110","C","H000"].slice(0,concurrency);
	const query={models:["dry-run-model"],tasks:["K1"],matrix};
	if (!localWave) return design(query);
	const blocks=[];
	for (let i=0;i<matrix.length;i+=2) {
		const [block]=design({...query,matrix:matrix.slice(i,i+2)});
		blocks.push({...block,id:block.id+"-load-"+i});
	}
	return blocks;
}
export async function measureHost(out,{localWave=false}={}) {
	const inputs=localInputs(["K1"],undefined,{release:localWave});
	const host=dockerResources();
	const concurrency=resourceSlots(host,inputs.quota,localWave?6:4);
	if (concurrency<2) throw Error("Docker capacity below two agents plus a scorer");
	const blocks=loadBlocks(concurrency,localWave);
	const manifest=seal({experiment:"capacity-"+randomUUID(),mode:"dry-run",suite:"custom",blocks,concurrency,
		budget:size(blocks).requests,upstreamConcurrency:8,localWave,...inputs});
	saveJson(join(out,"manifest.json"),manifest,{exclusive:true});
	await schedule(out,manifest);
	return {host,quota:inputs.quota,buildId:inputs.provenance.buildId,...validateLoad(loadExperiment(out,{refresh:true}),concurrency)};
}
// Interleave sequential baselines with bursts, rotating the model order each pass.
export function probeSchedule() {
	const batches=[];
	for (let i=0;i<24;i++) {
		for (let m=0;m<waveModels.length;m++) {
			const model=waveModels[(m+i)%waveModels.length];
			for (const u of levels) if (i%u===0) batches.push({model,u});
		}
	}
	return batches;
}
export function selectCapacity(records,slots) {
	const p95={};
	for (const u of levels) {
		p95[u]={};
		for (const model of waveModels) {
			const rows=records.filter(r=>r.model===model && r.u===u);
			if (rows.length!==sampleCount(u)) throw Error("Incomplete capacity measurements");
			const valid=rows.every(r=>r.status===200 && Number.isFinite(r.ttftMs) && r.ttftMs>0);
			const ms=valid?quantile(rows.map(r=>r.ttftMs),.95):null;
			const baseline=u===1?ms:p95[1][model].ms;
			const ratio=ms && baseline?ms/baseline:null;
			p95[u][model]={ms,n:rows.length,ratio,ok:ratio!==null && ratio<=1.2};
		}
	}
	const u=levels.findLast(x=>x>1 && Object.values(p95[x]).every(m=>m.ok));
	return {p95,ok:!!u && slots>=2,upstreamConcurrency:u??null,concurrency:slots};
}
// A partially dispatched burst has no comparable latency distribution. Never
// replace it with an additional burst or silently reuse only fast responses.
export function recoverBursts(events,mapping) {
	const sequence=probeSchedule(), outstanding=new Map(), ids=new Set(), records=[];
	let next=0,done=0;
	for (const row of events) {
		const batch=sequence[next];
		if (!batch || row.batch!==next || row.u!==batch.u || row.model!==batch.model || !row.requestId) {
			throw Error("Changed capacity probe order");
		}
		if (row.type==="dispatch") {
			if (ids.has(row.requestId)) throw Error("Duplicate capacity dispatch");
			ids.add(row.requestId);
			outstanding.set(row.requestId,row.upstreamAt);
			continue;
		}
		if (!outstanding.has(row.requestId) || row.upstreamAt!==outstanding.get(row.requestId) ||
			!Number.isInteger(row.status) || row.status===200 && (!mapping[row.model]?.includes(row.responseModel) || !row.usage)) {
			throw Error("Invalid capacity receipt");
		}
		outstanding.delete(row.requestId);
		records.push(row);
		if (++done===batch.u) {
			if (outstanding.size) throw Error("Unexpected extra capacity dispatch");
			next++;
			done=0;
		}
	}
	if (done || outstanding.size) throw Error("Incomplete capacity burst. Check the receipt journal before continuing");
	return {next,records};
}
export async function measureCapacity(out,{connection,mapping,prices,budget,p0,localWave=false,signal}) {
	const sequence=probeSchedule();
	const count=sum(sequence.map(b=>b.u));
	if (budget!==undefined && budget<count) throw Error("Insufficient capacity probe budget");
	const host=join(out,"host.json"),trace=join(out,"traffic.jsonl");
	const resumed=localWave && existsSync(host);
	const load=resumed?verifySeal(readJson(host)):seal(await measureHost(
		join(out,localWave && existsSync(join(out,"host"))?"host-"+randomUUID():"host"),{localWave}));
	if (!resumed) saveJson(host,load);
	const prior=resumed && existsSync(trace)?readFileSync(trace,"utf8"):"";
	if (prior && !prior.endsWith("\n")) throw Error("Truncated capacity journal");
	const {next,records}=recoverBursts(prior.trim().split("\n").filter(Boolean).map(s=>JSON.parse(s)),mapping);
	let current,errors=records.filter(r=>r.status!==200).length;
	if (errors>records.length*.05) throw Error("Gateway errors exceed 5% in capacity probes");
	const relay=next===sequence.length?null:await startEvalRelay({ ...connection,mode:"live",allowedModels:waveModels,maxRequests:count-records.length,timeoutMs:7200000,
		onDispatch:({requestId,model,upstreamAt})=>appendFileSync(trace,JSON.stringify({type:"dispatch",...current,requestId,model,upstreamAt})+"\n",{mode:0o600}),
		onRecord:r=>{
			const item={...r,...current};
			records.push(item);
			appendFileSync(trace,JSON.stringify(item)+"\n",{mode:0o600});
		},
	});
	try {
		for (const [batch,{model,u}] of sequence.entries()) {
			if (batch<next) continue;
			signal?.throwIfAborted();
			current={u,batch};
			const pending=await Promise.allSettled(Array.from({length:u},async (_,i)=>{
				const response=await fetch(relay.baseUrl+"/v1/messages",{
					method:"POST",signal:AbortSignal.timeout(120000),
					headers:{"x-api-key":relay.leaseToken,"content-type":"application/json","anthropic-version":"2023-06-01"},
					body:JSON.stringify({model,stream:true,max_tokens:64,messages:[{role:"user",content:"Reply only OK. Check "+(batch*16+i)}]}),
				});
				await response.arrayBuffer();
			}));
			if (pending.some(p=>p.status==="rejected") || records.filter(r=>r.batch===batch).length!==u) throw Error("Missing capacity receipts");
			for (const r of records.slice(-u)) {
				if (r.status!==200) { errors++;continue; }
				if (!mapping[model].includes(r.responseModel) || !r.usage) throw Error("Unknown capacity response model or usage");
			}
			if (errors>records.length*.05) throw Error("Gateway errors exceed 5% in capacity probes");
			if (u>1) console.log(model,"U",u,records.length,"/",count);
		}
	} finally { await relay?.close(); }
	const costs=Object.fromEntries(waveModels.map(m=>[m,costOf(records.filter(r=>r.model===m),prices[m])]));
	const result=seal({p0,load,gatewayId:connection.gatewayId,requests:records.length,costs,...selectCapacity(records,load.slots)});
	saveJson(join(out,"capacity.json"),result);
	return result;
}
