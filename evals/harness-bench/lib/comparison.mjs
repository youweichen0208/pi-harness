import { existsSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { loadExperiment } from "./archive.mjs";
import { phases } from "./design.mjs";
import { qualityPass, functionalScore } from "./grading.mjs";
import { readJson, saveJson } from "./evidence.mjs";
import { seal, verifySeal } from "./provenance.mjs";
import { evidencePaths } from "./qualification.mjs";
import { groupBy, mean, quantile, sum } from "./statistics.mjs";

const allowed=[...phases,"C3-D"];
const stageKey=r=>JSON.stringify([r.topic,r.task,r.track,r.model,r.label,r.repeat,r.stage]);
const keyCells=blocks=>new Set(blocks.flatMap(b=>b.variants.flatMap(v=>b.stages.map(stage=>stageKey({...b,...v,stage})))));
const signature=({manifest:m,charges})=>({
	experiment:m.experiment,commit:m.provenance.gitHead,source:m.provenance.sourceHash,product:m.provenance.productHash,
	requests:charges.requests,excluded:charges.excluded,fingerprint:m.fingerprint,
});

function cells(archive,reasons) {
	const {manifest:m,runs}=archive;
	if(m.fingerprint) verifySeal(m);
	else reasons.add("历史档案未封存完整构建与执行清单");
	if(m.mode!=="live" || !allowed.includes(m.suite)) reasons.add("只接受真实的同套件归档");
	if(runs.some(r=>r.status==="running")) reasons.add("运行尚未结束");
	const expected=keyCells(m.blocks);
	const selected=new Map();
	for(const row of archive.rows.filter(r=>r.valid)){
		const key=stageKey(row);
		if(selected.has(key)) reasons.add("存在重复有效阶段");
		if(!expected.delete(key)) reasons.add("有效阶段超出设计");
		if(!row.audit?.ok) reasons.add("请求核对未通过");
		const c=row.comparison;
		if(!c?.verifierHash || !c.promptHash || !c.settings || !c.baseHead || !c.responseModels?.length) reasons.add("缺少题面、模型或评分器证据");
		selected.set(key,row);
	}
	if(expected.size) reasons.add("缺少设计内的有效阶段");
	return selected;
}
function describe(rows,options) {
	const totals=metric=>rows.every(r=>Number.isFinite(metric(r)))?sum(rows.map(metric)):null;
	const runs=[...groupBy(rows,r=>JSON.stringify([r.blockId,r.label])).values()];
	const projectMean=metric=>mean([...groupBy(runs,run=>run[0].task).values()].map(group=>mean(group.map(run=>mean(run.map(metric))))));
	const durations=runs.map(run=>sum(run.map(r=>r.timing.agentMs))/60000);
	const actual=options.prices?totals(r=>r.cost.actual):null;
	const token=kind=>totals(r=>r.cost.tokens[kind]);
	return {quality:projectMean(r=>Number(qualityPass(r))),feature:projectMean(r=>functionalScore(r.outcome)),
		regression:projectMean(r=>Number(r.outcome.checks.some(c=>(c.regression || c.name==="repo_tests_pass") && !c.ok))),
		strict:options.timing?projectMean(r=>Number(r.strict)):null,
		minutes:sum(durations),median:quantile(durations,.5),p90:quantile(durations,.9),requests:totals(r=>r.requests?.total),
		tokens:token("total"),input:token("input"),output:token("output"),cacheRead:token("cacheRead"),cacheWrite:token("cacheWrite"),
		cost:actual,featurePerDollar:actual>0?sum(runs.map(run=>mean(run.map(r=>functionalScore(r.outcome)))))/actual:null};
}
function contrast(pairs,options) {
	const a=describe(pairs.map(p=>p.a),options), b=describe(pairs.map(p=>p.b),options);
	const diff=Object.fromEntries(Object.keys(a).map(k=>[k,Number.isFinite(a[k]) && Number.isFinite(b[k]) ?
		{before:a[k],after:b[k],delta:b[k]-a[k]}:null]));
	return {stages:pairs.length,fixed:pairs.filter(p=>p.quality===1).length,lost:pairs.filter(p=>p.quality===-1).length,...diff};
}

// Keep comparisons within the same phase. A removed failure or a new prompt
// cannot silently become a version improvement by shrinking the denominator.
export function comparePhase(before,after) {
	const reasons=new Set(), left=cells(before,reasons),right=cells(after,reasons);
	const a=before.manifest,b=after.manifest;
	for(const k of ["suite","seed","blocks","localWave","contextWindow","keepRecentTokens","reserveTokens","concurrency","upstreamConcurrency",
		"minIntervalMs","gatewayId","mapping","quota","authStyle"]) if(!equal(a[k],b[k])) reasons.add("实验设置不一致 "+k);
	for(const k of ["taskHash","runnerHash","sdk","protocol","adapterHash","arch","host","node","docker"]) {
		if(!a.provenance[k] || a.provenance[k]!==b.provenance[k]) reasons.add("构建环境或评测定义不一致 "+k);
	}
	const pairs=[];
	for(const [key,r] of left) {
		const s=right.get(key);
		if(!s) continue;
		if(r.seed!==s.seed || !equal(r.comparison,s.comparison)) {
			reasons.add("配对种子、运行设置、模型返回名、题面或评分器不一致");
			continue;
		}
		pairs.push({a:r,b:s,quality:Number(qualityPass(s))-Number(qualityPass(r))});
	}
	if(!pairs.length || pairs.length!==left.size || pairs.length!==right.size) reasons.add("配对不完整");
	const timing=equal(a.thresholds,b.thresholds);
	const prices=!!a.prices && equal(a.prices,b.prices) && !before.charges.unmeasured && !after.charges.unmeasured;
	const report={suite:a.suite,before:signature(before),after:signature(after),comparable:!reasons.size,reasons:[...reasons],
		matched:pairs.length,timing,prices,labels:{},changes:[],adjustedQuality:null};
	if(reasons.size) return report;
	const summary=p=>contrast(p,{timing,prices});
	const by=(p,key)=>Object.fromEntries([...groupBy(p,r=>r.a[key])].map(([label,items])=>[label,summary(items)]));
	for(const [label,part] of groupBy(pairs,p=>p.a.label)){
		report.labels[label]={...summary(part),projects:by(part,"task"),models:by(part,"model")};
	}
	if(report.labels.H111 && report.labels.N) report.adjustedQuality=report.labels.H111.quality.delta-report.labels.N.quality.delta;
	report.changes=pairs.filter(p=>p.quality).map(({a,b,quality})=>({
		task:a.task,topic:a.topic,model:a.model,label:a.label,repeat:a.repeat,stage:a.stage,quality,before:a.artifact,after:b.artifact,
		failed:(quality>0?a:b).outcome.checks.filter(c=>!c.ok && c.name!=="performance").map(c=>c.name),
	}));
	return report;
}

export function comparisonSources(root) {
	const file=join(root,"manifest.json");
	const manifest=existsSync(file)?readJson(file):null;
	const local=manifest?.kind==="local-wave";
	if (local) {
		verifySeal(manifest);
		const state=verifySeal(readJson(join(root,"state.json")));
		if (state.step!=="complete" || state.localStudy!==manifest.fingerprint) throw Error("Incomplete local release");
	}
	const single=!!manifest && !local;
	const dirs=local?phases.map(suite=>join(root,suite)):single?[root]:evidencePaths(root).experiments;
	if(!dirs.length) throw Error("Expected a sealed archive or evidence.json with experiments");
	const byPhase=new Map(),products=new Set();
	for(const dir of dirs) {
		const m=readJson(join(dir,"manifest.json"));
		if(m.fingerprint) verifySeal(m);
		if(local && (!m.fingerprint || !m.localWave || join(root,m.suite)!==dir || m.localStudy!==manifest.fingerprint ||
			m.provenance.productHash!==manifest.provenance.productHash || verifySeal(readJson(join(dir,"reviewed.json"))).phase!==m.fingerprint)) {
			throw Error("Local release evidence mismatch");
		}
		if(!allowed.includes(m.suite) || byPhase.has(m.suite)) throw Error("Duplicate or unsupported suite "+m.suite);
		products.add(m.provenance.productHash);
		byPhase.set(m.suite,dir);
	}
	if(products.size!==1) throw Error("Mixed product builds in the same release");
	return {single,byPhase};
}
export async function compareReleases(older,newer,out) {
	const a=comparisonSources(older), b=comparisonSources(newer);
	const targets=a.single && b.single?[...new Set([...a.byPhase.keys(),...b.byPhase.keys()])]:
		allowed.filter(s=>phases.includes(s) || a.byPhase.has(s) || b.byPhase.has(s));
	const load=dir=>loadExperiment(dir,{refresh:true,comparison:true});
	const reports=[];
	for(const suite of targets) {
		const left=a.byPhase.get(suite),right=b.byPhase.get(suite);
		if(!left || !right) {
			reports.push({suite,comparable:false,reasons:[!left && !right?"两版均未归档":left?"当前版缺少归档":"上版缺少归档"]});
			continue;
		}
		reports.push(comparePhase(load(left),load(right)));
	}
	const report=seal({reports});
	saveJson(join(out,"comparison.json"),report,{exclusive:true});
	const {writeComparison}=await import("./release-view.mjs");
	writeComparison(reports,out);
	return report;
}
