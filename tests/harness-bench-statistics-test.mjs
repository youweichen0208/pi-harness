import test from "node:test";
import assert from "node:assert/strict";
import { aggregateRuns, effectPairs, h5, holm, exact, bca, factorial, projectMeans, primaryData } from "../evals/harness-bench/lib/statistics.mjs";
import { design } from "../evals/harness-bench/lib/design.mjs";

const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,JSON.stringify({a,b}));
const pair=(n,h,nCost=1,hCost=1)=>({N:{score:n,cost:nCost},H111:{score:h,cost:hCost}});

test("C3 weighs stages equally and sums incremental cost only on the valid attempt",()=>{
	const stage=(attempt,index,score)=>({ experiment:"test",suite:"P3-W1",task:"C3",blockId:"p",model:"x",repeat:1,track:"natural",
		arm:"H111",label:"H111",stage:index,attempt,valid:attempt===2,strict:score===1,mode:"live",
		outcome:{score,ok:score===1,regressionRate:0},timing:{agentMs:25},cost:{actual:2,normalized:4,tokens:{total:10}} });
	const rows=[stage(1,1,1),stage(2,1,.5),stage(2,2,1),stage(2,3,1),stage(2,4,0)];
	const runs=aggregateRuns(rows);
	assert.equal(runs.length,1);
	assert.equal(runs[0].score,.625);
	assert.equal(runs[0].cost,8);
	assert.equal(runs[0].normalized,16);
	assert.equal(runs[0].agentMs,100);
	assert.equal(runs[0].strict,false);
	assert.throws(()=>aggregateRuns(rows.slice(0,-1)),/stage/i);
});
test("H5 takes the ratio of cross-project sums and enumerates every project-label swap",()=>{
	const pairs=[pair(0,1,2,2),...Array.from({length:8},()=>pair(.5,.5,4,1))];
	const result=h5(pairs,741);
	near(result.estimate,Math.log((5/10)/(4/34)));
	assert.equal(result.test.n,512);
	assert.equal(result.interval.samples,10000);
	assert.equal(exact(Array(9).fill(1)).p,2/512);
	assert.equal(exact(Array(9).fill(0)).p,1);
	assert.equal(h5([pair(0,1),pair(0,1)]).estimate,null);
	assert.equal(h5([pair(1,1,null,2),pair(1,1)]).estimate,null);
});
test("nonfinite permutations count conservatively and nonfinite resamples are disclosed",()=>{
	const pairs=[pair(1,0), pair(0,1),pair(0,0)];
	const result=h5(pairs,123);
	assert.equal(result.test.undefined,4);
	assert.equal(result.test.n,8);
	assert.equal(result.test.p,1);
	assert.ok(result.interval.undefined>1000);
	assert.ok(result.interval.undefined<9000);
	assert.equal(result.interval.lower,null);
	const estimate=x=>x.reduce((a,b)=>a+b,0)/x.length;
	const interval=bca([1,2,3,4,5,6,7,8,9],estimate,17);
	assert.ok(interval.lower>1 && interval.lower<5 && interval.upper>5 && interval.upper<9);
	assert.deepEqual(bca([1,2,3,4,5,6,7,8,9],estimate,17),interval);
});
test("Holm retains five comparisons even if H5 cannot be estimated",()=>{
	const result=holm({H1:.001,H2:.02,H3:.014,H4:.4,H5:null});
	near(result.H1,.005); near(result.H2,.06); near(result.H3,.056); near(result.H4,.8);
	assert.equal(result.H5,null);
});
test("only live balanced P3-W1 cells contribute to primary and factorial contrasts",()=>{
	const runs=design({suite:"P3-W1"}).flatMap(b=>b.variants.map(({arm})=>{
		const x=arm[1]==="1"?1:0,y=arm[2]==="1"?1:0,z=arm[3]==="1"?1:0;
		const score=b.repeat>3&&arm==="H111" ? .99 : .1+.1*x+.2*y+.05*z+.1*x*y;
		return { ...b,arm,label:arm,mode:"live",score,cost:1,valid:true,strict:false };
	}));
	const all=[...runs,...runs.map(r=>({...r,suite:"P1",score:0})),...runs.map(r=>({...r,mode:"dry-run",score:0}))];
	const data=primaryData(all);
	assert.equal(data.h1.length,270);
	assert.equal(data.components.length,648);
	assert.equal(effectPairs(data.h1).length,9);
	const main=factorial(data.components);
	near(main.Plan.estimate,.15); near(main.Subagent.estimate,.25); near(main.Background.estimate,.05);
	near(main["Plan:Subagent"].estimate,.10);
	near(main["Plan:Subagent:Background"].estimate,0);
	near(main["H111-H011"].estimate,.2);
	assert.equal(projectMeans(data.h1).length,9);
	assert.throws(()=>primaryData(runs.slice(1)),/unbalanced|missing/i);
	assert.throws(()=>primaryData([...runs,runs[0]]),/duplicate/i);
});
