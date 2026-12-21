import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { taskSpec, readPrompt } from "./catalog.mjs";
import { scoreChecks, workloadHash } from "./grading.mjs";
import { targetedMutation, variantsFor } from "./calibrate.mjs";
import { plainModelNames, waveModels } from "./gateway.mjs";
import { design, arms, mainTasks, probes } from "./design.mjs";
import { digest } from "./relay.mjs";
import { collectRecall } from "./pollution.mjs";
import { compareProfiles } from "./parity.mjs";
import { loadExperiment, replacementImage, safeArtifact } from "./archive.mjs";
import { costOf } from "./audit.mjs";
import { fingerprint, readJson } from "./evidence.mjs";
import { builtFile, localInputs, verifySeal, seal, checkBuild } from "./provenance.mjs";
import { verifyGates } from "./gates.mjs";
import { sum } from "./statistics.mjs";

const allTasks = [...mainTasks,...probes];
const exactly = (condition,message) => { if (!condition) throw Error(message); };
const single = (items,filter) => {
	const set=items.filter(filter);
	exactly(set.length===1,"Missing or duplicated evidence");
	return set[0];
};
export function evidencePaths(root) {
	if (!root) throw Error("Supply --evidence DIR");
	const index=join(root,"evidence.json");
	const names=existsSync(index)?readJson(index):{};
	const path=key=>resolve(root,names[key]??key);
	const recall=names.recall??["recall"];
	const experiments=names.experiments??[];
	return { mapping:path("mapping"),soak:path("soak"),calibrated:path("calibrated"),parity:path("parity"),gates:path("gates"),
		recall:[recall].flat().map(dir=>resolve(root,dir)),approval:resolve(root,names.approval??"approval.json"),
		capacity:path("capacity"),freeze:path("freeze"),experiments:experiments.map(dir=>resolve(root,dir)),
		rescores:(names.rescores??[]).map(dir=>resolve(root,dir)) };
}
export function verifyMapping(observed,receipts) {
	exactly(/^[a-f0-9]{64}$/.test(observed.gatewayId) && observed.requests===60 && observed.repeats===20 &&
		equal(observed.models,waveModels) && receipts.length===60 && new Set(receipts.map(r=>r.requestId)).size===60,
		"Expected 60 distinct gateway probes");
	if (observed.upstreamModels !== undefined || receipts.some(row=>row.upstreamModel !== undefined)) {
		exactly(equal(observed.upstreamModels,plainModelNames) &&
			receipts.every(row=>row.upstreamModel===plainModelNames[row.model]),"Unverified upstream model names");
	}
	for (const m of waveModels) {
		const rows=receipts.filter(r=>r.model===m);
		exactly(rows.length===20 && rows.every(r=>r.requestId && r.status===200 && r.responseModel && r.usage && r.usageSource==="anthropic") &&
			equal([...new Set(rows.map(r=>r.responseModel))].sort(),[...observed.mapping[m]].sort()),"Probe mismatch "+m);
	}
	return { gatewayId:observed.gatewayId,mapping:observed.mapping,requests:receipts.length,
		tokens:costOf(receipts).tokens.total,fingerprint:digest(receipts) };
}
export function readMapping(dir) {
	const records=readFileSync(join(dir,"probes.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line));
	return verifyMapping(readJson(join(dir,"mapping.json")),records);
}
export function approvalTemplate(observed,taskHash) {
	return {
		gatewayId:observed.gatewayId,mapping:structuredClone(observed.mapping),mappingConfirmed:false,credentialRotated:false,
		taskHash,reviewed:{B1:false,B3:false,B4:false},
		units:"USD per million tokens",
		prices:Object.fromEntries(waveModels.map(m=>[m,{semantics:"standard",input:null,output:null,cacheRead:null,cacheWrite:null}])),
	};
}
export function verifyApproval(review,observed,taskHash) {
	const tasks=!!taskHash && taskHash===review?.taskHash && ["B1","B3","B4"].every(k=>review.reviewed?.[k]===true);
	const same=!!observed && observed.gatewayId===review?.gatewayId;
	const mapping=same && review.mappingConfirmed===true && equal(review.mapping,observed.mapping);
	const prices=same && review.units==="USD per million tokens" && waveModels.every(m=>{
		try { return !!review.prices?.[m] && !costOf([],review.prices[m]).inferred; } catch { return false; }
	});
	return { mapping,prices,tasks,rotation:same && review.credentialRotated===true };
}
export function pricesFor(review) {
	return Object.fromEntries(waveModels.map(m=>{
		const {input,output,cacheRead,cacheWrite,semantics}=review.prices[m];
		costOf([],{input,output,cacheRead,cacheWrite,semantics});
		return [m,{input,output,cacheRead,cacheWrite,semantics}];
	}));
}
export function verifyCalibration(row,task,stage,promptHash) {
	const id=task+"-"+stage;
	exactly(row.ok && row.task===task && row.stage===stage && row.promptHash===promptHash,"Stale calibration "+id);
	if (task.startsWith("C")) {
		exactly(row.workloadHash===workloadHash,"Stale workload "+id);
		const times=[...row.performanceSamples].sort((a,b)=>a-b);
		exactly(times.length===3 && times.every(v=>Number.isFinite(v) && v>0) && row.thresholdMs===times[1]*3,"Invalid performance "+id);
	}
	for (const v of variantsFor(task,stage)) {
		const r=row.checks[v], expected=["reference","alternate"].includes(v);
		exactly(r?.valid && r.expected===expected && r.ok===expected && r.checks.length &&
			targetedMutation(task,stage,v,r.checks) && scoreChecks(r.checks).ok===expected && !r.checks.some(c=>["verifier_exit","missing_result"].includes(c.name) ||
			v.startsWith("mutant") && c.name==="unloadable") && !(expected && row.thresholdMs && (!(r.elapsed>0) || r.elapsed>row.thresholdMs)),
			"Invalid calibration "+id+"/"+v);
	}
}
function calibration(dir,inputs,entries) {
	const frozen=verifySeal(readJson(join(dir,"inputs.json")));
	const { provenance }=inputs;
	for (const k of ["productHash","sourceHash","adapterHash","taskHash","sdk","protocol","buildId","holdoutHash"]) {
		exactly(frozen.provenance[k]===provenance[k],"Calibration has different "+k);
	}
	checkBuild(frozen.images,inputs.images);
	exactly(equal(inputs.quota,frozen.quota),"Changed resource quota");
	const thresholds={},records=[];
	let cases=0;
	for (const {task,stages} of entries) for(const stage of stages) {
		const id=task+"-"+stage;
		const row=readJson(join(dir,id+".json"));
		verifyCalibration(row,task,stage,digest(readFileSync(taskSpec(task,stage).promptFile)));
		if (row.thresholdMs) thresholds[id]=row.thresholdMs;
		records.push(digest(row));
		cases+=variantsFor(task,stage).length;
	}
	return { specs:records.length,cases,thresholds,fingerprint:digest(records) };
}
export function thresholdsFor(root,blocks,inputs) {
	const groups = new Map();
	for (const {task,stages} of blocks) groups.set(task,new Set([...(groups.get(task)??[]),...stages]));
	return calibration(evidencePaths(root).calibrated,inputs ?? localInputs([...groups.keys()]),
		[...groups].map(([task,stages])=>({task,stages}))).thresholds;
}
export function recallFor(dirs,observed) {
	const items=dirs.flatMap(dir=>readdirSync(dir).sort().filter(f=>/^A[145]-.+\.json$/.test(f)).map(f=>readJson(join(dir,f))));
	const result=collectRecall(items,observed.mapping);
	exactly(result.ok,"Missing complete, current no-tool recall probes");
	return result;
}
function profiles(dir,inputs) {
	const platforms=readJson(join(dir,"platforms.json"));
	const product=verifySeal(readJson(builtFile)).images["pi-bench:product"];
	const checks=["https","git","npm","pip","credentials","mounts","loopbackOnly","noRemotes","flatHistory"];
	const summary=[];
	for (const task of ["C3","A1","B3","B4"]) {
		const platform=single(platforms,row=>row.task===task);
		exactly(platform.image===inputs.images[task] && platform.productImage===product,"Changed isolation image "+task);
		for (const model of waveModels) {
			const info=single(platform.rows,row=>row.model===model);
			exactly(info.ok && !info.errors.length && checks.every(k=>info.checks[k]===true),"Isolation failure "+task+"/"+model);
			const path=join(dir,task,model.replaceAll("/","-"));
			const rows={};
			for (const arm of [...arms,"product"]) {
				const row=rows[arm]=readJson(join(path,arm,"first-request.json"));
				const proof=info.hashes[arm];
				exactly(row.model===model && row.toolsHash===digest(row.tools) && row.systemHash===digest(row.system) &&
					row.toolsHash===proof.toolsHash && row.systemHash===proof.systemHash &&
					(["H111","product"].includes(arm) || row.disabledToolSucceeded===false),"Invalid profile "+arm+" "+task);
			}
			const result=compareProfiles(rows);
			exactly(result.ok && rows.N.systemHash===rows.C.systemHash && !readFileSync(join(path,"system.diff"),"utf8"),
				"Parity mismatch "+task+" "+result.errors.join(", "));
			summary.push({task,model,tools:rows.H111.toolsHash,system:rows.H111.systemHash});
		}
	}
	return { platforms:4,models:waveModels.length,arms:arms.length,comparisons:summary.length*11,checks,fingerprint:digest(platforms),summary };
}

export function validateSoak(dir,observed,inputs) {
	const {rows,runs,charges,manifest}=loadExperiment(dir,{refresh:true});
	const active=runs.filter(r=>r.valid),stages=rows.filter(r=>r.valid);
	const build=manifest.provenance;
	exactly(manifest.mode==="live" && manifest.suite==="P0" && build.sdk==="1.10.0" && build.protocol===94 &&
		build.productHash===inputs.provenance.productHash && equal(manifest.quota,inputs.quota) &&
		(manifest.gatewayId??manifest.observed?.gatewayId)===observed.gatewayId,"Wrong P0 gateway or product");
	exactly(active.length===6 && stages.length===24 && !runs.some(r=>r.status==="running"),"C3 soak incomplete "+active.length+"/6");
	const approved=new Set([inputs.images.C3]);
	const summary=[];
	for(const model of waveModels) for (const arm of ["N","H111"]) {
		const run=single(active,r=>r.model===model && r.task==="C3" && r.label===arm && r.repeat===1);
		const items=stages.filter(r=>r.runId===run.id);
		const baseHeads=new Set();
		for (const index of [1,2,3,4]) {
			const r=single(items,x=>x.stage===index);
			const path=safeArtifact(dir,r.artifact);
			const meta=readJson(join(path,"manifest.json"));
			const spec=taskSpec("C3",index);
			if (!approved.has(meta.image)) {
				exactly(replacementImage(dir,meta.image)===inputs.images.C3,"Unverified platform change");
				approved.add(meta.image);
			}
			baseHeads.add(meta.baseHead);
			exactly(meta.track==="natural" && meta.mode==="live" && meta.arm===arm && meta.productHash===build.productHash &&
				meta.verifierHash===fingerprint(spec.verifier) && meta.promptHash===digest(readPrompt(spec)) &&
				meta.settings.thinkingLevel==="high" && equal(meta.mapping,observed.mapping[model]),"Changed soak inputs "+r.artifact);
			const a=r.audit;
			exactly(a.ok && a.matched===a.total && a.total>0 && a.droppedCount===0 && a.mainCoverage===1 && !a.mismatches.length &&
				!a.drift && !a.issues.length && r.hygiene.clean && !r.hygiene.oom && Number.isFinite(r.rss),
				"Unresolved audit, OOM or residue "+r.artifact);
		}
		exactly(baseHeads.size===1 && sum(items.map(r=>r.audit.total))===run.requests,"C3 sessions or requests missing");
		summary.push({model,arm,requests:run.requests,strictStages:items.filter(r=>r.strict).length,
			rss:items.map(r=>r.rss),peakBytes:Math.max(...items.map(r=>r.hygiene.peakBytes)),tokens:run.cost.tokens.total,
			summaries:items.flatMap(r=>r.summaries??[]).length});
	}
	return {valid:active.length,stages:stages.length,requests:charges.requests,excluded:charges.excluded,attempts:runs.length,
		matched:sum(summary.map(r=>r.requests)),droppedCount:0,summary,images:[...approved],fingerprint:digest(stages.map(r=>[r.key,r.audit,r.cost]))};
}

export function qualify(options,inputs=localInputs(allTasks)) {
	const paths=evidencePaths(options.evidence);
	const file=options.approval??paths.approval;
	const review=existsSync(file)?readJson(file):null;
	const findings={};
	function check(key,fn) {
		try { const value=fn(); findings[key]={ok:true,value};return value; }
		catch(e) { findings[key]={ok:false,error:e.message}; }
	}
	const mapping=check("probes",()=>readMapping(paths.mapping));
	const {taskHash}=inputs.provenance;
	const approval=verifyApproval(review,mapping,taskHash);
	check("mapping",()=>{
		exactly(approval.mapping,"Awaiting human review of observed response names");
		return mapping.mapping;
	});
	check("parity",()=>profiles(paths.parity,inputs));
	check("calibration",()=>calibration(paths.calibrated,inputs,allTasks.map(task=>({task,stages:task==="C3"?[1,2,3,4]:[1]}))));
	check("recall",()=>recallFor(paths.recall,mapping));
	check("soak",()=>validateSoak(paths.soak,mapping,inputs));
	check("gates",()=>verifyGates(paths.gates));
	const ok=Object.values(findings).every(r=>r.ok);
	const formal=ok && Object.values(approval).every(Boolean);
	return seal({ ok,formal,findings,approval,provenance:inputs.provenance,
		template:mapping && approvalTemplate(mapping,taskHash),prices:approval.prices?pricesFor(review):undefined });
}
export function formalInputs(options,inputs,gatewayId) {
	const q=qualify(options);
	exactly(q.ok,"P0 incomplete. Run --p0 and review "+Object.keys(q.findings).filter(k=>!q.findings[k].ok).join(", "));
	exactly(q.formal,"Formal prerequisites outstanding "+Object.keys(q.approval).filter(k=>!q.approval[k]).join(", "));
	const {probes,calibration,recall}=q.findings;
	exactly(probes.value.gatewayId===gatewayId,"Unexpected gateway");
	checkBuild(q.provenance,inputs.provenance);
	const result={p0:q.fingerprint,mapping:probes.value.mapping,prices:q.prices,thresholds:calibration.value.thresholds,pollution:recall.value.rows};
	if (options.suite==="P1") return result;
	const f=verifySeal(readJson(join(evidencePaths(options.evidence).freeze,"freeze.json")));
	exactly(!f.localWave && f.ok && f.p0===q.fingerprint && f.seed===options.seed && f.concurrency===options.concurrency &&
		f.upstreamConcurrency===options.upstreamConcurrency,"P1 freeze missing, changed or incompatible");
	return {...result,freeze:f.fingerprint,tokenLimits:f.tokenLimits,analysisImage:f.analysisImage,duration:f.duration};
}
