import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { prepareCase, taskSpec } from "../evals/harness-bench/lib/catalog.mjs";
import { startTarget } from "../evals/harness-bench/lib/target.mjs";
import { inspectTarget, residual, clearResidual } from "../evals/harness-bench/lib/evidence.mjs";
import { startEvalRelay } from "../evals/harness-bench/lib/relay.mjs";

test("stage cleanup removes only the observed guest leftovers and preserves the main checkout", {timeout:90000},async t=>{
	const temp=realpathSync(mkdtempSync(join(tmpdir(),"pi-guest-clean-")));
	t.after(()=>rmSync(temp,{force:true,recursive:true}));
	const cwd=join(temp,"work");
	prepareCase(taskSpec("C3"),cwd);
	const relay=await startEvalRelay({socketPath:join(temp,"relay.sock")});
	try {
		const target=await startTarget({docker:true,model:"fixture",arm:"N",relay,cwd});
		try {
			const before=await inspectTarget(target);
			await target.command(["git","worktree","add","-b","pi-subagent/dangling","/tmp/bench/worktrees/dangling","HEAD"]);
			await target.command(["node","-e","const c=require('child_process').spawn('sleep',['600'],{detached:true,stdio:'ignore'}); c.unref()"]);
			await delay(100);
			const after=await inspectTarget(target);
			const leaks=residual(before,after);
			assert.equal(leaks.extraWorktreeCount,1);
			assert.equal(leaks.lingeringSubagentBranches,1);
			assert.ok(leaks.processes.some(p=>p.name==="sleep"));
			const report=await clearResidual(target,before,after);
			assert.ok(report.clean,JSON.stringify(report));
			assert.equal((await target.command(["git","rev-list","--count","HEAD"])).stdout.trim(),"1");
			assert.equal(leaks.clean,false);
			await assert.rejects(()=>clearResidual({...target,docker:false},before,after),/Docker/);
		} finally { await target.close(); }
	} finally { await relay.close(); }
});
