import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { design } from "../evals/harness-bench/lib/design.mjs";
import { schedule } from "../evals/harness-bench/lib/schedule.mjs";
import { checkBudget } from "../evals/harness-bench/lib/simulator.mjs";

function scenario(t) {
	const dir = mkdtempSync(join(tmpdir(), "wave-round-"));
	t.after(() => rmSync(dir,{ force:true,recursive:true }));
	const blocks = design({ suite:"P3-W1" }).filter(b=>b.task==="A1" && b.model==="qwen4-max");
	assert.equal(blocks.length,5);
	return { dir, options:{ experiment:"rounds", blocks, budget:100, concurrency:3 } };
}
const narrow = { lower:-.024, upper:.029 };
const result = { H2:narrow, H3:narrow, H4:narrow };
test("balanced futility stops are terminal, survive resume and preserve every H111, N and C repeat", async t => {
	const { dir,options } = scenario(t);
	const rounds = [];
	const run = async () => schedule(dir,{ ...options, async execute() {return { status:"completed" };},
		interim: repeat => {rounds.push(repeat);return result;} });
	for (let i=0;i<2;i++) {
		const progress = await run();
		assert.equal(progress.pending,0);
		assert.equal(progress.valid,22);
		assert.equal(progress.skipped,14);
		assert.equal(progress.stoppedEarly,true);
		assert.deepEqual(rounds,[1]);
	}
});
test("a replacement completes its Williams row before the interim fit and subsequent balanced round", async t => {
	const { dir,options } = scenario(t);
	const rounds=[];
	const progress = await schedule(dir,{...options, async execute(job) {
		if (job.repeat===1 && !job.generation && job.label==="N") return {status:"failed",failure:"environment"};
		return {status:"completed"};
	},interim:(repeat,attempts)=> {
		rounds.push([repeat,attempts.length]);
		return repeat===1 ? { ...result,H4:{lower:-.03,upper:.02} } : result;
	}});
	assert.deepEqual(rounds,[[1,10],[2,20]]);
	assert.equal(progress.pending,0);
	assert.equal(progress.skipped,7);
	assert.equal(progress.valid,29);
});
test("paused relays allow no more interactive wait loops", () => {
	assert.throws(()=>checkBudget({ paused:true,clock:{expired:false} }), /paused/);
});
test("ungraded gateway failures count in the safety pause",async t=>{
	const {dir,options}=scenario(t);
	const progress=await schedule(dir,{ ...options,mode:"live", async execute(job,{ledger}) {
		if(job.runId===1) {
			const r={stage:1,requestId:"r",status:503};
			ledger.dispatch(job,r);
			ledger.respond(r);
			return {status:"failed",failure:"environment",requests:0};
		}
		return { status:"completed" };
	}});
	assert.deepEqual(progress.paused,["gateway"]);
	assert.equal(progress.safety.requests,1);
	assert.equal(progress.safety.gatewayErrors,1);
});
