import { appendFileSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { isDeepStrictEqual } from "node:util";
import { waveModels } from "./gateway.mjs";
import { design } from "./design.mjs";
import { pausedDiagnostic, releaseStudy } from "./release.mjs";
import { saveJson, readJson, fingerprint } from "./evidence.mjs";
import { seal, verifySeal } from "./provenance.mjs";
import { digest } from "./relay.mjs";
import { taskSpec, gradeInputs } from "./catalog.mjs";
import { restorePatch } from "./workspace.mjs";
import { safeArtifact, replacementImage } from "./archive.mjs";
import { bindMount, sandboxArgs } from "./target.mjs";
import { testEnv } from "../../../tests/lib/test-env.mjs";

const exec = promisify(execFile);
const workload = fileURLToPath(new URL("./workload.mjs",import.meta.url));
const roundMedian = a => {
	const sorted = a.filter(Number.isFinite).sort((x,y)=>x-y), n=sorted.length;
	return n ? (sorted[Math.floor(n/2)] + sorted[Math.floor((n-1)/2)])/2 : null;
};
// Each model leads four rounds per stage. Swap both arms and load order.
export function timingOrder(suite="P0") {
	const order=[];
	if(suite==="C3-D") {
		// Rotate all five placements, including the reference, within each
		// model/repeat/stage. This is a replay, never another model sample.
		for(const [i,block] of design({suite}).entries()) for(let j=0;j<4;j++) {
			const stage=1+(i+j)%4;
			const arms=["N","C","H000","H111","reference"];
			arms.push(...arms.splice(0,(4*i+j)%arms.length));
			for(const arm of arms) order.push({round:i+1,repeat:block.repeat,stage,model:arm==="reference"?null:block.model,arm});
		}
		return order;
	}
	if(suite!=="P0") throw Error("Only C3 timings are supported");
	for (let i=0;i<12;i++) for (let j=0;j<4;j++) {
		const stage=1+(i+j)%4, round=i+1;
		const block=[];
		for(let k=0;k<3;k++) {
			const model=waveModels[(k+i+stage)%3];
			for(const arm of (i+stage+k)%2?["N","H111"]:["H111","N"]) block.push({round,stage,model,arm});
		}
		block[(i+stage)%2?"push":"unshift"]({round,stage,model:null,arm:"reference"});
		order.push(...block);
	}
	return order;
}
export function timingSummary(rows,suite="P0") {
	const expected=timingOrder(suite);
	if (expected.length!==rows.length) throw Error("Incomplete timing study");
	const refs=new Map();
	const values=rows.map(({samples,thresholdMs,round,repeat,model,stage,arm},i)=>{
		const id={round,model,stage,arm,...(suite==="C3-D"?{repeat}:{})};
		if (!isDeepStrictEqual(expected[i],id) || !(thresholdMs>0)) throw Error("Invalid timing schedule");
		const pair={};
		for (const n of [40,80]) {
			const triple=samples[n];
			if (triple!==null && !(Array.isArray(triple) && triple.length===3 && triple.every(x=>Number.isFinite(x)&&x>0))) throw Error("Invalid samples");
			pair[n]=triple && roundMedian(triple);
		}
		if(arm==="reference") {
			if(!pair[40] || !pair[80]) throw Error("Missing reference measurement");
			refs.set(round+"-"+stage,pair);
		}
		return {round,stage,model,arm,thresholdMs,...pair};
	});
	const describe=part=>{
		const ref=r=>refs.get(r.round+"-"+r.stage);
		const a=part.filter(r=>r[40]), b=part.filter(r=>r[80]);
		return { count40:a.length, count80:b.length, median40:roundMedian(a.map(r=>r[40])), median80:roundMedian(b.map(r=>r[80])),
			passes:a.filter(r=>r[40]<=r.thresholdMs).length,thresholdMs:part[0].thresholdMs,
			relative40:roundMedian(a.map(r=>r[40]/ref(r)[40])), relative80:roundMedian(b.map(r=>r[80]/ref(r)[80])),
			growth:roundMedian(a.filter(r=>r[80]).map(r=>r[80]/r[40])) };
	};
	const comparisons=[],references=[];
	for(const stage of [1,2,3,4]) {
		const group=values.filter(r=>r.stage===stage);
		if(new Set(group.map(r=>r.thresholdMs)).size!==1) throw Error("Changed threshold");
		references.push({stage,...describe(group.filter(r=>r.arm==="reference"))});
		for (const model of waveModels) {
			const stats=arm=>describe(group.filter(r=>r.arm===arm && r.model===model));
			const extra=suite==="C3-D"?{C:stats("C"),H000:stats("H000")}:{};
			comparisons.push({model,stage,N:stats("N"),...extra,H111:stats("H111")});
		}
	}
	return {comparisons,references};
}

// Each load has a fresh process and workspace. Only the frozen public API
// workload runs in the guest. Agent-authored tests never run on the host.
const guest = `
import {cpSync,rmSync,readdirSync} from "node:fs";
import {spawnSync} from "node:child_process";
const samples={};
for(const n of process.argv.slice(2)){
	for (const f of readdirSync("/work")) rmSync("/work/"+f,{recursive:true,force:true});
	cpSync("/input","/work",{recursive:true,verbatimSymlinks:true});
	const p=spawnSync(process.execPath,["/workload.mjs","C3",process.argv[1],n],{cwd:"/work",encoding:"utf8",timeout:30000});
	const line=p.stdout?.trim().split("\\n").at(-1);
	samples[n]=p.status===0 && line?.startsWith("WORKLOAD ")?JSON.parse(line.slice(9)):null;
}
console.log(JSON.stringify(samples));`;
export async function pairedLoads({workspace,stage,image,quota,reverse}) {
	const name="pi-grade-"+randomUUID();
	const args=["run","--rm","--pull=never","--name",name,"--user","1000:1000",...sandboxArgs(quota),
		"--tmpfs","/work:rw,mode=1777,size=512m,nosuid,nodev",...bindMount(workspace,"/input",true),
		...bindMount(workload,"/workload.mjs",true),"-e","HOME=/tmp",image,"node","--input-type=module","-e",guest,
		String(stage),...(reverse?["80","40"]:["40","80"])];
	try {
		const {stdout}=await exec("docker",args,{timeout:80000,env:testEnv()});
		return JSON.parse(stdout);
	} catch(error) {
		await exec("docker",["rm","-f",name],{env:testEnv(),timeout:15000}).catch(()=>{});
		throw error;
	}
}

export function timingKey(suite,{stage,model,arm,repeat}) {
	return [stage,model,arm,...(suite==="C3-D" && arm!=="reference"?[repeat]:[])].join("-");
}
export async function timingStudy(archive,calibrated,out,{paused=false}={}) {
	const {dir,manifest}=archive, rows=archive.rows.filter(r=>r.valid);
	const {suite}=manifest;
	if(paused) pausedDiagnostic(archive);
	else if(suite==="C3-D") releaseStudy(archive);
	else if(suite!=="P0" || rows.length!==24 || rows.some(r=>r.task!=="C3" || !r.audit.ok)) throw Error("Expected an audited P0 or C3-D");
	const frozen=verifySeal(readJson(join(calibrated,"inputs.json")));
	const image=replacementImage(dir,manifest.images.C3)??manifest.images.C3;
	if(image!==frozen.images.C3 || !isDeepStrictEqual(manifest.quota,frozen.quota)) throw Error("Timing environment changed");
	const thresholds=[1,2,3,4].map(stage=>{
		const c=readJson(join(calibrated,"C3-"+stage+".json"));
		if(!c.ok || c.stage!==stage || c.task!=="C3" || !(c.thresholdMs>0) || c.thresholdMs!==3*roundMedian(c.performanceSamples) ||
			![workload,fileURLToPath(new URL("../versions/v1/workload.mjs",import.meta.url))].some(f=>digest(readFileSync(f))===c.workloadHash)) throw Error("Invalid reference calibration");
		if(suite==="C3-D" && c.thresholdMs!==manifest.thresholds?.["C3-"+stage]) throw Error("Changed calibrated threshold");
		return c.thresholdMs;
	});
	const temp=mkdtempSync(join(tmpdir(),"pi-pairs-")), work=new Map(), hashes={};
	try {
		for(const row of rows) {
			const path=safeArtifact(dir,row.artifact), key=timingKey(suite,row);
			const meta=readJson(join(path,"manifest.json"));
			const patch=readFileSync(safeArtifact(path,"changes.patch"));
			if(row.snapshots?.snapshot!=="snapshots/"+digest(patch)+".patch" || work.has(key)) throw Error("Invalid C3 snapshot");
			const dest=join(temp,String(work.size));
			restorePatch(join(dirname(path),"baseline"),meta.baseHead,patch,dest);
			work.set(key,dest);
			hashes[key]=digest(patch);
		}
		for (const stage of [1,2,3,4]) {
			const dest=join(temp,"ref-"+stage,"work");
			gradeInputs(taskSpec("C3",stage),dest,"reference");
			work.set([stage,null,"reference"].join("-"),dest);
			hashes["reference-"+stage]=fingerprint(join(dest,"src"));
		}
		const order=timingOrder(suite), results=[];
		saveJson(join(out,"study.json"),seal({source:manifest.experiment,image,quota:frozen.quota,thresholds,hashes,paused:paused||undefined,
			workloadHash:digest(readFileSync(workload)),calibration:frozen.fingerprint,order}),{exclusive:true});
		for (const spec of order) {
			const {stage,round}=spec;
			const workspace=work.get(timingKey(suite,spec));
			if(!workspace && (!paused || spec.arm==="reference")) throw Error("Missing timing input");
			const reverse=!!(((suite==="C3-D"?round:Math.floor((round-1)/2))+stage)%2);
			const samples=workspace?await pairedLoads({workspace,stage,image,quota:frozen.quota,reverse}):{40:null,80:null};
			const row={...spec,samples,reverse,thresholdMs:thresholds[stage-1]};
			if(!workspace) row.missing="no-valid-run";
			appendFileSync(join(out,"timing.jsonl"),JSON.stringify(row)+"\n",{mode:0o600});
			results.push(row);
			if(results.length%(suite==="C3-D"?5:7)===0) console.log("Timing",results.length,"/",order.length,new Date().toISOString());
		}
		const summary=timingSummary(results,suite);
		saveJson(join(out,"timing.json"),seal(summary),{exclusive:true});
		saveJson(join(out,"samples.json"),seal({source:manifest.experiment,hash:digest(readFileSync(join(out,"timing.jsonl")))}),{exclusive:true});
		return summary;
	} finally { rmSync(temp,{recursive:true,force:true}); }
}
