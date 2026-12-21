import { existsSync, readFileSync, writeFileSync, copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describeQuality, diagnosticPairs, pausedDiagnostic, releaseStudy } from "./release.mjs";
import { safeArtifact } from "./archive.mjs";
import { readJson, saveJson } from "./evidence.mjs";
import { functionalScore, qualityPass, scoreChecks } from "./grading.mjs";
import { groupBy, sum, quantile } from "./statistics.mjs";
import { readTrace } from "./trace.mjs";
import { digest } from "./relay.mjs";
import { seal, verifySeal } from "./provenance.mjs";
import { timingKey, timingOrder, timingSummary } from "./stability.mjs";
import { auditArm } from "./monitor-audit.mjs";
import { waveModels } from "./gateway.mjs";

const nonTimed = r=>r.outcome.checks.filter(c=>c.name!=="performance");
export function stageCause(row) {
	if(row.valid===false) return "无效尝试";
	if(row.strict) return "严格通过";
	if(row.failure==="timeout") return "超时";
	if(row.failure==="budget") return "额度用尽";
	if(!row.audit?.ok || row.failure==="harness") return "运行或审计异常";
	const failed=nonTimed(row).filter(c=>!c.ok);
	const regression=c=>c.regression || c.name==="repo_tests_pass";
	if(failed.some(c=>!regression(c))) return failed.some(regression)?"功能与回归":"功能";
	if(failed.length) return "回归";
	if(row.end!=="done") return "未完成";
	if(!row.hygiene?.clean) return "资源残留";
	if(qualityPass(row) && row.outcome.checks.some(c=>c.name==="performance" && !c.ok)) return "仅计时";
	return "未通过";
}

const uniq = values=>[...new Set(values.filter(v=>v!=null))].sort();
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>o[k]!==undefined).map(k=>[k,o[k]]));
const keys="requestId stage seq status responseModel toolCount toolsHash systemHash coreToolsHash generationHash toolSchemaBytes toolCacheBreaks taskContext tailHash actorHint ttftMs queueMs durationMs usage".split(" ");

// Evidence is packaged without authorization headers, model transcripts or
// hidden test sources. All links in the portable report stay in its folder.
function materialize(archive,row,out,index) {
	const dir=safeArtifact(archive.dir,row.artifact);
	const meta=readJson(safeArtifact(dir,"manifest.json"));
	const patch=readFileSync(safeArtifact(dir,"changes.patch"));
	const patchHash=digest(patch);
	if (row.snapshots?.snapshot!=="snapshots/"+patchHash+".patch") throw Error("Changed final patch "+row.artifact);
	const raw=readTrace(safeArtifact(dir,"trace.jsonl"));
	const {actors,streamErrors}=auditArm(dir);
	const receipts=raw.filter(e=>e.type==="llm_response").map(r=>({...pick(r,keys),actorHint:actors[r.requestId]}));
	if(!row.audit.ok || row.audit.matched!==receipts.length || row.audit.droppedCount) throw Error("Incomplete audit "+row.artifact);
	const first=receipts.length?readJson(safeArtifact(dir,"first-request.json")):null;
	if (first && (digest(first.tools)!==first.toolsHash || digest(first.system)!==first.systemHash)) throw Error("Changed first request");
	for(const r of receipts) {
		if (streamErrors?.includes(r.requestId)) r.streamError=true;
		// The original P0 did not capture per-request bytes or cache markers.
		// Reuse the first declaration only when its complete hash matches.
		if(r.toolsHash!==first.toolsHash) continue;
		r.toolSchemaBytes??=Buffer.byteLength(JSON.stringify(first.tools));
		r.toolCacheBreaks??=first.tools.filter(t=>t.cache_control).map(t=>t.name);
		r.coreToolsHash??=digest(first.tools.filter(t=>["read","bash","edit","write"].includes(t.name))
			.map(({cache_control,...tool})=>tool));
	}
	const file="evidence/"+String(index+1).padStart(4,"0");
	const process=row.activity.process;
	const added=patch.toString("utf8").split(/^diff --git /m).filter(part=>/^a\/src\//.test(part))
		.flatMap(part=>part.split("\n").filter(l=>l.startsWith("+")&&!l.startsWith("+++"))).join("\n");
	const implementation= {
		syncCall:/\b(?:fsync(?:Sync)?|datasync|fdatasync(?:Sync)?)\s*\(|\.sync\s*\(/.test(added),
		rename:/\brename(?:Sync)?\s*\(/.test(added),
		jsonWrite:/\b(?:writeFile(?:Sync)?|writeSync)\s*\([\s\S]{0,180}?JSON\.stringify\(/.test(added),
		append:/\bappendFile(?:Sync)?\s*\(/.test(added),
		sqlite:/\bnode:sqlite\b/.test(added),
	};
	const timing=row.outcome.checks.find(c=>c.name==="performance");
	const sample={...pick(row,["model","label","task","repeat","stage","attempt","seed","end","failure","strict","artifact","blockId"]),
		cause:stageCause(row),feature:functionalScore(row.outcome),quality:qualityPass(row),localAbort:row.audit.localAbort,
		checksOnly:scoreChecks(nonTimed(row)).ok,nonTimingFailures:nonTimed(row).filter(c=>!c.ok).map(c=>c.name),
		clean:row.hygiene.clean,timing:timing?.ok??null,ms:timing?.elapsed??null,agentMs:row.timing.agentMs,token:row.cost.tokens,
		requests:receipts.length,matched:row.audit.matched,process,implementation,file,patchHash,tools:row.harnessTax.toolCounts,
		first:first?{count:first.toolCount,toolsHash:first.toolsHash,systemHash:first.systemHash,promptHash:meta.promptHash,settingsHash:digest(meta.settings)}:null};
	saveJson(join(out,file+".json"),{...sample,checks:row.outcome.checks,audit:row.audit,
		input:pick(meta,["gitHead","productHash","image","scorerImage","sourceHash","buildId","holdoutHash","verifierHash","workloadHash","revision","baseHead","settings","mapping","quota","promptHash","limitMs","requests"]),
		tools:first?.tools??[],receipts});
	writeFileSync(join(out,file+".patch"),patch,{flag:"wx",mode:0o600});
	return {sample,receipts};
}
export function requestAgreement(items,labels) {
	const paired=[...groupBy(items,({sample:r})=>JSON.stringify([r.task,r.model,r.repeat,r.stage])).values()];
	const agreement={pairs:paired.length,normal:{}};
	const complete=paired.filter(p=>p.length===labels.length && labels.every(l=>p.some(({sample})=>sample.label===l)));
	for(const k of ["systemHash","promptHash","settingsHash"]) agreement[k]=complete.filter(p=>p.every(({sample:r})=>r.first?.[k]) &&
		uniq(p.map(({sample:r})=>r.first[k])).length===1).length;
	const regular=complete.map(p=>p.map(item=>item.receipts.filter(e=>e.actorHint==="parent-normal"))).filter(p=>p.every(c=>c.length));
	for(const k of ["systemHash","coreToolsHash","generationHash"]) {
		const seen=regular.map(p=>p.flat().map(e=>e[k])).filter(values=>values.every(Boolean));
		agreement.normal[k]={known:seen.length,equal:seen.filter(v=>new Set(v).size===1).length};
	}
	return agreement;
}
export function requestHealth(events) {
	const errors=events.filter(r=>r.status>=400 && r.status!==499);
	const partial=events.filter(r=>r.streamError);
	const slow=events.filter(r=>Number.isFinite(r.ttftMs) && r.ttftMs>=60000);
	return {statuses:Object.fromEntries([...groupBy(events,r=>r.status)].map(([code,part])=>[code,part.length])),
		gatewayErrors:errors.length,gatewayMs:sum(errors.map(r=>r.durationMs??0)),
		streamErrors:partial.length,streamMs:sum(partial.map(r=>r.durationMs??0)),
		cancelled:events.filter(r=>r.status===499).length,slowWaits:slow.length,slowFirstTokenMs:sum(slow.map(r=>r.ttftMs)),
		missingTTFT:events.filter(r=>!Number.isFinite(r.ttftMs)).length};
}
function telemetry(items) {
	const events=items.flatMap(r=>r.receipts), samples=items.map(r=>r.sample);
	const calls={};
	for(const r of samples) for(const [tool,count] of Object.entries(r.tools)) calls[tool]=(calls[tool]??0)+count;
	const ttft=events.map(r=>r.ttftMs).filter(Number.isFinite);
	return {requests:events.length,calls,health:requestHealth(events),agentMs:sum(samples.map(r=>r.agentMs)),tokens:sum(samples.map(r=>r.token.total)),
		firstTokenP50:quantile(ttft,.5),firstTokenP95:quantile(ttft,.95),firstTokenMs:sum(ttft),firstTokenKnown:ttft.length,
		queueMs:sum(events.map(r=>r.queueMs??0)), breaks:uniq(events.flatMap(e=>e.toolCacheBreaks??[])),
		schemaBytes:uniq(events.map(e=>e.toolSchemaBytes)),toolCounts:uniq(events.map(e=>e.toolCount)),toolSets:uniq(events.map(e=>e.toolsHash)).length,
		coreSets:uniq(events.map(e=>e.coreToolsHash)).length,settings:uniq(events.map(e=>e.generationHash)).length,
		taskContexts:events.every(e=>typeof e.taskContext==="boolean")?events.filter(e=>e.taskContext).length:null,
		checksOnly:samples.filter(r=>r.checksOnly).length,clean:samples.filter(r=>r.clean).length,
		plan:samples.filter(r=>r.process.planEntered).length,children:sum(samples.map(r=>r.process.childrenStarted)),
		background:sum(samples.map(r=>r.process.jobStarts)),cacheRead:sum(samples.map(r=>r.token.cacheRead))};
}

function validateTiming(archive,folder,out,cases,paused) {
	const meta=verifySeal(readJson(join(folder,"study.json")));
	const {suite,experiment,quota}=archive.manifest;
	if (!!meta.paused!==paused || meta.source!==experiment || !isDeepStrictEqual(timingOrder(suite),meta.order) || !isDeepStrictEqual(meta.quota,quota)) throw Error("Timing source mismatch");
	for (const c of cases) if (meta.hashes[timingKey(suite,{...c,arm:c.label})]!==c.patchHash) throw Error("Timing patch mismatch");
	const rows=readTrace(join(folder,"timing.jsonl"));
	if (suite==="C3-D") {
		const valid=new Set(cases.map(c=>timingKey(suite,{...c,arm:c.label})));
		for(const r of rows) {
			const present=r.arm==="reference" || valid.has(timingKey(suite,r));
			if (present ? r.missing : !paused || r.missing!=="no-valid-run" || r.samples[40]!==null || r.samples[80]!==null) {
				throw Error("Unverified missing timing entry");
			}
		}
	}
	if (rows.some(r=>r.thresholdMs!==meta.thresholds[r.stage-1])) throw Error("Timing threshold mismatch");
	const raw=join(folder,"samples.json");
	if(suite==="C3-D" || existsSync(raw)){
		const receipt=verifySeal(readJson(raw));
		if(receipt.source!==experiment || receipt.hash!==digest(readFileSync(join(folder,"timing.jsonl")))) throw Error("Changed timing journal");
		copyFileSync(raw,join(out,"samples.json"));
	}
	const summary=timingSummary(rows,suite);
	if(!isDeepStrictEqual(seal(summary),verifySeal(readJson(join(folder,"timing.json"))))) throw Error("Changed timing samples");
	for(const name of ["study.json","timing.jsonl","timing.json"]) copyFileSync(join(folder,name),join(out,name));
	return summary;
}
function csvText(values) {
	return "\ufeff"+values.map(row=>row.map(v=>{
		let s=String(v??"").replace(/[\r\n]+/g," ");
		if(typeof v==="string" && /^\s*[=+\-@]/.test(s))s="'"+s;
		return '"'+s.replaceAll('"','""')+'"';
	}).join(",")).join("\r\n")+"\r\n";
}
export function reviewNotes(experiment,notes) {
	if (notes==null) return [];
	if (notes.source!==experiment || !Array.isArray(notes.findings) ||
		notes.findings.some(line=>typeof line!=="string" || !line.trim())) throw Error("Unmatched release notes");
	return notes.findings;
}
// Check names are evidence, not root causes. A human review can link
// several symptoms to one implementation defect within a single attempt.
export function reviewCauses(result,causes) {
	if(causes===undefined) return;
	if(!Array.isArray(causes)) throw Error("Expected a list of reviewed defects");
	const run=({task,model,label,repeat})=>JSON.stringify([task,model,label,repeat]);
	const key=(item,name,first)=>JSON.stringify([run(item),name,first]);
	const episodes=Object.values(result.arms).flatMap(a=>a.episodes);
	const remaining=new Map(episodes.map(e=>[key(e,e.name,e.first),e]));
	const affected=new Set();
	const confirmed=causes.map(item=>{
		const {task,model,label,repeat,checks,description}=item;
		if(typeof description!=="string" || !description.trim() || !Array.isArray(checks) || !checks.length) throw Error("Invalid defect review");
		const links=checks.map(ref=>{
			if(!Array.isArray(ref) || ref.length!==2) throw Error("Expected [check,firstStage]");
			const id=key(item,...ref), e=remaining.get(id);
			if(!e) throw Error("Unknown or duplicate defect evidence "+id);
			remaining.delete(id);
			return e;
		});
		const stages=uniq(links.flatMap(e=>e.affected.map(s=>s.stage)));
		for(const stage of stages) affected.add(JSON.stringify([run(item),stage]));
		return {task,model,label,repeat,checks,description,stages};
	});
	return {confirmed,unassigned:remaining.size,affectedStages:affected.size};
}
export async function releaseOutput(archive,out,study,notes,{paused=false}={}) {
	const {manifest,rows,charges}=archive;
	if(!["P0","C3-D","VERIFY"].includes(manifest.suite)) throw Error("Expected P0, C3-D or VERIFY");
	const valid=rows.filter(r=>r.valid);
	const result=paused?pausedDiagnostic(archive):manifest.suite==="P0"?{suite:"P0",mode:manifest.mode,arms:describeQuality(valid)}:releaseStudy(archive);
	const labels=manifest.suite==="P0"?["N","H111"]:manifest.suite==="C3-D"?["N","C","H000","H111"]:["N","C","H111-current","H111-next"];
	if(manifest.suite==="P0" && (valid.length!==24 || labels.some(label=>result.arms[label]?.runs!==3))) throw Error("Incomplete P0");
	const items=valid.toSorted((a,b)=>a.task.localeCompare(b.task) || waveModels.indexOf(a.model)-waveModels.indexOf(b.model) ||
		a.repeat-b.repeat || labels.indexOf(a.label)-labels.indexOf(b.label) || a.stage-b.stage).map((r,i)=>materialize(archive,r,out,i));
	const cases=items.map(i=>i.sample);
	const metrics=Object.fromEntries(labels.map(label=>[label,telemetry(items.filter(i=>i.sample.label===label))]));
	const agreement=requestAgreement(items,labels);
	const totals=cases.reduce((n,c)=>n+c.requests,0);
	if (totals!==charges.requests-charges.excluded) throw Error("Effective receipts do not match ledger");
	const timing=study?validateTiming(archive,study,out,cases,paused):null;
	const packet={...result,findings:reviewNotes(manifest.experiment,notes),causes:reviewCauses(result,notes?.causes),
		contrasts:manifest.suite==="C3-D" && !paused?diagnosticPairs(cases):undefined,
		labels,cases,agreement,telemetry:metrics,timing,charges,experiment:manifest.experiment,
		provenance:manifest.provenance,candidate:manifest.candidate,baseline:manifest.baseline,seed:manifest.seed,quota:manifest.quota,images:manifest.images,
		attempts:archive.runs.map(r=>pick(r,["task","model","label","repeat","attempt","valid","status","failure","requests","reason","stages"]))};
	saveJson(join(out,"release.json"),seal(packet));
	saveJson(join(out,"design.json"),{blocks:manifest.blocks,seed:manifest.seed,budget:manifest.budget,manifestHash:manifest.fingerprint});
	const stageRows=cases.map(c=>[c.task,c.model,c.label,c.repeat,c.stage,c.attempt,c.seed,c.feature,+c.checksOnly,+c.quality,+c.strict,c.cause,
		c.nonTimingFailures.join("/"),c.ms,c.agentMs,c.requests,c.token.total,c.process.selfTests,c.process.testsAfterEdit,c.process.passedShellAfterEdit,
		c.process.planEntered,c.process.childrenStarted,c.process.jobStarts,c.clean,c.patchHash,c.file+".json"]);
	const headers=["项目","模型","组别","重复","阶段","尝试","种子","功能分","非计时检查","功能＋回归","严格交付","分类","失败检查","计时ms",
		"Agent ms","请求","Token","含测试命令的调用","修改后自测","修改后测试命令成功","进入规划","子代理数","后台任务数","清理完成","补丁SHA256","证据"];
	writeFileSync(join(out,"stages.csv"),csvText([headers,...stageRows]),{mode:0o600});
	const {renderRelease}=await import("./release-view.mjs");
	const {html,markdown}=renderRelease(packet);
	writeFileSync(join(out,"index.html"),html,{mode:0o600});
	writeFileSync(join(out,"report.md"),markdown,{mode:0o600});
	const files=[...readdirSync(out).filter(f=>f!=="evidence"),...readdirSync(join(out,"evidence")).map(f=>"evidence/"+f)].sort();
	writeFileSync(join(out,"SHA256SUMS.txt"),files.map(f=>digest(readFileSync(join(out,f)))+"  "+f+"\n").join(""),{mode:0o600});
	return packet;
}
