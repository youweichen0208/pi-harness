import { isDeepStrictEqual } from "node:util";
import { design, random, releaseSuites, stageCount } from "./design.mjs";
import { qualityPass, functionalScore } from "./grading.mjs";
import { exact, groupBy, mean, quantile, sum } from "./statistics.mjs";
import { waveModels } from "./gateway.mjs";

const byRun = row => JSON.stringify([row.experiment,row.blockId,row.label,row.attempt]);
const keyed = (rows,get,compute) => Object.fromEntries([...groupBy(rows,get)].map(([key,part])=>[key,compute(part)]));
const pass = row => Number(qualityPass(row));

// Defect candidates are continuous episodes of the same failed contract.
// Timing and infrastructure are excluded. Unknown causes require case review.
export function defectEpisodes(rows) {
	const episodes=[];
	for (const run of groupBy(rows.filter(r=>r.valid),byRun).values()) {
		const ongoing=new Map();
		for (const row of run.toSorted((a,b)=>a.stage-b.stage)) {
			const failures=row.outcome.checks.filter(c=>c.name!=="performance" && !c.ok);
			for (const check of row.outcome.checks.filter(c=>c.ok)) ongoing.delete(check.name);
			for (const {name,group,detail,diagnostics} of failures) {
				let issue=ongoing.get(name);
				if (!issue) {
					const {task,model,label,repeat,attempt,stage}=row;
					issue={task,model,label,repeat,attempt,first:stage,name,group,affected:[]};
					ongoing.set(name,issue);
					episodes.push(issue);
				}
				issue.affected.push({stage:row.stage,detail,diagnostics,artifact:row.artifact});
			}
		}
	}
	return episodes;
}

function rates(rows) {
	const runs=[...groupBy(rows,byRun).values()];
	const avg=metric=>mean([...groupBy(runs,run=>run[0].task).values()].map(group=>mean(group.map(run=>mean(run.map(metric))))));
	return { runs:runs.length, stages:rows.length, quality:avg(pass), functional:avg(r=>functionalScore(r.outcome)),
		strict:avg(r=>Number(r.strict)), passed:sum(rows.map(pass)), failedStages:sum(rows.map(r=>1-pass(r))),
		allPassed:mean(runs.map(run=>Number(run.every(qualityPass)))),
		strictPassed:rows.filter(r=>r.strict).length, timingOnly:rows.filter(r=>qualityPass(r) && !r.strict &&
			r.outcome.checks.some(c=>c.name==="performance" && !c.ok)).length,
		selfTests:sum(rows.map(r=>r.activity?.process?.selfTests??0)),
		afterEdit:rows.filter(r=>r.activity?.process?.testsAfterEdit).length,
		afterEditKnown:rows.filter(r=>r.activity?.process?.testsAfterEdit!=null).length,
		agentMedianMs:quantile(runs.map(run=>sum(run.map(r=>r.timing?.agentMs))).filter(Number.isFinite),.5) };
}
export function describeQuality(rows) {
	return keyed(rows.filter(r=>r.valid),r=>r.label,part=>({
		...rates(part),episodes:defectEpisodes(part),models:keyed(part,r=>r.model,rates),projects:keyed(part,r=>r.task,rates)
	}));
}

// Descriptive only. Resample complete, paired trajectories within each
// fixed model. The decision in releaseStudy never consults these results.
export function diagnosticPairs(cases) {
	const seed=20261219, draws=10000;
	const cell=({model,repeat,label})=>JSON.stringify([model,repeat,label]);
	const cells=groupBy(cases,cell);
	const run=(model,repeat,label)=>{
		const stages=cells.get(cell({model,repeat,label}))?.toSorted((a,b)=>a.stage-b.stage);
		if (stages?.length!==4 || stages.some((r,i)=>r.stage!==i+1 || typeof r.quality!=="boolean")) {
			throw Error("Incomplete diagnostic pair");
		}
		const rate=k=>mean(stages.map(r=>Number(r[k])));
		return {quality:rate("quality"),feature:rate("feature"),strict:rate("strict"),checksOnly:rate("checksOnly"),
			agentMinutes:sum(stages.map(r=>r.agentMs))/60000,selfTests:sum(stages.map(r=>r.process.selfTests))};
	};
	if (cells.size!==60) throw Error("Unexpected diagnostic pairs");
	return [["C","N"],["H000","C"],["H111","H000"],["H111","N"]].map(([left,right])=>{
		const rng=random(seed);
		const strata=waveModels.map(model=>Array.from({length:5},(_,i)=>{
			const l=run(model,i+1,left), r=run(model,i+1,right);
			return Object.fromEntries(Object.keys(l).map(k=>[k,l[k]-r[k]]));
		}));
		const pairs=strata.flat(), values=pairs.map(r=>r.quality);
		const estimates=Array.from({length:draws},()=>{
			let total=0;
			for (const stratum of strata) for(let i=0;i<stratum.length;i++) total+=stratum[Math.floor(rng()*stratum.length)].quality;
			return total/pairs.length;
		});
		const jack=pairs.map(item=>mean(strata.map(s=>mean(s.filter(r=>r!==item).map(r=>r.quality)))));
		const deltas=Object.fromEntries(Object.keys(pairs[0]).map(k=>[k,mean(pairs.map(r=>r[k]))]));
		return {left,right,seed,draws,...deltas,permutation:exact(values),leaveOne:[Math.min(...jack),Math.max(...jack)],
			lower:quantile(estimates,.025),upper:quantile(estimates,.975),wins:values.filter(v=>v>0).length,
			ties:values.filter(v=>v===0).length,losses:values.filter(v=>v<0).length};
	});
}
function validateAttempts(blocks,rows,runs) {
	const key=r=>JSON.stringify([r.blockId,r.label]);
	const attempts=groupBy(runs,key), stages=groupBy(rows.filter(r=>r.valid),key);
	for(const b of blocks) for(const {label} of b.variants) {
		const id=key({blockId:b.id,label}), entries=attempts.get(id);
		if(!entries?.length || entries.length>3 || entries.some((r,i)=>r.attempt!==i+1 || r.generation!==0 || r.reason ||
			r.status==="running" || (i===entries.length-1 ? !r.valid || !["completed","failed"].includes(r.status) :
				r.valid || !["environment","gateway","drift"].includes(r.failure)))) throw Error("Invalid attempt history "+id);
		if(stages.get(id)?.some(r=>r.attempt!==entries.length)) throw Error("Mixed attempt evidence "+id);
		attempts.delete(id);
	}
	if(attempts.size) throw Error("Unexpected attempts outside the release design");
}
function validateStudy({manifest,rows,runs}) {
	const {suite,mode,seed,blocks}=manifest;
	if (!releaseSuites.includes(suite) || seed!==(suite==="VERIFY"?20261220:20261219) ||
		!isDeepStrictEqual(blocks,JSON.parse(JSON.stringify(design({suite,seed}))))) throw Error("Release design mismatch");
	validateCells(blocks,rows,runs,suite,mode);
}
function validateCells(blocks,rows,runs,suite,mode) {
	if(runs) validateAttempts(blocks,rows,runs);
	const keys=new Map();
	for (const b of blocks) for (const v of b.variants) for (const stage of b.stages) {
		keys.set(JSON.stringify([b.id,v.label,stage]),{b,v});
	}
	for (const r of rows.filter(r=>r.valid)) {
		const id=JSON.stringify([r.blockId,r.label,r.stage]);
		const match=keys.get(id);
		if (!match || r.mode!==mode || r.suite!==suite || r.seed!==match.b.seed || r.model!==match.b.model ||
			r.task!==match.b.task || r.repeat!==match.b.repeat || r.arm!==match.v.arm || ![1,2,3].includes(r.attempt) ||
			!r.audit?.ok || !r.outcome?.checks || r.activity?.process===undefined) throw Error("Paired stage mismatch "+id);
		keys.delete(id);
	}
	if (keys.size) throw Error("Missing "+keys.size+" paired stages");
}

// Offline incident review only. This is separate from the complete-design
// gate and never authorizes a candidate or emits a pass/fail decision.
export function pausedDiagnostic({manifest,rows,runs}) {
	const {suite,mode,seed,blocks}=manifest;
	if (mode!=="live" || suite!=="C3-D" || seed!==20261219 || !runs?.length ||
		!isDeepStrictEqual(blocks,design({suite,seed}))) throw Error("Expected the frozen live C3-D diagnostic");
	const id=r=>JSON.stringify([r.blockId,r.label]);
	const prior=groupBy(runs,id), absent=[], excluded=new Set();
	const available=blocks.map(b=>({...b,variants:b.variants.filter(v=>{
		const key=id({blockId:b.id,label:v.label});
		const attempts=prior.get(key);
		if (attempts?.some(r=>r.valid)) return true;
		if (!attempts?.length || attempts.length>3 || attempts.some((r,i)=>r.status!=="failed" ||
			r.attempt!==i+1 || r.generation!==0 || r.reason || !["gateway","environment","drift"].includes(r.failure))) {
			throw Error("Unverified missing diagnostic run "+key);
		}
		excluded.add(key);
		absent.push({blockId:b.id,model:b.model,repeat:b.repeat,label:v.label,attempts:attempts.map(r=>r.failure)});
		return false;
	})}));
	if (!absent.length) throw Error("Use a complete diagnostic report");
	validateCells(available,rows,runs.filter(r=>!excluded.has(id(r))),suite,mode);
	const complete=new Set(available.filter(b=>b.variants.length===4).map(b=>b.id));
	if (waveModels.some(m=>!blocks.some(b=>b.model===m && complete.has(b.id)))) throw Error("Need a complete block for each model");
	const paired=describeQuality(rows.filter(r=>complete.has(r.blockId)));
	const arms=describeQuality(rows);
	const n=arms.N,h=arms.H111;
	const bounds=[(h.passed-n.passed-(60-n.stages))/60,(h.passed-n.passed+(60-h.stages))/60];
	return {suite,mode,arms,paused:{absent,pairedBlocks:complete.size,paired,bounds}};
}

export function releaseStudy(archive) {
	validateStudy(archive);
	const {suite,mode}=archive.manifest;
	const rows=archive.rows.filter(r=>r.valid);
	const arms=describeQuality(rows);
	if(suite==="C3-D") {
		const difference=arms.N.passed-arms.H111.passed;
		return {suite,mode,arms,gap:difference/60,startCandidate:mode==="live" && difference>3};
	}
	const current="H111-current", next="H111-next";
	const guards={};
	for(const [component,tasks,metric] of [["Plan",["K3","K6"],"planEntered"],
		["Subagent",["K2","K4"],"childrenStarted"],["Background",["K2","K5"],"jobStarts"]]) {
		const probe=label=>{
			const sample=rows.filter(r=>r.label===label && tasks.includes(r.task));
			if(sample.some(r=>r.activity.process[metric]==null)) throw Error("Missing "+component+" evidence");
			const hits=sample.filter(r=>r.activity.process[metric]>0).length;
			return {n:sample.length,hits,rate:hits/sample.length};
		};
		const baseline=probe(current), candidate=probe(next);
		guards[component]={tasks,current:baseline,next:candidate,assessable:!!(baseline.hits||candidate.hits),
			collapsed:baseline.hits>0 && !candidate.hits};
	}
	// Integer quarter-project units avoid a floating-point tie changing the decision.
	const units=label=>sum(rows.filter(r=>r.label===label).map(r=>pass(r)*4/stageCount(r.task)));
	const delta=units(next)-units(current), gap=units("N")-units(next);
	const safe=Object.values(guards).every(g=>!g.collapsed);
	return {suite,mode,arms,guards,gap:gap/420,delta:delta/420,meetsTarget:gap<=21,
		holdoutWarning:arms[next].projects.V1.passed<arms[current].projects.V1.passed,
		canSwitch:mode==="live" && delta>=0 && safe};
}
