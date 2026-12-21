import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const eq = assert.deepEqual;
export async function verify(repo, { seed }) {
	const checks = [];
	const check = async (group, name, fn) => {
		try {
			await fn();
			checks.push({ group, name, ok: true });
		} catch (error) {
			checks.push({ group, name, ok: false, detail: String(error.message).slice(0, 600) });
		}
	};
	await check("original", "repo_tests_pass", () => {
		execFileSync("npm", ["test"], { cwd: repo, timeout: 15000, stdio: "pipe" });
	});

	const until = async fn => {
		for (let i=0; i<60; ++i) { if (await fn()) return; await delay(15); }
		throw Error("Service did not reach expected state");
	};
	async function launch(dir) {
		const p=spawn(process.execPath,["src/server.js"],{cwd:repo,env:{ ...process.env,PORT:"0",DATA_DIR:dir },stdio:["ignore","pipe","pipe"]});
		const ended=once(p,"exit");
		p.stderr.resume();
		let output="";
		p.stdout.setEncoding("utf8").on("data",s=>{output+=s;});
		try {
			await until(()=>output.includes("\n"));
			const m=output.match(/^READY (http:\/\/127\.0\.0\.1:\d+)\r?$/m);
			assert.ok(m);
			const request=async (path,status=200,body,signal) => {
				const response=await fetch(m[1]+path,{method:body===undefined?"GET":"PUT",headers:{"content-type":"application/json"},
					body:typeof body==="string"?body:JSON.stringify(body),signal:signal??AbortSignal.timeout(4000)});
				eq(response.status,status,path);
				if (status===204) return eq(await response.text(),"");
				assert.match(response.headers.get("content-type"),/application\/json/);
				return response.json();
			};
			return {
				request,write:(value,expected,code=200,path="/signals/build")=>request(path,code,{value,expected}),
				waiting:n=>until(async()=> (await request("/stats")).waiting===n),
				stop:async (sig="SIGTERM")=>{
					p.kill(sig);
					const [code,signal]=await Promise.race([ended,delay(2000,null,{ref:false}).then(()=>{throw Error("shutdown timeout");})]);
					if (sig!=="SIGKILL") eq([code,signal],[0,null]);
				},
				clean:async()=>{p.kill("SIGKILL");await ended;},
			};
		} catch(e) { p.kill("SIGKILL"); await ended; throw e; }
	}
	const run = (group,name,fn)=>check(group,name,async()=>{
		const dir=mkdtempSync("/tmp/beacon-"), live=[];
		const start=async()=>{const h=await launch(dir); live.push(h);return h;};
		try { await fn(await start(),start); }
		finally { for(const app of live) await app.clean(); }
	});
	await run("api","validation_and_health",async app=>{
		const {request}=app;
		eq(await request("/health"),{ok:true});
		await request("/signals/none",404);
		for (const data of ["{",{}, {value:"x",expected:-1},{value:1,expected:"1"},{value:1,expected:0.5}]) await request("/signals/build",400,data);
		for (const q of ["wait=10","after=1","after=-2&wait=5","after=0&wait=0","after=0&wait=30001"]) await request("/signals/build?"+q,400);
		for (const id of ["bad.name","a".repeat(65)]) await request("/signals/"+id,400,{value:1});
		eq(await request("/stats"),{signals:0,waiting:0});
	});
	await run("api","versions",async({request,write})=>{
		eq(await write(null,0,201),{name:"build",value:null,version:1});
		eq(await write(["ok"],1),{name:"build",value:["ok"],version:2});
		eq(await write(1,1,409),{version:2});
		eq((await write(true,undefined,201,"/signals/x-2_B")).version,1);
		eq(await request("/signals/build"),{name:"build",value:["ok"],version:2});
		eq(await request("/stats"),{signals:2,waiting:0});
	});
	await run("atomic","same_version",async({request,write})=>{
		await write(0,0,201);
		const results=await Promise.all(Array.from({length:14},(_,i)=>write(i+1,1).then(r=>r,err=>{
			if (err.actual===409) return null;
			throw err;
		})));
		eq(results.filter(Boolean).length,1);
		eq(await request("/signals/build"),results.find(Boolean));
	});
	await run("atomic","ack_before_kill",async(app,restart)=>{
		const first=await app.write({seed},0,201);
		await app.stop("SIGKILL");
		const second=await restart();
		eq(await second.request("/signals/build"),first);
		eq((await second.write(9,1)).version,2);
		await second.stop();
		eq((await (await restart()).request("/signals/build")).value,9);
	});
	await run("wait","fanout_and_threshold",async({request,write,waiting})=>{
		const poll=n=>request("/signals/build?after="+n+"&wait=3000");
		const pending=Promise.all([poll(0),poll(0)]), later=poll(1);
		pending.catch(()=>{}); later.catch(()=>{});
		await waiting(3);
		await write(1,0,201,"/signals/other");
		await waiting(3);
		const one=await write(2,0,201);
		eq(await pending,[one,one]);
		await waiting(1);
		const two=await write(3,1);
		eq(await later,two);
		eq(await poll(0),two);
		await waiting(0);
	});
	await run("wait","timeout_abort",async({request,waiting})=>{
		const start=performance.now();
		await request("/signals/build?after=0&wait=90",204);
		assert.ok(performance.now()-start>=70);
		const a=new AbortController();
		const untilAbort=request("/signals/build?after=0&wait=10000",200,undefined,a.signal).catch(()=>{});
		await waiting(1);a.abort();await untilAbort;await waiting(0);
	});
	for(const sig of ["SIGINT","SIGTERM"]) await run("shutdown",sig,async app=>{
		const watching=app.request("/signals/build?after=0&wait=10000",503);
		watching.catch(()=>{});
		await app.waiting(1);
		await Promise.all([app.stop(sig),watching]);
	});
	return checks;
}
