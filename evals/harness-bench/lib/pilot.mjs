import { join } from "node:path";
import { mainTasks, design, pilots, size } from "./design.mjs";
import { waveModels } from "./gateway.mjs";
import { aggregateRuns, mean, quantile, sum, groupBy } from "./statistics.mjs";
import { runR } from "./analysis.mjs";
import { loadExperiment } from "./archive.mjs";
import { imageId, seal, verifySeal } from "./provenance.mjs";
import { readJson, saveJson } from "./evidence.mjs";
import { qualify, evidencePaths } from "./qualification.mjs";
import { selectCapacity } from "./capacity.mjs";
import { readTrace } from "./trace.mjs";
import { isDeepStrictEqual } from "node:util";

export function pilotSample(rows) {
	const runs=aggregateRuns(rows.filter(r=>r.suite==="P1" && r.mode==="live" && r.topic==="pilot" && r.track==="natural"));
	if (runs.length!==108 || runs.some(r=>!r.audited || !Number.isFinite(r.score) || r.score<0 || r.score>1)) {
		throw Error("Expected 108 audited, valid live P1 runs");
	}
	const keys=new Set(runs.map(r=>JSON.stringify([r.task,r.model,r.arm,r.repeat])));
	for (const task of pilots) for(const model of waveModels) for(const arm of ["N","H111"]) for(const repeat of [1,2,3]) {
		if (!keys.has(JSON.stringify([task,model,arm,repeat]))) throw Error("Missing pilot cell");
	}
	return runs;
}
export function screenTasks(runs) {
	return [...groupBy(runs,r=>r.task)].map(([task,group])=>{
		const cells=[...groupBy(group,r=>JSON.stringify([r.model,r.arm])).values()].map(items=>({
			model:items[0].model,arm:items[0].arm,score:mean(items.map(r=>r.score)),n:items.length,
		}));
		const reason=cells.every(c=>c.score<.05)?"floor":cells.every(c=>c.score>.95)?"ceiling":null;
		return {task,cells,keep:!reason,reason};
	});
}
export function projectTimings(rows) {
	const stats={};
	for (const [level,items] of groupBy(rows,r=>r.level)) {
		const times=items.map(r=>r.timing.agentMs);
		const tokens=items.map(r=>r.cost.tokens.total);
		if (![...times,...tokens].every(n=>Number.isFinite(n)&&n>=0) || !quantile(tokens,.75)) throw Error("Missing pilot timings or token totals");
		stats[level]={n:items.length,tokenLimit:Math.ceil(quantile(tokens,.75)),medianMs:quantile(times,.5),p90Ms:quantile(times,.90),
			meanCost:mean(items.map(r=>r.cost.actual)),meanNormalized:mean(items.map(r=>r.cost.normalized)),meanTokens:mean(tokens)};
	}
	return stats;
}
const proxy = { K1:"L4",K2:"L5",K3:"L5",K4:"L5",K5:"L5",K6:"L5" };
const followUp = ["P3-W1","P3-R","K","P4"];
function forecast(blocks,timings,concurrency) {
	let median=0,p90=0,cost=0,normalized=0,tokens=0;
	for (const b of blocks) {
		const ref=timings[proxy[b.level]??b.level];
		const n=b.variants.length*b.stages.length;
		median+=Math.min(b.ms,ref.medianMs)*n;
		p90+=Math.min(b.ms,ref.p90Ms)*n;
		cost=cost===null || ref.meanCost===null?null:cost+ref.meanCost*n;
		normalized=normalized===null || ref.meanNormalized===null?null:normalized+ref.meanNormalized*n;
		tokens+=ref.meanTokens*n;
	}
	return {...size(blocks),medianHours:median/3600000/concurrency,p90Hours:p90/3600000/concurrency,
		medianAgentHours:median/3600000,p90AgentHours:p90/3600000,cost,normalized,tokens};
}
export function plannedAfterFreeze(blocks,duration) {
	return blocks.filter(b=>b.suite==="P3-W1" || b.repeat<=(duration.maxRepeat[b.suite]??Infinity));
}
export function planSize(timings,concurrency,{localWave=false}={}) {
	if (!Number.isSafeInteger(concurrency) || concurrency<2 || concurrency>(localWave?6:4)) throw Error("Invalid host concurrency");
	const blocks=followUp.flatMap(suite=>design({suite}));
	const full=forecast(blocks,timings,concurrency);
	const plan={full,proxy,concurrency,limitDays:21,reductions:[],maxRepeat:{"P3-W1":5,"P3-R":3,K:3,P4:5},selected:full};
	// Preserve complete arms, at least one repeat of each topic, and all primary cells.
	for (const suite of ["P4","K","P3-R"]) {
		while (!localWave && plan.selected.p90Hours>21*24 && plan.maxRepeat[suite]>1) {
			const before=plan.selected;
			plan.maxRepeat[suite]--;
			plan.selected=forecast(plannedAfterFreeze(blocks,plan),timings,concurrency);
			plan.reductions.push({suite,throughRepeat:plan.maxRepeat[suite],removed:before.runs-plan.selected.runs,p90Hours:plan.selected.p90Hours});
		}
	}
	plan.exceeds=plan.selected.p90Hours>21*24;
	plan.phases=followUp.map(suite=>({suite,...forecast(plannedAfterFreeze(blocks.filter(b=>b.suite===suite),plan),timings,concurrency)}));
	return plan;
}
export function planAfterPilot(rows,concurrency,options) {
	const runs=pilotSample(rows);
	const stages=rows.filter(r=>r.valid && r.suite==="P1" && r.mode==="live" && r.track==="natural" && r.topic==="pilot");
	if (stages.length!==162) throw Error("Incomplete pilot stages");
	const timings=projectTimings(stages);
	const limits=Object.fromEntries(Object.entries(timings).map(([k,v])=>[k,v.tokenLimit]));
	for (const [k,level] of Object.entries(proxy)) limits[k]=limits[level];
	return {screening:screenTasks(runs),unscreened:mainTasks.filter(t=>!pilots.includes(t)),timings,tokenLimits:limits,
		duration:planSize(timings,concurrency,options),cost:runs.every(r=>Number.isFinite(r.cost))?sum(runs.map(r=>r.cost)):null};
}
export function estimatePower(runs,{seed=20261219,iterations=1000,image}={}) {
	if (!Number.isInteger(iterations) || iterations<1 || iterations>10000) throw Error("Invalid simulation count");
	const pilot=runs.map(({task,model,arm,score,position,rerun})=>({task,model,arm,score,position,rerun:!!rerun}));
	return runR("power.R",{pilot,iterations,seed:seed%2147483647},image);
}
export function freezePilot(options,out) {
	const q=qualify(options);
	if (!q.formal || !options.pilot) throw Error("P0 and a complete --pilot DIR are required");
	const paths=evidencePaths(options.evidence);
	const archive=loadExperiment(options.pilot,{refresh:true});
	const m=verifySeal(archive.manifest);
	const image=imageId("pi-bench:analysis");
	if (m.p0!==q.fingerprint || m.suite!=="P1" || m.mode!=="live" || m.seed!==options.seed) throw Error("Pilot provenance changed");
	const capacity=verifySeal(readJson(join(paths.capacity,"capacity.json")));
	const records=readTrace(join(paths.capacity,"traffic.jsonl")).filter(r=>r.type!=="dispatch");
	const proof=selectCapacity(records,capacity.load.slots);
	if (capacity.p0!==q.fingerprint || capacity.gatewayId!==m.gatewayId || !proof.ok ||
		capacity.concurrency!==proof.concurrency || capacity.upstreamConcurrency!==proof.upstreamConcurrency ||
		!isDeepStrictEqual(capacity.p95,proof.p95)) throw Error("Unqualified relay or host capacity");
	const plan=planAfterPilot(archive.rows,capacity.concurrency);
	const power=estimatePower(pilotSample(archive.rows),{seed:options.seed,image});
	const ok=plan.screening.every(row=>row.keep) && power.designs.every(d=>d.completed>0);
	const frozen=seal({...plan,ok,seed:options.seed,p0:q.fingerprint,analysisImage:image,pilot:m.fingerprint,
		charges:archive.charges,capacity:capacity.fingerprint,power,concurrency:capacity.concurrency,upstreamConcurrency:capacity.upstreamConcurrency});
	saveJson(join(out,"freeze.json"),frozen);
	return frozen;
}
