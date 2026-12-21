import { execFileSync } from "node:child_process";
import { existsSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { Ledger } from "./ledger.mjs";
import { batches, releaseSuites } from "./design.mjs";
import { UpstreamPool } from "./budget.mjs";
import { runAttempt } from "./driver.mjs";
import { saveJson, readJson } from "./evidence.mjs";
import { testEnv } from "../../../tests/lib/test-env.mjs";

function cleanupInterrupted(out, interrupted) {
	for (const row of interrupted) {
		const file = join(out, row.dir, "attempt.json");
		if (!existsSync(file)) continue;
		const { name, temp } = readJson(file);
		if (!/^pi-wave-[a-f0-9-]{36}$/.test(name)) throw Error("Invalid interrupted attempt metadata");
		const inspect = args => execFileSync("docker", args, { env: testEnv(), encoding: "utf8", timeout: 15000 });
		if (inspect(["ps", "-aq", "--filter", "name=^/" + name + "$"]).trim()) {
			const mounts = JSON.parse(inspect(["inspect", "--format", "{{json .Mounts}}", name]));
			if (!mounts.some(m => m.Destination === "/work" && m.Source === join(temp, "work"))) throw Error("Interrupted container ownership mismatch");
			inspect(["rm", "-f", name]);
		}
		if (dirname(temp) === realpathSync(tmpdir()) && /\/pi-case-[\w-]{6}$/.test(temp)) rmSync(temp, { recursive: true, force: true });
	}
}
export function safety(rows, traffic) {
	const totals = { runs: 0, requests: 0, drift: 0, gatewayErrors: 0, projects: {} };
	for (const row of rows) {
		const d = JSON.parse(row.detail ?? "{}"), task = row.blockId.split(":")[2];
		const project = totals.projects[task] ??= { runs: 0, oom: 0 };
		project.runs++;
		project.oom += Number(!!d.oom);
		totals.runs++;
		for (const key of ["requests", "drift", "gatewayErrors"]) totals[key] += d[key] ?? 0;
	}
	// The dispatch journal includes interrupted and ungraded stages.
	if (traffic?.requests) Object.assign(totals, traffic);
	const pause = [];
	if (totals.gatewayErrors > totals.requests * 0.05) pause.push("gateway");
	if (totals.drift > totals.requests * 0.01) pause.push("drift");
	for (const [task, s] of Object.entries(totals.projects)) if (s.oom > s.runs * 0.02) pause.push("OOM " + task);
	return { ...totals, pause };
}
// Fixed diagnostics can overlap independent blocks. Dispatch in the sealed
// order, allow only the original cell to retry, and never redraw its seed.
async function fixedCells({db,blocks,concurrency,live,halted,run}) {
	const jobs = blocks.flatMap(block=>db.pending(block));
	const exhausted = () => db.history().find(a=>!a.reason && a.attempt >= 3 && ["environment","gateway","drift"].includes(a.failure));
	const pause = () => {
		const a=exhausted();
		return a ? ["Missing paired cell "+a.blockId+"/"+a.label] : live ? safety(db.history(),db.traffic()).pause : [];
	};
	let paused=pause(), error;
	async function worker() {
		while(jobs.length && !error && !halted() && !paused.length) {
			const job=jobs.shift();
			try {
				const result=await run(job);
				if (["environment","gateway","drift"].includes(result.failure)) jobs.push(job);
				paused=pause();
			} catch(e) { error=e; }
		}
	}
	await Promise.all(Array.from({length:concurrency},worker));
	if(error) throw error;
	return paused;
}
// A local round may overlap *different* blocks. A block has only one active
// batch, so a replacement can never void an attempt still writing a receipt.
async function localRound({db,blocks,concurrency,live,halted,run,onReplace}) {
	const waiting=blocks.map(block=>({block,busy:0}));
	const active=new Set();
	let paused=[],error;
	function launch(state,batch) {
		state.busy=batch.length;
		for (const job of batch) {
			const promise=run(job).then(()=>{
				if (live && !paused.length) paused=safety(db.history(),db.traffic()).pause;
			}).catch(e=>{error??=e;}).finally(()=>{
				state.busy--;
				active.delete(promise);
			});
			active.add(promise);
		}
	}
	try {
		while (waiting.length && !error && !paused.length && !halted()) {
			for (let i=0; i<waiting.length && active.size<concurrency && !halted(); i++) {
				const state=waiting[i];
				if (state.busy) continue;
				const decision=db.assess(state.block);
				if (decision.replace) {
					waiting.push({block:decision.replacement,busy:0});
					onReplace?.(decision);
					if (decision.replacement.generation>1) {
						paused.push("repeated infrastructure failure");
						break;
					}
				}
				const jobs=db.pending(state.block);
				if (!jobs.length) {
					waiting.splice(i--,1);
					continue;
				}
				// Two nominal three-agent batches fit side by side on this host.
				const batch=batches(jobs,Math.min(3,concurrency))[0];
				if (active.size+batch.length<=concurrency) launch(state,batch);
			}
			if (active.size) await Promise.race(active);
		}
	} finally { await Promise.all(active); }
	if (error) throw error;
	return paused;
}
export async function schedule(out, { experiment, blocks, concurrency = 2, upstreamConcurrency = 8, budget, execute = runAttempt, ...options }) {
	const db = new Ledger(out, { experiment, blocks, budget });
	const pool = new UpstreamPool(upstreamConcurrency, budget, db.spent);
	// Account for a single independent scorer in the parallel resource quota.
	const graders = new UpstreamPool(1, Number.MAX_SAFE_INTEGER);
	const live = options.mode === "live";
	let paused = [], stoppedEarly = false;
	try {
		cleanupInterrupted(out, db.interrupted);
		db.cleaned();
		const decisions = db.interims();
		for (const d of decisions) saveJson(join(out, "interim-" + d.round + ".json"), d.decision);
		stoppedEarly = decisions.some(d => d.stopped);
		const runJob=async job=>{
			const run=db.start(job);
			const result=await execute(run, { ...options, pool, graders, ledger: db });
			db.finish(run,result);
			options.onFinish?.(run,result);
			return result;
		};
		const fixed=blocks.length>0 && blocks.every(b=>releaseSuites.includes(b.suite));
		const refused=()=>live && (fixed || options.localWave) && db.accessRefusal;
		const halted=()=>options.signal?.aborted || pool.exhausted || refused();
		if(fixed) paused=await fixedCells({db,blocks,concurrency,live,run:runJob,halted});
		const queue = fixed ? [] : [...blocks];
		const append = (replacement) => {
			// Complete replacements at the end of the current balanced round.
			const next = replacement.suite === "P3-W1"
				? queue.findIndex(b => b.repeat > replacement.repeat) : -1;
			queue.splice(next === -1 ? queue.length : next, 0, replacement);
		};
		for (const replacement of db.replacements()) append(replacement);
		const interimAt=async block=>{
			if (paused.length || halted() || block.suite!=="P3-W1" || block.repeat>3 ||
				!options.interim || stoppedEarly || decisions.some(d=>d.round===block.repeat)) return;
			const interim=await options.interim(block.repeat,db.finalAttempts());
			stoppedEarly=block.repeat<3 && ["H2","H3","H4"].every(h=>Number.isFinite(interim[h]?.lower) &&
				Number.isFinite(interim[h]?.upper) && interim[h].lower>-.03 && interim[h].upper<.03 && interim[h].lower<=interim[h].upper);
			db.recordInterim(block.repeat,interim,stoppedEarly);
			saveJson(join(out,"interim-"+block.repeat+".json"),interim);
		};
		if (options.localWave && !fixed) {
			const rounds=Map.groupBy(queue,block=>block.suite==="P3-W1" ? block.repeat : 0);
			for (const group of rounds.values()) {
				if (halted() || paused.length) break;
				paused=await localRound({db,blocks:group,concurrency,live,halted,run:runJob,onReplace:options.onReplace});
				await interimAt(group.at(-1));
			}
			queue.length=0;
		}
		for (const [index, block] of queue.entries()) {
			if (options.signal?.aborted || pool.exhausted || paused.length) break;
			for (;;) {
				const decision = db.assess(block);
				if (decision.replace) {
					append(decision.replacement);
					options.onReplace?.(decision);
					if ((decision.replacement.generation ?? 0) > 1) paused.push("repeated infrastructure failure");
					break;
				}
				const remaining = db.pending(block);
				if (!remaining.length || options.signal?.aborted || pool.exhausted || paused.length) break;
				const batch = batches(remaining, concurrency)[0];
				const completions = await Promise.allSettled(batch.map(runJob));
				const rejected = completions.find(r => r.status === "rejected");
				if (rejected) throw rejected.reason;
				if (live) paused = safety(db.history(), db.traffic()).pause;
			}
			if (queue[index+1]?.repeat!==block.repeat) await interimAt(block);
		}
		const history = db.history();
		const incomplete = db.jobCount("interrupted"), pending = db.jobCount("queued");
		if (refused()) paused.push("gateway HTTP "+db.accessRefusal);
		if (pool.exhausted && (incomplete || pending)) paused.push("global request budget");
		const result = { spent: db.spent, budget, attempts: history.length, valid: db.finalAttempts().length, paused, stoppedEarly,
			interrupted: !!options.signal?.aborted, pending, incomplete, skipped: db.jobCount("skipped"),
			safety: safety(history, db.traffic()) };
		saveJson(join(out, "progress.json"), result);
		return result;
	} finally { db.close(); }
}
