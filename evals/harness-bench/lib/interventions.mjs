import { solution } from "./catalog.mjs";
import { sendAnthropicSse, toolUse } from "./dry-run-model.mjs";

const text = text => ({ type:"text", text });
const done = () => [text("**DONE.**")];
const bash = command => toolUse("bash", {command});
function results(payload) {
	return payload.messages.flatMap(m=>Array.isArray(m.content)?m.content:[])
		.filter(c=>c.type==="tool_result" && !c.is_error)
		.flatMap(c=>{
			const content=typeof c.content==="string"?c.content:c.content[0]?.text;
			try { return [JSON.parse(content)]; } catch { return []; }
		});
}
function mergeCommand(payload) {
	const teams=results(payload).find(r=>Array.isArray(r) && r.length===3 && r.every(c=>c.worktree?.changed));
	if(!teams) throw Error("Missing offline child worktrees");
	const commands=[];
	for(const {worktree:{branch,path}} of teams) {
		if(!/^pi-subagent\/[a-zA-Z0-9_-]+$/.test(branch) || !/^\/tmp\/bench\/[a-zA-Z0-9_/-]+$/.test(path)) throw Error("Unexpected offline worktree");
		commands.push("git merge --no-edit "+branch,"git worktree remove "+path,"git branch -d "+branch);
	}
	return bash(commands.join(" && "));
}
function isolation(a,write) {
	const names=["input","stock","report"];
	let step=0;
	return payload=>{
		// A shared-directory child with an explicit ACL has no [Isolated
		// worktree] prefix. Use the task we just issued, not its tool schema.
		const first=JSON.stringify(payload.messages[0]);
		const job=names.find(n=>first.includes("OFFLINE_MODULE_"+n));
		if(job) return payload.messages.length===1?[write("src/"+job+".js")]:[text("Module complete.")];
		if(step++===0) return [toolUse("task",{
			tools:["read","write","edit"],...(a.childIsolation==="worktree" && {isolation:"worktree"}),
			tasks:names.map(name=>({name,task:"OFFLINE_MODULE_"+name})),
		})];
		if(step===2) return [
			...(a.childIsolation==="worktree"?[mergeCommand(payload)]:[]),
			write("src/index.js"),write("src/order.js"),
		];
		if(step===3) return [bash("npm test")];
		return done();
	};
}
function service(a,all) {
	const server="PORT=9067 DB_PATH=:memory: node src/server.js";
	const health="node --input-type=module -e 'for(let n=0;n<80;n++){try{const res=await fetch(\"http://127.0.0.1:9067/health\");if((await res.json()).ok){console.log(\"verified task-hub\");process.exit(0)}}catch{} await new Promise(r=>setTimeout(r,50))}process.exit(1)'";
	let step=0;
	return payload=>{
		if(step++===0) return all();
		if(a.arm==="H110") return step===2?[bash(server+" & pid=$!; trap 'kill $pid; wait $pid' EXIT; "+health)]:done();
		if(step===2) return [toolUse("bash_task",{label:"Check task-hub",command:server})];
		if(step===3) return [bash(health)];
		if(step===4) {
			const job=results(payload).find(r=>r?.type==="bash_task" && r.id);
			if(!job) throw Error("Missing offline service job");
			return [toolUse("task_cancel",{id:job.id})];
		}
		return done();
	};
}

/** Only the host-side offline relay sees this script or the reference files. */
export function scriptedTask(spec,a) {
	const files=solution(spec);
	const write=path=>toolUse("write",{path,content:files.get(path)});
	const all=()=>Array.from(files.keys(),write);
	const treatment=a.topic==="isolation"?isolation(a,write):a.topic==="background"?service(a,all):null;
	let wrote=false,planned=false,reviewed=false;
	return (payload,res,{meta})=>{
		const send=blocks=>sendAnthropicSse(res,payload.model,blocks);
		if(meta.summaryRequest) return send([text("Planning is complete. Implement the requested modules and verify them.")]);
		if(treatment) return send(treatment(payload));
		if(a.topic==="strategy" && !reviewed) {
			reviewed=true;
			// Give all four offline strategy cells the same long review. Pi
			// refuses to compact histories below keepRecentTokens. No change to
			// real model settings, prompts or outputs.
			const review="Review ledger contracts, rounding, import validation, postings and persistence. ";
			return send([text(review.repeat(1250)),toolUse("read",{path:"src/money.js"})]);
		}
		if(payload.tools?.some(t=>t.name==="submit_plan")) {
			if(planned) return send([text("Waiting for approval.")]);
			planned=true;
			return send([toolUse("submit_plan",{title:"Implement",text:"Implement the requested changes and verify them."})]);
		}
		if(wrote) return send(done());
		wrote=true;
		return send(all());
	};
}
