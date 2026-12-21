import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { parseCli, planned } from "../evals/harness-bench/lib/options.mjs";
import { waveModels } from "../evals/harness-bench/lib/gateway.mjs";
import { testEnv } from "./lib/test-env.mjs";

test("CLI is offline by default, supports aliases, budgets and matrix dimensions", () => {
	assert.equal(parseCli([]).mode, "dry-run");
	assert.equal(planned(parseCli([])).runs, 6);
	const cli = parseCli("--dry-run --tasks t3-ledger,K1 --arms native-pi,H111 --repeats 2 --seed 739 --min-interval-ms 0 --wave 1 --concurrency 3 --context-window 65536 --reserve-tokens 16000 --keep-recent-tokens 18000 --upstream-concurrency 12 --global-request-budget 55".split(" "));
	const plan = planned(cli);
	assert.deepEqual([plan.runs, plan.stages, plan.budget, cli.contextWindow, cli.seed], [8, 8, 55, 65536, 739]);
	assert.equal(plan.blocks[0].task, "K3");
	assert.equal(plan.blocks[0].variants[0].arm, "N");
	assert.equal(planned(parseCli(["--matrix", "full", "--tasks", "K1"])).runs, 10);
});
test("formal suites and replays cannot silently change the design", () => {
	for (const bad of ["--suite P1 --repeats 1", "--suite P1 --matrix N", "--live --dry-run", "--concurrency 0",
		"--reserve-tokens 9000 --context-window 8192", "--live --model other", "--model x --thinking low", "--tasks A2",
		"--resume foo --global-request-budget 100", "--reanalyze foo --live", "--wave 2", "--repeats 1.5", "--unknown",
		"--suite all --live", "--suite P3-W1 --timeout-sec 5", "--tasks K1 --arms H111 --light-model other",
		"--live --matrix C+Ask", "--max-requests -3"]) {
		assert.throws(() => planned(parseCli(bad.split(" "))), undefined, bad);
	}
	const p = planned(parseCli(["--suite", "P1", "--plan"]));
	assert.deepEqual([p.runs,p.stages,p.requests], [108,162,56160]);
	assert.deepEqual([...new Set(p.blocks.map(b=>b.model))], waveModels);
});
test("CLI plans all phases with no access to Docker, secrets, or the network", () => {
	const result = execFileSync(process.execPath, ["evals/harness-bench/run.mjs","--plan","--suite","all"], {
		env: testEnv({ PATH: "/nonexistent" }), encoding:"utf8",
	});
	const plan = JSON.parse(result);
	assert.deepEqual([plan.runs,plan.stages,plan.requests], [1506,1929,653880]);
	assert.equal(plan.phases.length, 6);
});

test("using a new performance calibration for a replay requires the explicit verifier update switch",()=>{
	const args=["--rescore","old","--evidence","new"];
	assert.throws(()=>parseCli(args));
	assert.ok(parseCli([...args,"--allow-updated-verifier"]).evidence.endsWith("/new"));
});
test("recall retries can extend truncated answers without changing the agent, mapping or main experiment",()=>{
	const flags=["--live","--recall-probe","--tasks","A5","--model",waveModels[2]];
	assert.equal(parseCli(flags).recallMaxTokens,24576);
	assert.equal(parseCli([...flags,"--recall-max-tokens","49152"]).recallMaxTokens,49152);
	for (const args of [[...flags,"--recall-max-tokens","16384"],[...flags,"--recall-max-tokens","65537"],
		["--dry-run","--recall-max-tokens","49152"],["--live","--mapping-probe","--model",waveModels[0]],
		["--live","--mapping-probe","--tasks","A1"]]) assert.throws(()=>parseCli(args));
});
test("interactive relay input is hidden even when a terminal is attached and cancelling restores terminal mode",async ()=>{
	const {PassThrough}=await import("node:stream");
	const {relaySecret}=await import("../evals/harness-bench/lib/gateway.mjs");
	for(const data of ["test-only-unprinted\r","\u0003","test-only-unprinted\n"]) {
		const stdin=new PassThrough(),stdout=new PassThrough();
		const tty=!data.endsWith("\n");
		stdin.isTTY=tty;
		stdin.setRawMode=mode=>{stdin.isRaw=mode;};
		let display="";
		stdout.on("data",c=>{display+=c;});
		const key=relaySecret(stdin,stdout);
		stdin.write(data);
		if(data==="\u0003") await assert.rejects(key,/cancel/i);
		else assert.equal(await key,"test-only-unprinted");
		assert.ok(!display.includes("unprinted"));
		assert.ok(!stdin.isRaw);
		assert.ok(stdin.isPaused());
		stdin.destroy();
	}
});
