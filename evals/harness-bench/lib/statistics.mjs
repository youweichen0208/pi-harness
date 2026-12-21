import { arms, mainTasks, random, stageCount } from "./design.mjs";
import { waveModels } from "./gateway.mjs";
import { functionalScore, qualityPass } from "./grading.mjs";

export const sum = xs => xs.reduce((a,b) => a+b,0);
export const mean = xs => xs.length && xs.every(Number.isFinite) ? sum(xs)/xs.length : null;
export function groupBy(items, key) {
	const map = new Map();
	for (const item of items) {
		const k = key(item);
		if (!map.has(k)) map.set(k,[]);
		map.get(k).push(item);
	}
	return map;
}
export function quantile(values, probability) {
	if (!values.length) return null;
	const ordered = [...values].sort((a,b)=>a-b);
	const x = (values.length-1)*Math.max(0,Math.min(1,probability));
	const i = Math.floor(x);
	return ordered[i]+(ordered[Math.ceil(x)]-ordered[i])*(x-i);
}
export const variance = xs => {
	const center = mean(xs);
	return xs.length > 1 && center !== null ? sum(xs.map(x=>(x-center)**2))/(xs.length-1) : null;
};
const add = values => values.every(Number.isFinite) ? sum(values) : null;
const runKey = r => JSON.stringify([r.experiment,r.blockId,r.label,r.attempt]);
export function aggregateRuns(rows) {
	const groups = groupBy(rows.filter(r=>r.valid && !r.legacy), runKey);
	const output = [];
	for (const [key,entries] of groups) {
		const sorted = entries.sort((a,b)=>a.stage-b.stage), first=sorted[0];
		const count = first.track==="reset" || first.topic==="64k" ? 1 : stageCount(first.task);
		if (entries.length!==count || new Set(entries.map(r=>r.stage)).size!==count ||
			count===4 && sorted.some((row,i)=>row.stage!==i+1)) throw Error("Incomplete or duplicate stage "+key);
		const fields=["experiment","suite","mode","wave","topic","task","level","model","label","arm","repeat","attempt",
			"blockId","runId","track","position","rerun","startedAt","finish","pollution"];
		const id = Object.fromEntries(fields.map(k=>[k,first[k]]));
		output.push({ key,...id,valid:true,category:first.task[0],stages:count,stage:first.stage,
			quality:mean(entries.map(r=>Number(qualityPass(r)))), qualityAll:entries.every(qualityPass),
			score:mean(entries.map(r=>functionalScore(r.outcome))),strict:entries.every(r=>r.strict),code:entries.every(r=>r.outcome.ok),
			regression:mean(entries.map(r=>r.outcome.regressionRate).filter(Number.isFinite)), audited:entries.every(r=>r.audit?.ok === true),
			cost:add(entries.map(r=>r.cost.actual)),normalized:add(entries.map(r=>r.cost.normalized)),
			tokens:add(entries.map(r=>r.cost.tokens.total)),agentMs:add(entries.map(r=>r.timing.agentMs)),
			wallMs:add(entries.map(r=>r.timing.wallMs)),requests:add(entries.map(r=>r.requests?.total)),
			failure:entries.find(r=>r.failure)?.failure ?? null });
	}
	return output;
}

const factorialArms = arms.filter(a=>a.startsWith("H"));
const id = r => JSON.stringify([r.task,r.model,r.repeat,r.arm]);
export function primaryData(runs, { repeats=3, interim=false, tasks=mainTasks, models=waveModels }={}) {
	if (![1,2,3].includes(repeats)) throw Error("Invalid balance depth");
	const source = runs.filter(r=>r.suite==="P3-W1" && r.track==="natural" && r.mode==="live" && r.valid &&
		r.topic==="primary" && tasks.includes(r.task) && models.includes(r.model));
	const cells = new Map();
	for (const run of source) {
		if (cells.has(id(run))) throw Error("Duplicate primary cell");
		if (!Number.isFinite(run.score) || run.score<0 || run.score>1 || run.audited===false) throw Error("Invalid primary cell");
		cells.set(id(run),run);
	}
	const h1=[],components=[],controls=[];
	for (const task of tasks) for (const model of models) for (let repeat=1; repeat<=(interim?repeats:5); ++repeat) {
		for (const arm of repeat<=repeats ? arms : ["N","C","H111"]) {
			const key=id({task,model,repeat,arm});
			const row=cells.get(key);
			if (!row) throw Error("Missing primary cell "+key);
			if (arm==="N" || arm==="H111") h1.push(row);
			if (repeat<=repeats && factorialArms.includes(arm)) components.push(row);
			if (arm==="C" || arm==="N" || repeat<=repeats && arm==="H000") controls.push(row);
		}
	}
	return {h1,components,controls};
}
export function projectMeans(rows) {
	return [...groupBy(rows,r=>r.task)].map(([task,runs])=>({
		task, ...Object.fromEntries([...groupBy(runs,r=>r.arm)].map(([arm,cells])=>[arm,{
			score:mean(cells.map(r=>r.score)),cost:mean(cells.map(r=>r.cost)),time:mean(cells.map(r=>r.agentMs)),
		}]))
	}));
}
export function effectPairs(rows) {
	return projectMeans(rows).map(p=>({task:p.task, N:p.N, H111:p.H111}));
}

export function holm(values) {
	const entries = Object.entries(values).sort((a,b)=>(a[1]??Infinity)-(b[1]??Infinity));
	const out={};
	let previous=0;
	for (const [i,[key,value]] of entries.entries()) {
		if (!Number.isFinite(value)) {out[key]=null; continue;}
		previous = Math.max(previous, Math.min(1,(entries.length-i)*value));
		out[key]=previous;
	}
	return out;
}
function enumerate(values,statistic,flip) {
	if (!values.length || values.length>20) throw Error("Unsupported exact permutation count");
	const observed=statistic(values);
	if (!Number.isFinite(observed)) return {n:0,p:null,undefined:0,undefinedRate:null};
	const n=2**values.length;
	let invalid=0, extreme=0;
	for (let i=0; i<n; i++) {
		const estimate=statistic(values.map((x,j)=>i & (1<<j) ? flip(x) : x));
		if (!Number.isFinite(estimate)) { invalid++; extreme++; }
		else if (Math.abs(estimate)>=Math.abs(observed)-1e-12) extreme++;
	}
	return {p:extreme/n,n,undefined:invalid,undefinedRate:invalid/n};
}
export const exact = differences => enumerate(differences,mean,x=>-x);

// Normal CDF via the Abramowitz-Stegun approximation. Bisection uses the
// same CDF for the inverse, including the bias correction near the tails.
function normal(x) {
	const t=1/(1+0.2316419*Math.abs(x));
	const p=t*(0.319381530+t*(-0.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))));
	const tail=p*Math.exp(-0.5*x*x)/Math.sqrt(2*Math.PI);
	return x>=0 ? 1-tail : tail;
}
function inverse(p) {
	let l=-9,h=9;
	for(let i=0;i<60;i++) {
		const m=(l+h)/2;
		if (normal(m)<p) l=m; else h=m;
	}
	return (l+h)/2;
}
export function bca(items,statistic,seed=20261219,samples=10000) {
	const randomDraw=random(seed), population=items.length, observed=statistic(items);
	const summary={samples,lower:null,upper:null,undefined:0,undefinedRate:null,clusters:population};
	if (population<2 || !Number.isFinite(observed)) return { ...summary,samples:0,reason:"not_estimable" };
	const estimates=[];
	let below=0,equal=0;
	for(let i=0;i<samples;i++) {
		const draws=Array.from({length:population},()=>items[Math.floor(randomDraw()*population)]);
		const estimate=statistic(draws);
		if (!Number.isFinite(estimate)) {summary.undefined++;continue;}
		estimates.push(estimate);
		if (estimate<observed-1e-12) below++;
		else if (Math.abs(estimate-observed)<1e-12) equal++;
	}
	summary.undefinedRate=summary.undefined/samples;
	const jackknife = items.map((_,i)=>statistic(items.filter((_,k)=>k!==i)));
	if (!jackknife.every(Number.isFinite) || !estimates.length) return {...summary,reason:"undefined_jackknife_or_samples"};
	const center=mean(jackknife), deviations=jackknife.map(x=>center-x);
	const denominator=6*sum(deviations.map(d=>d*d))**1.5;
	const acceleration=denominator ? sum(deviations.map(d=>d**3))/denominator : 0;
	const limit=.5/estimates.length;
	const bias=inverse(Math.max(limit, Math.min(1-limit,(below+equal/2)/estimates.length)));
	function endpoint(alpha) {
		const z=bias+inverse(alpha), adjusted=normal(bias+z/(1-acceleration*z));
		return quantile(estimates,adjusted);
	}
	return { ...summary,acceleration,bias,lower:endpoint(.025),upper:endpoint(.975) };
}
function efficiency(rows) {
	function ratio(arm) {
		const scores=add(rows.map(r=>r[arm]?.score)),costs=add(rows.map(r=>r[arm]?.cost));
		return scores>0 && costs>0 ? scores/costs : null;
	}
	const n=ratio("N"),h=ratio("H111");
	return h && n ? Math.log(h/n) : null;
}
export function h5(pairs,seed=20261219) {
	return { estimate:efficiency(pairs),test:enumerate(pairs,efficiency,row=>({N:row.H111,H111:row.N})),
		interval:bca(pairs,efficiency,seed),clusters:pairs.length };
}

const labels=["Plan","Subagent","Background"];
export function contrast(differences) {
	if (!differences.length || differences.some(x=>!Number.isFinite(x))) return {estimate:null,lower:null,upper:null};
	const estimate=mean(differences);
	const df=differences.length-1;
	// Two-sided 95% critical values for project-level exploratory contrasts.
	const critical=[null,12.706,4.303,3.182,2.776,2.571,2.447,2.365,2.306,2.262,2.228,2.201,2.179,2.160,2.145,2.131,2.120,2.110,2.101][df];
	const half=critical ? critical*Math.sqrt(variance(differences)/differences.length) : null;
	return { estimate, lower:half===null?null:estimate-half, upper:half===null?null:estimate+half,
		projects:differences.length, permutation:exact(differences) };
}
export function factorial(runs) {
	const projects=projectMeans(runs);
	const effects={};
	for (let mask=1;mask<=7;mask++) {
		const selected=labels.map((_,i)=>i).filter(i=>mask & (1<<i));
		const name=selected.map(i=>labels[i]).join(":");
		effects[name]=contrast(projects.map(p=>sum(factorialArms.map(arm=>
			selected.reduce((product,i)=>product*(arm[i+1]==="1"?1:-1),p[arm].score)))/(2**(3-selected.length))));
	}
	for (const arm of ["H011","H101","H110","H000"]) effects["H111-"+arm]=contrast(projects.map(p=>p.H111.score-p[arm].score));
	return effects;
}
