import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { bench } from "./build.mjs";
import { bindMount, sandboxArgs } from "./target.mjs";
import { testEnv } from "../../../tests/lib/test-env.mjs";
import { imageId, pinImage } from "./provenance.mjs";
import { aggregateRuns, contrast, effectPairs, factorial, groupBy, h5, holm, primaryData, projectMeans } from "./statistics.mjs";
import { loadExperiment } from "./archive.mjs";

const analysis = join(bench,"analysis");
const tag = "pi-bench:analysis";
const ids = { H1:"full",H2:"Plan",H3:"Subagent",H4:"Background" };
export function prepareAnalysis() {
	execFileSync("docker",["build","-t",tag,analysis],{env:testEnv(),stdio:"inherit"});
	const id=imageId(tag);
	pinImage(id);
	return id;
}
export function runR(script,input,image = imageId(tag)) {
	if (!["mixed.R","power.R"].includes(script) || !/^sha256:[a-f0-9]{64}$/.test(image)) throw Error("Unrecognized analysis engine");
	const name="pi-stats-"+randomUUID();
	try {
		const json=execFileSync("docker",["run","-i","--rm","--pull=never","--name",name,...sandboxArgs({cpus:2,memory:"3g"}),
			...bindMount(analysis,"/code",true),"-e","HOME=/tmp",image,"/code/"+script],
			{env:testEnv(),input:JSON.stringify(input)+"\n",encoding:"utf8",timeout:script==="power.R" ? 21600000 : 900000,
				maxBuffer:8*1024*1024,stdio:"pipe"});
		return { image,...JSON.parse(json) };
	} catch(e) {
		try { execFileSync("docker",["rm","-f",name],{env:testEnv(),timeout:10000,stdio:"ignore"}); } catch {}
		throw Error("R analysis failed "+String(e.stderr??e.message).slice(-900));
	}
}
function compact(row) {
	const {task,model,arm,score,strict,position,rerun}=row;
	return { task,model,arm,score,strict,position,rerun:!!rerun };
}
function mixed(data,interim=false,image) {
	const response=runR("mixed.R",{interim,confidence:interim?.99:.95,components:data.components.map(compact),
		h1:interim?[]:data.h1.map(compact)},image);
	return response;
}
function stratum(h1,components) {
	const pairs=effectPairs(h1);
	const factors=factorial(components);
	return { H1:contrast(pairs.map(p=>p.H111.score-p.N.score)),H2:factors.Plan,H3:factors.Subagent,H4:factors.Background,
		projectCount:pairs.length };
}
// Secondary, project-level contrasts only. The primary mixed fit, Holm
// family, interim logic and screening all use the original public score.
export function qualitySensitivity({h1,components},seed) {
	if (![...h1,...components].every(r=>Number.isFinite(r.quality))) return null;
	const copy=r=>({...r,score:r.quality});
	const paired=h1.map(copy), factors=components.map(copy);
	return {...stratum(paired,factors),H5:h5(effectPairs(paired),seed)};
}
export function confirmatory(runs,{seed=20261219,repeats=3,image}={}) {
	const data=primaryData(runs,{repeats});
	const {h1,components,controls}=data;
	const stats=mixed(data,false,image);
	const values=stratum(h1,components);
	const factors=factorial(components);
	const hypotheses={};
	for (const [key,term] of Object.entries(ids)) {
		const pair=key==="H1";
		const main=(pair?stats.pair:stats.factors).terms[term];
		const sensitivity=(pair?stats.orderPair:stats.orderFactors).terms[term];
		hypotheses[key]={ ...main,permutation:values[key].permutation,projectInterval:[values[key].lower,values[key].upper],sensitivity };
	}
	const efficiency=h5(effectPairs(h1),seed);
	hypotheses.H5={ ...efficiency,lower:efficiency.interval.lower,upper:efficiency.interval.upper,p:efficiency.test.p };
	const adjusted=holm(Object.fromEntries(Object.entries(hypotheses).map(([key,h])=>[key,h.p])));
	for(const key of Object.keys(hypotheses)) hypotheses[key].adjusted=adjusted[key];
	const by = selector => [...groupBy(h1,r=>r[selector])].map(([value,rows])=>({
		[selector]:value, ...stratum(rows,components.filter(r=>r[selector]===value)) }));
	const means=projectMeans(controls.filter(r=>r.repeat<=repeats));
	const clean = r=>r.pollution!==true;
	// Exclude whole task/model strata. All arms of the stratum share its recall flag.
	const cleanRows=h1.filter(clean);
	return { hypotheses,qualitySensitivity:qualitySensitivity(data,seed),counts:{h1:h1.length,components:components.length},repeats,models:by("model"),categories:by("category"),
		factors,core:{ "C-N":contrast(means.map(p=>p.C.score-p.N.score)), "H000-C":contrast(means.map(p=>p.H000.score-p.C.score)) },
		unflagged:cleanRows.length ? stratum(cleanRows,components.filter(clean)) : null, engine:stats };
}

export function interimFor(out,image) {
	return repeat => {
		const archive = loadExperiment(out);
		const data=primaryData(aggregateRuns(archive.rows),{repeats:repeat,interim:true});
		const stats=mixed(data,true,image);
		const { Plan:H2,Subagent:H3,Background:H4 }=stats.factors.terms;
		return { repeat,image:stats.image,H2,H3,H4 };
	};
}
