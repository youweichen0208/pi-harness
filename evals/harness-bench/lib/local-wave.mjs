// A local Wave 1 is a single explicitly started experiment. It cannot
// authorize a formal phase or modify a product default.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { analyzeArchives } from "./reporting.mjs";
import { attachReplays, loadExperiment, rescore } from "./archive.mjs";
import { interimFor } from "./analysis.mjs";
import { design, mainTasks, phases, probes, size } from "./design.mjs";
import { saveJson, readJson } from "./evidence.mjs";
import { dockerResources, measureCapacity, recoverBursts, resourceSlots, selectCapacity } from "./capacity.mjs";
import { readTrace } from "./trace.mjs";
import { builtFile, imageId, localInputs, seal, verifySeal } from "./provenance.mjs";
import { qualify, validateSoak } from "./qualification.mjs";
import { schedule } from "./schedule.mjs";
import { readProgress } from "./progress.mjs";
import { estimatePower, pilotSample, planAfterPilot } from "./pilot.mjs";
import { qualificationReport, frozenReport } from "./operations.mjs";
import { writeReports } from "./outputs.mjs";
import { digest } from "./relay.mjs";

const readSealed=path=>verifySeal(readJson(path));
const keep=(path,record)=>{
	if (existsSync(path)) {
		if (!equal(readSealed(path),record)) throw Error("Frozen evidence changed "+path);
	} else saveJson(path,record,{exclusive:true});
	return record;
};
const suites=seed=>phases.map(suite=>{
	const blocks=design({suite,seed});
	return {suite,planned:size(blocks),designHash:digest(blocks)};
});
export function localPrerequisites(q,gatewayId) {
	const keys=["probes","mapping","calibration","recall","parity","gates"];
	for (const k of keys) if (!q.findings[k]?.ok) throw Error("Missing "+k+" evidence. "+(q.findings[k]?.error??""));
	if (!q.approval.mapping || !q.approval.tasks) throw Error("Model confirmation and independent B review required");
	const {probes,mapping,calibration,recall}=q.findings;
	if (gatewayId!==probes.value.gatewayId || !equal(mapping.value,probes.value.mapping)) throw Error("Unexpected relay mapping");
	return seal({localWave:true,formal:false,approval:q.approval,gateProof:digest(keys.map(k=>q.findings[k])),
		mapping:mapping.value,thresholds:calibration.value.thresholds,pollution:recall.value.rows});
}
export function phaseInputs(wave,suite,p0,freeze) {
	if (!phases.includes(suite) || !wave.localWave || wave.formal!==false) throw Error("Invalid local phase");
	if (suite!=="P0" && (!p0?.ok || !p0.fingerprint || p0.formal!==false || !p0.localWave ||
		p0.localStudy!==wave.fingerprint)) throw Error("Local P0 evidence required");
	const follow=!["P0","P1"].includes(suite);
	if (follow && (!freeze?.ok || !freeze.localWave || freeze.formal!==false || freeze.p0!==p0.fingerprint ||
		freeze.seed!==wave.seed || freeze.analysisImage!==wave.analysisImage || !freeze.fingerprint)) throw Error("Local P1 freeze required");
	const {seed,authStyle,gatewayId,concurrency,images,sourcesUsed,provenance,quota,mapping,thresholds,pollution,analysisImage}=wave;
	const blocks=design({suite,seed});
	const counts=size(blocks);
	return {version:3,localWave:true,formal:false,localStudy:wave.fingerprint,experiment:wave.experiment+"-"+suite,
		mode:"live",suite,seed,authStyle,gatewayId,concurrency,images,sourcesUsed,provenance,quota,mapping,thresholds,pollution,
		blocks,budget:counts.requests,size:{...counts,phases:[{suite,...counts}]},analysisImage,
		p0:suite==="P0"?undefined:p0.fingerprint,freeze:follow?freeze.fingerprint:undefined,tokenLimits:follow?freeze.tokenLimits:undefined,
		upstreamConcurrency:follow?freeze.upstreamConcurrency:wave.upstreamConcurrency,
		minIntervalMs:0,contextWindow:262144,reserveTokens:16384,keepRecentTokens:20000};
}
export function waveProgress(out) {
	const wave=readSealed(join(out,"manifest.json"));
	if (wave.kind!=="local-wave") throw Error("Expected a local Wave 1 archive");
	const status=join(out,"state.json");
	const state=existsSync(status)?readSealed(status):{};
	if (state.localStudy && state.localStudy!==wave.fingerprint) throw Error("Wrong local study");
	const groups=(wave.suites??suites(wave.seed)).map(item=>{
		const dir=join(out,item.suite);
		if (!existsSync(join(dir,"ledger.sqlite"))) return {...item,finished:0,stages:0,skipped:0,requests:0,running:[],reviewed:false};
		const progress=readProgress(dir);
		const final=join(dir,"reviewed.json");
		const manifest=readSealed(join(dir,"manifest.json"));
		if (manifest.localStudy!==wave.fingerprint || item.suite!==progress.suite || item.designHash!==digest(manifest.blocks)) {
			throw Error("Local phase evidence mismatch");
		}
		const receipt=existsSync(final)?readSealed(final):null;
		if (receipt && receipt.phase!==manifest.fingerprint) throw Error("Wrong phase receipt");
		return {...item,...progress,reviewed:!!receipt};
	});
	const total=k=>groups.reduce((s,row)=>s+(row[k]??0),0);
	return {experiment:wave.experiment,mode:"live",localWave:true,formal:false,planned:size(design({suite:"all",seed:wave.seed})),
		finished:total("finished"),stages:total("stages"),skipped:total("skipped"),requests:total("requests"),
		pendingReceipts:total("pendingReceipts"),retryable:total("retryable"),gatewayErrors:total("gatewayErrors"),
		running:groups.flatMap(p=>p.running),complete:state.step==="complete" && groups.every(g=>g.reviewed),
		step:state.step??"preflight",updatedAt:state.updatedAt,phases:groups};
}

function reviewedPhase(archive,result) {
	const {manifest:m,rows,runs,charges}=archive;
	const valid=runs.filter(r=>r.valid), stages=rows.filter(r=>r.valid);
	const stop=archive.interims.find(r=>r.stopped)?.round??3;
	const skipped=m.suite==="P3-W1"?(3-stop)*27*7:0;
	const expected=m.blocks.map(b=>({...b,variants:b.variants.filter(v=>m.suite!=="P3-W1" || b.repeat<=stop || ["C","H111","N"].includes(v.label))}));
	const n=size(expected);
	if (result.pending || result.incomplete || result.paused.length || result.interrupted || result.skipped!==skipped ||
		valid.length!==n.runs || stages.length!==n.stages || result.valid!==n.runs ||
		charges.requests!==result.spent || runs.some(r=>r.status==="running")) throw Error("Unfinished local phase "+m.suite);
	const byCell=new Map(valid.map(r=>[r.blockId+"/"+r.label,r]));
	for (const block of expected) for (const variant of block.variants) {
		const item=byCell.get(block.id+"/"+variant.label);
		if (!item || item.stages!==block.stages.length) throw Error("Missing "+block.id+"/"+variant.label);
	}
	const bad=stages.filter(r=>!r.audit?.ok || r.audit.total!==r.audit.matched || r.audit.droppedCount || r.hygiene?.oom);
	if (bad.length) throw Error("Unresolved request audit or OOM in "+bad[0].artifact);
	const requests=stages.reduce((s,r)=>s+r.audit.total,0);
	if (requests+charges.excluded!==charges.requests) throw Error("Unmatched local requests");
	return seal({phase:m.fingerprint,valid:n.runs,stages:n.stages,skipped,charges,requests,
		data:digest(stages.map(r=>[r.key,r.audit,r.outcome,r.hygiene,r.cost,r.timing,r.failure]))});
}

async function freezeLocal(out,wave,p0,archive,connection,update,signal) {
	const dir=join(out,"capacity"), file=join(dir,"capacity.json");
	const filename=join(out,"freeze","freeze.json");
	update("capacity");
	const capacity=existsSync(file)?readSealed(file):await measureCapacity(dir,{
		connection,prices:{},mapping:wave.mapping,budget:312,p0:p0.fingerprint,localWave:true,signal,
	});
	signal.throwIfAborted();
	const {records}=recoverBursts(readTrace(join(dir,"traffic.jsonl")),wave.mapping);
	const check=selectCapacity(records,capacity.load.slots);
	if (capacity.p0!==p0.fingerprint || capacity.gatewayId!==wave.gatewayId || capacity.load.buildId!==wave.provenance.buildId ||
		!equal(capacity.load.quota,wave.quota) || !equal(capacity.p95,check.p95) || check.concurrency!==wave.concurrency ||
		capacity.requests!==312 || new Set(records.map(r=>r.requestId)).size!==312 ||
		records.some(r=>r.status===200 && (!wave.mapping[r.model]?.includes(r.responseModel) || !r.usage))) {
		throw Error("Local capacity evidence mismatch");
	}
	const plan=planAfterPilot(archive.rows,check.concurrency,{localWave:true});
	update("power");
	const power=existsSync(filename)?readSealed(filename).power:estimatePower(pilotSample(archive.rows),{
		seed:wave.seed,iterations:1000,image:wave.analysisImage,
	});
	if (!power.designs.every(d=>d.completed>0)) throw Error("No valid power fit");
	return keep(filename,seal({...plan,ok:true,localWave:true,formal:false,seed:wave.seed,p0:p0.fingerprint,
		analysisImage:wave.analysisImage,pilot:archive.manifest.fingerprint,charges:archive.charges,capacity:capacity.fingerprint,
		capacityPassed:check.ok,concurrency:check.concurrency,upstreamConcurrency:check.upstreamConcurrency??8,power}));
}

export async function localFull(options,{output,connect}) {
	const resuming=options.action==="resume";
	const out=resuming?options.source:output(options);
	const file=join(out,"manifest.json");
	const previous=resuming?readSealed(file):null;
	const owner=new DatabaseSync(join(out,"wave-owner.sqlite"));
	const controller=new AbortController();
	const stop=()=>controller.abort();
	const { publishStatus, publishAnalysis, checksumReport }=await import("./local-report.mjs");
	let wave,update=()=>{};
	try {
		owner.exec("BEGIN EXCLUSIVE");
		const evidence=previous?.evidence??options.evidence, reports=previous?.reports??options.reportDir;
		if (!resuming && existsSync(reports) && readdirSync(reports).length) throw Error("Choose a new local report directory");
		const inputs=localInputs([...mainTasks,...probes],builtFile,{release:true});
		if (resourceSlots(dockerResources(),inputs.quota,6)<6) throw Error("Local study requires room for six agents and one scorer");
		const q=qualify({evidence},inputs);
		const observed=q.findings.probes?.value?.gatewayId;
		const proof=localPrerequisites(q,previous?.gatewayId??observed);
		const connection=await connect(options,previous?.authStyle??options.authStyle);
		if (!observed || connection.gatewayId!==observed) throw Error("Unexpected relay mapping");
		const {fingerprint:preflight,...validated}=proof;
		const seed=20261219;
		wave=keep(file,seal({kind:"local-wave",version:1,experiment:previous?.experiment??"mac-"+randomUUID(),
			startedAt:previous?.startedAt??new Date().toISOString(),seed,mode:"live",evidence,reports,preflight,...validated,...inputs,
			authStyle:connection.authStyle,gatewayId:connection.gatewayId,analysisImage:imageId("pi-bench:analysis"),
			concurrency:6,upstreamConcurrency:8,suites:suites(seed),probeRequests:312,powerTrials:1000}));
		mkdirSync(reports,{recursive:true,mode:0o700});
		keep(join(reports,"wave.json"),seal({localStudy:wave.fingerprint,experiment:wave.experiment,startedAt:wave.startedAt,
			localWave:true,formal:false,seed,provenance:wave.provenance,quota:wave.quota,suites:wave.suites,mapping:wave.mapping}));
		for (const sig of ["SIGINT","SIGTERM"]) process.once(sig,stop);
		update=(step,issue)=>{
			saveJson(join(out,"state.json"),seal({localStudy:wave.fingerprint,step,issue,updatedAt:new Date().toISOString()}));
			publishStatus(reports,wave,waveProgress(out));
		};
		const notify=step=>{
			// A dashboard I/O error must never turn a model answer into a retry.
			try {update(step);} catch (error) {console.error("Progress display",error.message);}
		};
		const archives=[];
		let p0,freeze;
		for (const suite of phases) {
			controller.signal.throwIfAborted();
			const dir=join(out,suite), destination=join(reports,suite), path=join(dir,"manifest.json");
			const startedAt=existsSync(path)?readSealed(path).startedAt:new Date().toISOString();
			const manifest=keep(path,seal({...phaseInputs(wave,suite,p0,freeze),startedAt}));
			console.log("Local phase",suite,"archive",dir);
			const reviewed=join(dir,"reviewed.json");
			let result;
			if (existsSync(reviewed)) result=readJson(join(dir,"progress.json"));
			else {
				update(suite);
				const interim=suite==="P3-W1"?interimFor(dir,wave.analysisImage):undefined;
				const running=schedule(dir,{...manifest,connection,interim,signal:controller.signal,
					onStage:row=>{
						console.log(suite,row.task,row.model,row.label,row.repeat,row.stage,"audited",row.audit.matched,"/",row.audit.total);
						notify(suite);
					},
					onFinish:(job,r)=>{
						if (r.environmentError) console.warn("Environment failure",job.task,job.label,r.environmentError);
						notify(suite);
					},
					onReplace:r=>console.warn("Replacing",r.replacement.id,r.reason),
				});
				notify(suite);
				result=await running;
				if (result.interrupted || result.paused.length || result.pending || result.incomplete) {
					update("paused",result.paused);
					console.error("Paused",suite,JSON.stringify(result));
					process.exitCode=result.interrupted?130:2;
					return;
				}
			}
			controller.signal.throwIfAborted();
			update("audit-"+suite);
			const archive=loadExperiment(dir,{refresh:true});
			const receipt=reviewedPhase(archive,result);
			mkdirSync(destination,{recursive:true,mode:0o700});
			if (suite==="P0") {
				const soak=validateSoak(dir,q.findings.probes.value,inputs);
				const {fingerprint,template,prices,...baseline}=q;
				p0=keep(join(out,"p0.json"),seal({...baseline,ok:true,formal:false,localWave:true,localStudy:wave.fingerprint,
					findings:{...q.findings,soak:{ok:true,value:soak}}}));
				qualificationReport(p0,destination);
			}
			const replay=join(out,"rescores",suite);
			update("replay-"+suite);
			if (!existsSync(join(replay,"rescore.json"))) {
				await rescore(archive,replay,{resume:true,onStage:()=>controller.signal.throwIfAborted()});
			}
			attachReplays([archive],[replay]);
			archives.push(archive);
			await writeReports(archive,destination);
			keep(reviewed,seal({phase:receipt.phase,receipt,replay:archive.replays[0].fingerprint}));
			const experiments=archives.map(a=>a.manifest.suite);
			saveJson(join(out,"evidence.json"),{experiments,rescores:experiments.map(s=>join("rescores",s)),freeze:"freeze"});
			update("report-"+suite);
			await publishAnalysis(reports,wave,archives,freeze,{analyzeArchives,writeReports});
			if (suite==="P1") {
				freeze=await freezeLocal(out,wave,p0,archive,connection,update,controller.signal);
				saveJson(join(destination,"freeze.json"),freeze);
				frozenReport(freeze,destination);
			}
		}
		update("complete");
		checksumReport(reports);
		console.log("Local report",join(reports,"index.html"));
	} catch (error) {
		if (wave) {
			try {update("paused");} catch {}
		}
		throw error;
	} finally {
		for (const sig of ["SIGINT","SIGTERM"]) process.off(sig,stop);
		owner.close();
	}
}
