import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { normalizeUsage } from "../../../server/pi/usage-semantics.ts";
import { readTrace } from "./trace.mjs";

function coalesce(intervals) {
	const rows=intervals.filter(([a,b])=>Number.isFinite(a) && b>a).map(v=>v.slice()).sort((a,b)=>a[0]-b[0]);
	const out=[];
	for (const [a,b] of rows) {
		if (!out.length || out.at(-1)[1]<a) out.push([a,b]);
		else out.at(-1)[1]=Math.max(out.at(-1)[1],b);
	}
	return out;
}
export function timeOverlap(left,right) {
	const a=coalesce(left),b=coalesce(right);
	let i=0,j=0,total=0;
	while(i<a.length && j<b.length) {
		total+=Math.max(0,Math.min(a[i][1],b[j][1])-Math.max(a[i][0],b[j][0]));
		if(a[i][1]<b[j][1]) i++;
		else j++;
	}
	return total;
}
const at=e=>Date.parse(e.ts??e.timestamp);
const files=p=>existsSync(p)?readdirSync(p,{recursive:true}).filter(n=>n.endsWith(".jsonl")).map(n=>join(p,n)):[];
function fileActivity(path,range,events) {
	const calls=[];
	const reads=new Map(),edits=new Map();
	const parent=files(join(path,"sessions"));
	if(!parent.length && existsSync(join(path,"session.jsonl"))) parent.push(join(path,"session.jsonl"));
	for(const [kind,logs] of [["parent",parent],["child",files(join(path,"subagents"))]]) for(const log of logs) {
		const actor=kind==="parent"?kind:log;
		for(const e of readTrace(log)) {
			const when=Date.parse(e.timestamp);

			const message=e.message;
			if(message?.role!=="assistant" || !Array.isArray(message.content)) continue;
			for(const tool of message.content) {
				if(tool.type!=="toolCall") continue;
				if(kind==="parent") calls.push(tool);
				if(when<range[0] || when>range[1] || !["read","edit","write"].includes(tool.name)) continue;
				const file=tool.arguments?.path;
				if(typeof file!=="string") continue;
				const key=file.replace(/^(?:\/work\/|\.\/)/,"");
				const map=tool.name==="read"?reads:edits;
				if(!map.has(key)) map.set(key,new Set());
				map.get(key).add(actor);
			}
		}
	}
	const repeated=map=>[...map.values()].filter(actors=>actors.size>1).length;
	const process=processEvidence(events,calls);
	return {repeatedReads:repeated(reads),repeatedWrites:repeated(edits),process,
		backgroundCommands:process.backgroundStarts, jobPolls:process.polls};
}
function patchCounts(path) {
	const file=join(path,"changes.patch");
	if(!existsSync(file)) return {};
	const lines=readFileSync(file,"utf8").split("\n");
	const additions=lines.filter(s=>s.startsWith("+") && !s.startsWith("+++"));
	const removals=lines.filter(s=>s.startsWith("-") && !s.startsWith("---"));
	const branches=xs=>xs.reduce((n,s)=>n+(s.match(/\b(?:if|elif|case|for|while|catch|except)\b|&&|\|\|/g)??[]).length,0);
	const normalized=additions.map(s=>s.slice(1).trim()).filter(s=>s.length>=24);
	return {linesAdded:additions.length,linesRemoved:removals.length,branchDelta:branches(additions)-branches(removals),
		repeatedLongLines:normalized.length-new Set(normalized).size};
}
export function stageMetrics(events,semantics="standard",path) {
	const value={parentTokens:0,childTokens:0,planningTokens:0,summaryTokens:0,cacheWarmTokens:0,planningMs:0,
		taskContexts:null,taskContextCacheRead:0,taskContextPrompt:0,
		ask:0,questions:0,continuations:0,plans:0,workflowApprovals:0,jobPolls:0,backgroundCommands:0,
		shell:0,subagentCalls:0,jobFailures:0,childFailures:0,diagnostics:0};
	const pending=new Map(),windows=[],agents=[],upstream=[],parent=[],planning=[];
	let planningStart=null,last=0;
	for(const e of events) {
		const t=at(e);
		if(Number.isFinite(t)) last=t;
		if(e.type==="llm_response") {
			const usage=e.usage?normalizeUsage(e.usage,semantics):null;
			const tokens=usage?.totalTokens??0;
			if(typeof e.taskContext==="boolean") value.taskContexts??=0;
			if(e.taskContext) {
				value.taskContexts++;
				value.taskContextCacheRead+=usage?.cacheRead??0;
				value.taskContextPrompt+=usage?.promptTokens??0;
			}
			const span=[e.upstreamAt,e.endedAt];
			upstream.push(span);
			if(e.actorHint==="subagent") {value.childTokens+=tokens;agents.push(span);}
			else {value.parentTokens+=tokens;parent.push(span);}
			if(e.actorHint==="parent-plan") {
				value.planningTokens+=tokens;
				planningStart??=span[0];
			}
			if(e.actorHint==="cache-warm") value.cacheWarmTokens+=tokens;
			if(e.summaryRequest) value.summaryTokens+=tokens;
		}
		if(e.type==="plan_proposal" && e.decision==="accept") planningStart??=t;
		if(e.type==="plan_submitted") {
			if (planningStart!=null) planning.push([planningStart,t]);
			planningStart=null;
			value.plans++;
		}
		if(e.type==="plan_approved") value.workflowApprovals++;
		if(e.type==="ask_answered") value.ask++;
		if(e.type==="interaction" && e.kind==="question") value.questions++;
		if(e.type==="interaction" && e.kind==="continue") value.continuations++;
		if(e.type==="worktree_diagnostic") value.diagnostics++;
		if(e.type==="subagent_status" && ["failed","interrupted"].includes(e.status)) value.childFailures++;
		if(e.type==="tool_end") {
			if(["task_output","task_status","task_wait"].includes(e.toolName)) value.jobPolls++;
			if(e.toolName==="bash_task") value.backgroundCommands++;
			if(e.toolName==="bash") value.shell++;
			if(e.toolName==="task") value.subagentCalls++;
		}
		if(e.type==="job_status") {
			if(e.status==="running") pending.set(e.id,t);
			else {
				windows.push([pending.get(e.id)??t-e.durationMs,t]);
				pending.delete(e.id);
				if(e.status==="failed") value.jobFailures++;
			}
		}
	}
	for(const since of pending.values()) windows.push([since,last]);
	if(planningStart!=null) planning.push([planningStart,last]);
	value.planningMs=coalesce(planning).reduce((n,[a,b])=>n+b-a,0);
	value.backgroundOverlapMs=timeOverlap(windows,upstream);
	value.childOverlapMs=timeOverlap(agents,parent);
	if(path) Object.assign(value,fileActivity(path,[at(events[0]??{}),last],events),patchCounts(path));
	return value;
}

// Match calls to completed tool events in this stage. The archived session
// may contain previous stages and duplicate history after a plan handoff.
export function processEvidence(events,calls) {
	const byId=new Map(calls.map(call=>[call.id,call.arguments??{}]));
	const completed=new Set(), jobs=new Set(), children=new Set();
	const tests=[], edits=[];
	let polls=0, planEntered=false, backgroundStarts=0;
	for (const [i,e] of events.entries()) {
		if (e.type==="llm_response" && e.actorHint==="parent-plan" || e.type==="plan_submitted") planEntered=true;
		if (e.type==="job_status" && e.id) jobs.add(e.id);
		if (e.type==="subagent_status" && e.id) children.add(e.id);
		if (e.type!=="tool_end" || !e.toolCallId || completed.has(e.toolCallId)) continue;
		completed.add(e.toolCallId);
		const args=byId.get(e.toolCallId)??{}, name=e.toolName;
		const action=name==="bash_task" ? args.action??"start" : name?.startsWith("task_") ? name.slice(5) : null;
		if (["status","wait","output"].includes(action)) polls++;
		if (action==="start" && !e.isError) backgroundStarts++;
		if (!e.isError && (name==="edit" || name==="write")) edits.push(i);
		if ((name==="bash" || action==="start") && typeof args.command==="string") {
			if (/\b(?:npm\s+(?:run\s+)?(?:test|t)\b|node\s+--test\b|pnpm\s+test\b|pytest\b)/.test(args.command)) {
				tests.push({i,success:name==="bash" && !e.isError});
			}
			if (!e.isError && /(?:\b(?:sed\s+-i|tee|apply_patch|patch|touch|mv|cp)\b|\b(?:writeFile(?:Sync)?|write_text|write_bytes)\s*\(|(?:^|\s)>{1,2}\s*(?:\.\/)?(?:src|tests?)\/)/m.test(args.command)) edits.push(i);
		}
	}
	const after=edits.length?tests.filter(t=>t.i>edits.at(-1)):null;
	return { selfTests:tests.length, testsAfterEdit:after && after.length>0, passedShellAfterEdit:after && after.some(t=>t.success),
		planEntered, childrenStarted:children.size, jobStarts:jobs.size, backgroundStarts, polls };
}
