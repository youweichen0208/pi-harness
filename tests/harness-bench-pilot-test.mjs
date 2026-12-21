import test from "node:test";
import assert from "node:assert/strict";
import { design, random, size } from "../evals/harness-bench/lib/design.mjs";
import { planAfterPilot, pilotSample, screenTasks, projectTimings, estimatePower, planSize, plannedAfterFreeze } from "../evals/harness-bench/lib/pilot.mjs";

function generate() {
	const rand=random(123);
	const all=design({suite:"P1"});
	return all.flatMap(b=>b.variants.flatMap(({arm},position)=>b.stages.map(stage=>({
		experiment:"one",task:b.task,model:b.model,suite:b.suite,topic:b.topic,blockId:b.id,level:b.level,arm,label:arm,stage,
		repeat:b.repeat,track:b.track,wave:b.wave,position:position+1,valid:true,strict:false,mode:"live",attempt:1,
		audit:{ok:true},timing:{agentMs:60000,wallMs:90000},outcome:{ok:false,score:.21+rand()*.5+position*.03},
		cost:{actual:1,normalized:2,tokens:{total:b.level==="L6"?500:100}},requests:{total:4},
	}))));
}
test("pilot uses 108 balanced runs and 162 stage increments, freezes only descriptive token checkpoints",()=>{
	const rows=generate(),runs=pilotSample(rows);
	assert.equal(runs.length,108);
	assert.deepEqual(runs.filter(r=>r.task==="C3").map(r=>r.stages),Array(18).fill(4));
	assert.throws(()=>pilotSample(rows.slice(1)));
	assert.throws(()=>pilotSample(rows.map(r=>({...r,mode:"dry-run"}))));
	assert.throws(()=>pilotSample(rows.map(r=>({...r,repeat:1}))));
	const summary=planAfterPilot(rows,2);
	assert.equal(summary.tokenLimits.L6,500);
	assert.equal(summary.tokenLimits.L5,100);
	assert.equal(summary.screening.every(s=>s.keep),true);
	assert.equal(summary.cost,162);
	assert.equal(summary.duration.full.stages,1743);
	assert.equal(summary.duration.full.p90Hours,1743/120);
	assert.equal(summary.duration.full.cost,1743);
	assert.equal(summary.duration.reductions.length,0);
});
test("screening requires every model and arm in the same tail, with strict inequalities",()=>{
	const runs=pilotSample(generate()).filter(r=>r.task==="A1");
	const a=runs.map(r=>({...r,score:.04}));
	assert.equal(screenTasks(a)[0].keep,false);
	a[0].score=.08;
	assert.equal(screenTasks(a)[0].keep,true);
	assert.equal(screenTasks(runs.map(r=>({...r,score:.95})))[0].keep,true);
	assert.equal(screenTasks(runs.map(r=>({...r,score:1})))[0].keep,false);
});
test("schedule reduction never drops a primary run and preserves paired repetitions",()=>{
	const rows=generate().map(r=>({...r,timing:{agentMs:75*60000}}));
	const duration=planSize(projectTimings(rows),2);
	assert.ok(duration.reductions.length);
	assert.equal(size(plannedAfterFreeze(design({suite:"P3-W1"}),duration)).runs,972);
	for(const suite of ["P4","P3-R","K"]) for(const b of plannedAfterFreeze(design({suite}),duration)) {
		assert.equal(b.repeat,1);
	}
});
test("power uses the same KR or Satterthwaite estimator as P3, accounts for failed fits and includes 18-project sensitivity", {timeout:180000},()=>{
	const result=estimatePower(pilotSample(generate()),{seed:741,iterations:3});
	assert.equal(result.pilot.n,108);
	assert.ok(result.pilot.residualSigma>0);
	assert.deepEqual(result.designs.map(d=>d.projects),[9,18]);
	for(const d of result.designs) {
		assert.equal(d.completed,3);
		assert.equal(d.failures,0);
		assert.equal(d.scenarios.length,3);
		assert.ok(d.methods["Kenward-Roger"]>0);
		for(const s of d.scenarios) for(const key of ["H1","H2","H3","H4"]) {
			const h=s.hypotheses[key];
			assert.ok(h.atTen>=0 && h.atTen<=1);
			assert.ok(h.mde===null || h.mde>=0 && h.mde<=1);
			assert.equal(h.curve.length,101);
		}
	}
});
