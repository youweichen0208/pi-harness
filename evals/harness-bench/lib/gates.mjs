import { closeSync, openSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { root, bench } from "./build.mjs";
import { readJson, saveJson, fingerprint, fingerprintWhere } from "./evidence.mjs";
import { seal, verifySeal } from "./provenance.mjs";
import { testEnv } from "../../../tests/lib/test-env.mjs";

export function gateCommands() {
	const list = ["check:lockfile","check:protocol","check:testenv","check:test-integrity","typecheck","test","build","test:pi-contract","test:smoke"];
	const files = readdirSync(join(root,"tests")).filter(f=>/^harness-bench-.*-test\.mjs$/.test(f)).sort().map(f=>"tests/"+f);
	return [
		...list.map(name=>({ name, cmd:"npm", args:name==="test" ? ["test"] : ["run",name] })),
		{ name:"bench",cmd:"node",args:["--test","--test-concurrency=1",...files] },
		...["rpc","grading","grader","interaction","accounting","topics","checkpoints"].map(kind=>({
			name:"docker-"+kind,cmd:"node",args:["tests/harness-bench-"+kind+"-test.mjs","--docker"],
		})),
		{ name:"diff",cmd:"git",args:["diff","--check"] },
	];
}
export function gateInputs(tests=join(root,"tests")) {
	const paths=["server","web/src","web/public","web/index.html","web/vite.config.ts","bin","electron","scripts",
		"tests","tsconfig.server.json","package.json","package-lock.json"].map(f=>f==="tests"?tests:join(root,f));
	// wiki-bootstrap-model-test creates these six ignored images on a clean checkout.
	const generated=/^scratch[\\/]wiki-controls-(?:linux|win32)-(?:720|900|1100)\.png$/;
	return fingerprintWhere([...paths,bench],(dir,name)=>dir!==tests || !generated.test(name));
}
const logName = i => "gate-"+String(i+1).padStart(2,"0")+".log";

export function runGates(out) {
	const baseline = gateInputs();
	const checks=[];
	const startedAt = new Date().toISOString();
	for (const [i,command] of gateCommands().entries()) {
		const file = join(out,logName(i));
		const fd=openSync(file,"wx",0o600);
		const start=Date.now();
		let result;
		console.log("Running",command.name);
		try {
			result=spawnSync(command.cmd==="node"?process.execPath:command.cmd,command.args,{
				env:testEnv(),cwd:root,stdio:["ignore",fd,fd],timeout:3600000,
			});
		} finally { closeSync(fd); }
		const ok=result.status===0 && !result.error && !result.signal;
		checks.push({ ...command, exit:result.status,signal:result.signal,elapsed:Date.now()-start,ok,hash:fingerprint(file) });
		saveJson(join(out,"progress.json"),checks);
		console.log(command.name,ok?"PASS":"FAIL",file);
	}
	const stable=baseline===gateInputs();
	const result=seal({ startedAt,endedAt:new Date().toISOString(),inputs:baseline,stable,checks,ok:stable && checks.every(c=>c.ok) });
	saveJson(join(out,"gates.json"),result);
	return result;
}
export function verifyGates(dir) {
	const result=verifySeal(readJson(join(dir,"gates.json")));
	const commands=gateCommands();
	if (!result.stable || !result.ok || result.inputs!==gateInputs() || result.checks.length!==commands.length) throw Error("Incomplete or stale repository gates");
	for (const [i,cmd] of commands.entries()) {
		const c=result.checks[i];
		if (!c.ok || c.exit!==0 || c.signal || c.name!==cmd.name || c.cmd!==cmd.cmd ||
			JSON.stringify(c.args)!==JSON.stringify(cmd.args) || c.hash!==fingerprint(join(dir,logName(i)))) throw Error("Gate evidence mismatch "+cmd.name);
	}
	return { commands:commands.map(c=>c.name),fingerprint:result.fingerprint };
}
