import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readJson } from "../evals/harness-bench/lib/evidence.mjs";
import { loadExperiment } from "../evals/harness-bench/lib/archive.mjs";
import { testEnv } from "./lib/test-env.mjs";

const cmd = "evals/harness-bench/run.mjs";
test("SIGKILL mid-request leaves a charge, a new attempt and immutable original artifacts", {timeout:120000}, async t => {
	const out=mkdtempSync(join(tmpdir(),"pi-resume-"));
	const env=testEnv();
	const docker=(...args)=>execFileSync("docker",args,{env,encoding:"utf8",timeout:15000}).trim();
	const cli=(...args)=>execFileSync(process.execPath,[cmd,...args],{env,encoding:"utf8",timeout:70000});
	const child=spawn(process.execPath,[cmd,"--dry-run","--out",out,"--tasks","K1","--matrix","N","--min-interval-ms","800"],{env,stdio:"ignore"});
	const ended=once(child,"exit");
	let current,attempt,db;
	t.after(async()=>{
		if (child.exitCode===null && child.signalCode===null) child.kill("SIGKILL");
		await ended;
		if (current && /^pi-wave-[a-f0-9-]{36}$/.test(current.name)) {
			if (docker("ps","-aq","--filter","name=^/"+current.name+"$")) docker("rm","-f",current.name);
			if (/\/pi-case-[a-zA-Z0-9_-]{6}$/.test(current.temp)) rmSync(current.temp,{recursive:true,force:true});
		}
		db?.close();
		rmSync(out,{recursive:true,force:true});
	});
	for(let i=0;i<600;i++) {
		const file=join(out,"ledger.sqlite");
		if (existsSync(file) && !db) db = new DatabaseSync(file,{readOnly:true});
		if (db?.prepare("SELECT 1 FROM sqlite_master WHERE name='charges'").get()) {
			attempt=db.prepare("SELECT a.dir,c.requestId FROM attempts a JOIN charges c ON a.id=c.run WHERE c.status=200").get();
			if (attempt) break;
		}
		await delay(50);
	}
	assert.ok(attempt);
	current=readJson(join(out,attempt.dir,"attempt.json"));
	child.kill("SIGKILL");
	await ended;
	const first=readFileSync(join(out,attempt.dir,"s1","trace.jsonl"));
	const receipt=db.prepare("SELECT receipt FROM charges WHERE requestId=?").get(attempt.requestId).receipt;
	const before=db.prepare("SELECT count(*) AS n FROM charges").get().n;
	db.close(); db=null;
	cli("--resume",out);
	const data=loadExperiment(out);
	assert.equal(data.runs.length,2);
	assert.equal(data.runs[0].status,"interrupted");
	assert.equal(data.rows.length,1);
	assert.equal(data.rows[0].attempt,2);
	assert.ok(data.rows[0].strict);
	assert.equal(data.charges.requests,before+4);
	assert.equal(docker("ps","-aq","--filter","name=^/"+current.name+"$"),"");
	assert.ok(!existsSync(current.temp));
	assert.deepEqual(readFileSync(join(out,attempt.dir,"s1","trace.jsonl")),first);
	db=new DatabaseSync(join(out,"ledger.sqlite"),{readOnly:true});
	assert.equal(db.prepare("SELECT receipt FROM charges WHERE requestId=?").get(attempt.requestId).receipt,receipt);
	cli("--resume",out);
	assert.equal(loadExperiment(out).charges.requests,before+4);
});
test("an exact global cutoff between C3 stages keeps the scored stage but cannot report a complete run", {timeout:90000}, async t=>{
	const out=mkdtempSync(join(tmpdir(),"pi-incomplete-"));
	t.after(()=>rmSync(out,{recursive:true,force:true}));
	const cli=async (...args)=>{
		const child=spawn(process.execPath,[cmd,...args],{env:testEnv(),stdio:"ignore"});
		const [code]=await once(child,"exit");
		assert.equal(code,2);
		const archive=loadExperiment(out);
		const progress=readJson(join(out,"progress.json"));
		assert.equal(progress.spent,2);
		assert.equal(progress.valid,0);
		assert.equal(progress.incomplete,1);
		assert.deepEqual(progress.paused,["global request budget"]);
		assert.equal(archive.rows.length,1);
		assert.equal(archive.rows[0].stage,1);
		assert.ok(archive.rows[0].strict && !archive.rows[0].valid);
		assert.equal(archive.runs[0].failure,"budget");
		assert.equal(archive.runs[0].status,"interrupted");
		assert.equal(archive.charges.excluded,2);
	};
	await cli("--dry-run","--out",out,"--tasks","C3","--matrix","N","--global-request-budget","2");
	await cli("--resume",out);
});
