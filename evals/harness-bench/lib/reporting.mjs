import { groupBy, mean, sum, quantile, contrast, aggregateRuns } from "./statistics.mjs";
import { confirmatory } from "./analysis.mjs";
import { design, size } from "./design.mjs";
import { functionalScore } from "./grading.mjs";
import { taskDecisions } from "./decisions.mjs";
import { isDeepStrictEqual } from "node:util";
export { stageMetrics, timeOverlap } from "./behaviour.mjs";

const completeSum=xs=>xs.length && xs.every(Number.isFinite)?sum(xs):null;
const success=xs=>mean(xs.map(x=>+x.strict));
const group=(rows,keys)=>[...groupBy(rows,r=>JSON.stringify(keys.map(k=>r[k]))).values()];
const count=(items,key)=>Object.fromEntries([...groupBy(items,key)].map(([k,v])=>[k,v.length]));
const projectEqual=(items,metric)=>mean(group(items,["task"]).map(p=>mean(p.map(metric))));
const costFields=["actual","normalized"];
export function describeRuns(runs,by=["mode","suite","topic","label"]) {
	return group(runs,by).map(items=>{
		const id=Object.fromEntries(by.map(k=>[k,items[0][k]]));
		const cost=completeSum(items.map(r=>r.cost)),normalized=completeSum(items.map(r=>r.normalized));
		const delivered=items.filter(r=>r.strict).length;
		const stability=group(items,["task","model","label"]).filter(c=>c.length>1);
		return {...id,n:items.length,projects:new Set(items.map(r=>r.task)).size,delivered,
			quality:projectEqual(items,r=>r.quality), qualityAll:projectEqual(items,r=>Number(r.qualityAll)),
			score:projectEqual(items,r=>r.score),code:projectEqual(items,r=>+r.code),strict:success(items),
			regression:mean(items.map(r=>r.regression).filter(Number.isFinite)),
			allSucceeded:mean(stability.map(c=>+c.every(r=>r.strict))),repeatDistribution:count(stability,c=>success(c).toFixed(3)),
			cost,normalized,perDelivery:delivered && cost!==null?cost/delivered:null,
			failures:count(items.filter(r=>r.failure),r=>r.failure),
			tokens:completeSum(items.map(r=>r.tokens)),requests:completeSum(items.map(r=>r.requests)),
			medianMs:quantile(items.map(r=>r.agentMs).filter(Number.isFinite),.5),
			p90Ms:quantile(items.map(r=>r.agentMs).filter(Number.isFinite),.9),wallMs:completeSum(items.map(r=>r.wallMs))};
	});
}

export function blockSpans(runs) {
	return group(runs,["experiment","blockId","generation"]).map(items=>{
		const {experiment,blockId,generation,suite,task,model,repeat,reason}=items[0];
		const start=Math.min(...items.map(r=>r.startedAt));
		const end=items.every(r=>Number.isFinite(r.endedAt))?Math.max(...items.map(r=>r.endedAt)):null;
		return {experiment,blockId,generation,suite,task,model,repeat,reason,attempts:items.length,
			valid:items.filter(r=>r.valid).length,start,end,spanMs:end!=null && Number.isFinite(start)?end-start:null};
	});
}
export function processSummary(rows) {
	return group(rows.filter(r=>r.valid && !r.legacy),["mode","suite","topic","label"]).map(items=>{
		const {mode,suite,topic,label}=items[0];
		const collect=f=>sum(items.map(r=>f(r)??0));
		const vals=f=>items.map(f).filter(Number.isFinite);
		const ttft=items.flatMap(r=>(r.traffic??[]).filter(t=>t[1]===200 && !t[3] && Number.isFinite(t[0])).map(t=>t[0]));
		const properties=new Set(items.flatMap(r=>Object.keys(r.activity??{})));
		const tools=new Set(items.flatMap(r=>Object.keys(r.harnessTax?.toolCounts??{})));
		const approve=items.filter(r=>r.activity?.workflowApprovals);
		const opening=[...groupBy(items,r=>JSON.stringify([r.experiment,r.runId])).values()].map(stages=>
			stages.reduce((first,r)=>r.stage<first.stage?r:first));
		return {mode,suite,topic,label,n:items.length,ttftP95:quantile(ttft,.95),ttftMedian:quantile(ttft,.5),
			tokens:Object.fromEntries(["input","output","cacheRead","cacheWrite"].map(k=>[k,collect(r=>r.cost.tokens[k])])),
			peakContext:Math.max(0,...vals(r=>r.cost.peakContext)),meanFirstHit:mean(opening.map(r=>r.cost.firstHit).filter(Number.isFinite)),
			firstCacheRead:sum(opening.map(r=>r.cost.firstCacheRead??0)),
			cacheBusts:collect(r=>r.tokens?.cacheBustCount),maxConcurrency:Math.max(0,...vals(r=>r.extensions?.subagents?.maxConcurrent)),
			planStages:collect(r=>Number(!!r.extensions?.plan?.planSubmitted)),approved:approve.length,afterApproval:approve.filter(r=>r.strict).length,
			fresh:collect(r=>Number(!!r.extensions?.plan?.freshContextUsed)),
			residue:collect(r=>Number(r.hygiene?.clean===false)),oom:collect(r=>Number(!!r.hygiene?.oom)),dropped:collect(r=>r.audit?.droppedCount),
			audited:collect(r=>Number(r.audit?.ok)),monitored:collect(r=>r.audit?.matched),total:collect(r=>r.audit?.total),interactions:collect(r=>r.interactions),
			times:Object.fromEntries(["agentMs","wallMs","queueMs","approvalMs","coldStartMs"].map(k=>[k,collect(r=>r.timing?.[k])])),
			tools:Object.fromEntries([...tools].map(k=>[k,collect(r=>r.harnessTax?.toolCounts?.[k])])),
			activity:Object.fromEntries([...properties].map(k=>[k,completeSum(items.map(r=>r.activity?.[k]))])),
		};
	});
}
function comparePair(left,right) {
	const index=xs=>new Map(xs.map(r=>[JSON.stringify([r.task,r.model,r.repeat,r.stage]),r]));
	const b=index(right);
	const matched=[...index(left)].filter(([id])=>b.has(id)).map(([id,row])=>[row,b.get(id)]);
	if(!matched.length)return null;
	const project=key=>contrast([...groupBy(matched,p=>p[0].task).values()].map(rows=>
		mean(rows.map(([x,y])=>Number.isFinite(x[key]) && Number.isFinite(y[key]) ? x[key]-y[key] : null))));
	return {n:matched.length,score:project("score"),tokens:project("tokens"),agentMs:project("agentMs"),cost:project("cost")};
}
export function exploratory(runs,rows) {
	const result=[];
	const valid=runs.filter(r=>r.mode==="live" && r.valid && r.audited);
	const primary=valid.filter(r=>r.suite==="P3-W1" && r.topic==="primary");
	function add(name,left,right) {
		const stats=comparePair(left,right);
		if(stats)result.push({name,...stats});
	}
	for(const items of group(valid.filter(r=>["P4","K"].includes(r.suite)),["suite","topic"])) {
		const {suite,topic}=items[0];
		const labels=[...new Set(items.map(r=>r.label))].sort();
		const name=suite+" "+topic;
		for(const [i,label] of labels.entries()) {
			const campaign=items.filter(r=>r.label===label);
			for(const other of labels.slice(i+1)) add(name+" · "+label+" − "+other,campaign,items.filter(r=>r.label===other));
			if(topic==="forced-plan") add("H111-F − H111",campaign,primary.filter(r=>r.arm==="H111" && r.repeat<=3));
		}
	}
	const stages=rows.filter(r=>r.valid && r.mode==="live" && r.audit?.ok && r.task==="C3").map(r=>({...r,score:functionalScore(r.outcome),
		agentMs:r.timing.agentMs,tokens:r.cost.tokens.total,cost:r.cost.actual}));
	for(const arm of ["N","H111"]) for(const stage of [1,2,3,4]) {
		const sample=stages.filter(r=>r.arm===arm && r.stage===stage);
		const natural=sample.filter(r=>r.suite==="P3-W1" && r.track==="natural");
		if(stage===1)add("64K − 默认 · "+arm,sample.filter(r=>r.topic==="64k"),natural);
		else add("连续 − 重置 · "+arm+" S"+stage,natural,sample.filter(r=>r.suite==="P3-R" && r.track==="reset"));
	}
	return result;
}
export function verifyPrimary(archive,frozen) {
	const m=archive.manifest;
	if(!frozen?.ok || m.freeze!==frozen.fingerprint || m.p0!==frozen.p0 || frozen.analysisImage!==m.analysisImage ||
		m.seed!==frozen.seed || !isDeepStrictEqual(m.blocks,design({suite:"P3-W1",seed:m.seed}))) throw Error("Primary data do not match the registered freeze");
	const repeats=archive.interims?.find(v=>v.stopped)?.round??3;
	const expected=size(m.blocks).runs-(3-repeats)*27*7;
	const valid=archive.runs.filter(r=>r.valid);
	if(valid.length!==expected || archive.runs.some(r=>r.status==="running")) return {reason:"P3-W1 有效运行 "+valid.length+" / "+expected};
	const local = frozen.localWave===true && m.localWave===true;
	if(!!frozen.localWave!==!!m.localWave || archive.rows.some(r=>r.valid && (!r.audit?.ok || !local && !Number.isFinite(r.cost.actual)))) {
		return {reason:"实验模式、审计或成本记录不完整"};
	}
	return {repeats};
}
export function analyzeArchives(archives,{freeze,fit=true}={}) {
	if(!archives.length) throw Error("No archives");
	const ids=archives.map(a=>a.manifest.experiment??a.manifest.runId);
	if(new Set(ids).size!==ids.length) throw Error("Duplicate experiment");
	const rows=archives.flatMap(a=>a.rows.map(r=>({...r,origin:a.dir})));
	if(new Set(rows.map(r=>r.key)).size!==rows.length) throw Error("Duplicate stage");
	const runs=archives.flatMap((a,i)=>a.runs.map(r=>({...r,experiment:ids[i],origin:a.dir})));
	const charges={};
	for(const k of ["requests","tokens","excluded","unreceipted","unmeasured",...costFields]) {
		charges[k]=completeSum(archives.map(a=>a.charges[k]??(costFields.includes(k)?null:0)));
	}
	const data=aggregateRuns(rows);
	const main=archives.filter(a=>a.manifest.suite==="P3-W1" && a.manifest.mode==="live");
	if(main.length>1) throw Error("Choose one frozen P3-W1 archive");
	let stats=null,reason="尚无完整、已冻结的 P3-W1 真实实验。";
	if(fit && main.length && freeze) {
		const status=verifyPrimary(main[0],freeze);
		if(status.reason) reason=status.reason;
		else {
			stats=confirmatory(data,{repeats:status.repeats,image:freeze.analysisImage,seed:freeze.seed});
			reason=null;
		}
	}
	return {rows,runs,charges,dir:archives[0].dir,manifest:archives[0].manifest,archives:archives.map((a,i)=>({
		experiment:ids[i],mode:a.manifest.mode,suite:a.manifest.suite,dir:a.dir,provenance:a.manifest.provenance,charges:a.charges,
		interims:a.interims,replays:a.replays,freeze:a.manifest.freeze,fingerprint:a.manifest.fingerprint,
	})),voids:archives.flatMap(a=>a.voids??[]),confirmatory:stats,reason,
		projectRuns:data,decisionTable:taskDecisions({runs:data,rows,stats,archives,freeze}),
		descriptive:describeRuns(data),byTask:describeRuns(data,["mode","suite","topic","task","model","label"]),
		spans:blockSpans(runs),process:processSummary(rows),exploratory:exploratory(data,rows)};
}
