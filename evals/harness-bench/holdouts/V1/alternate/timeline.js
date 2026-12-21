import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
export function covers({startMs,endMs},ms) { return startMs<=ms && ms<endMs; }
const span=100*60*60*1000;
const int=(n,min=0,max=span-1)=>assert.ok(Number.isSafeInteger(n) && n>=min && n<=max);
function shape(x,...expected) {
	assert.equal(typeof x,"object");
	assert.ok(x!==null && !Array.isArray(x));
	assert.deepEqual(Object.keys(x).sort(),expected.sort());
}
function clock(n,sep=",") {
	const line=String(Math.floor(n/3600000)).padStart(2,"0")+new Date(n).toISOString().slice(13,23).replace(".",sep);
	return line;
}
function readClock(s) {
	assert.match(s,/^[0-9]{2}:[0-5][0-9]:[0-5][0-9],[0-9]{3}$/);
	return +s.slice(0,2)*3600000 + +s.slice(3,5)*60000 + +s.slice(6,8)*1000 + +s.slice(-3);
}
export function formatSrt(cues) {
	assert.ok(Array.isArray(cues));
	let last=0, result="";
	const ids=new Set();
	for(const cue of cues) {
		shape(cue,"id","text","startMs","endMs");
		int(cue.id,1,Number.MAX_SAFE_INTEGER);
		assert.ok(!ids.has(cue.id)); ids.add(cue.id);
		int(cue.startMs,last); int(cue.endMs,cue.startMs+1); last=cue.endMs;
		assert.equal(typeof cue.text,"string");
		assert.ok(!cue.text.includes("\r") && !cue.text.split("\n").some(x=>x.trim()===""));
		if(result) result+="\n";
		result+=[cue.id,clock(cue.startMs)+" --> "+clock(cue.endMs),cue.text,""].join("\n");
	}
	return result;
}
export function parseSrt(raw) {
	assert.equal(typeof raw,"string");
	const lines=raw.replace(/^\uFEFF/,"").split(/\r?\n/);
	const cues=[];
	let i=0;
	while(i<lines.length) {
		if(lines[i]==="") { i++; continue; }
		const key=lines[i++];
		assert.match(key,/^[1-9]\d*$/);
		const times=lines[i++].split(" --> ");
		assert.equal(times.length,2);
		const start=i;
		while(i<lines.length && lines[i]!=="") i++;
		cues.push({id:+key,startMs:readClock(times[0]),endMs:readClock(times[1]),text:lines.slice(start,i).join("\n")});
	}
	formatSrt(cues);
	return cues;
}
function fromFrame(frame) {
	assert.ok(Array.isArray(frame) && frame[0]?.name==="main");
	const state=new Map();
	for(const entry of frame) {
		shape(entry,"name","cues");
		assert.match(entry.name,/^[a-z][a-z0-9-]{0,15}$/);
		assert.ok(!state.has(entry.name));
		formatSrt(entry.cues);
		state.set(entry.name,entry.cues);
	}
	return state;
}
const frame=state=>Array.from(state,([name,cues])=>({name,cues}));
const get=(state,track="main")=>{assert.ok(state.has(track));return state.get(track);};
// @from 2
function update(state,op) {
	const {kind}=op;
// @end
// @from 3
	if(kind==="sync") {
		assert.ok(op.from && op.to && op.from!==op.to && Array.isArray(op.pairs) && op.pairs.length);
		const source=get(state,op.from), target=get(state,op.to);
		const used=new Set(), sync=new Map();
		for(const p of op.pairs) {
			assert.ok(Array.isArray(p) && p.length===2);
			const [a,b]=p;
			assert.ok(!used.has(a) && !sync.has(b));
			const cue=source.find(c=>c.id===a);
			assert.ok(cue && target.some(c=>c.id===b));
			used.add(a);
			sync.set(b,{startMs:cue.startMs,endMs:cue.endMs});
		}
		state.set(op.to,target.map(c=>({...c,...sync.get(c.id)})));
		return;
	}
// @end
// @from 2
	const name=op.track===undefined?"main":op.track;
	const cues=get(state,name);
	if(kind==="move") {
		assert.ok(Array.isArray(op.ids) && op.ids.length && Number.isSafeInteger(op.by));
		const requested=new Set(op.ids);
		assert.equal(requested.size,op.ids.length);
		state.set(name,cues.map(c=>requested.delete(c.id)?{...c,startMs:c.startMs+op.by,endMs:c.endMs+op.by}:c));
		assert.equal(requested.size,0);
		return;
	}
	const i=cues.findIndex(c=>c.id===op.id);
	assert.ok(i>=0);
	const a=cues[i], b=cues[i+1];
	let middle;
	switch(kind) {
		case "text": middle=[{...a,text:op.text}]; break;
		case "cut": middle=[{...a,text:op.left,endMs:op.at},{...a,id:op.newId,startMs:op.at,text:op.right}]; break;
		case "join":
			assert.ok(b && op.nextId===b.id);
			middle=[{...a,endMs:b.endMs,text:op.text}]; break;
		default: throw Error("Unsupported edit");
	}
	state.set(name,[...cues.slice(0,i),...middle,...cues.slice(i+(kind==="join"?2:1))]);
}
// @end
export function openTimeline(raw) {
	return timeline([new Map([["main",parseSrt(raw)]])],0);
}
function timeline(versions,position) {
	const current=()=>versions[position];
// @from 2
	const push=next=>{
		if(isDeepStrictEqual(current(),next)) return false;
		versions.splice(position+1,Infinity,next);
		position++;
		return true;
	};
// @end
	return {
		cues:track=>get(current(),track).map(c=>({...c})),
		srt:track=>formatSrt(get(current(),track)),
// @from 2
		edit(ops) {
			assert.ok(Array.isArray(ops) && ops.length);
			const next=new Map(current());
			for(const op of ops) {
				update(next,op);
				for(const entries of next.values()) formatSrt(entries);
			}
			return push(next);
		},
		undo() { if(position===0) return false; position--; return true; },
		redo() { if(position===versions.length-1) return false; position++; return true; },
// @end
// @from 3
		tracks:()=>[...current().keys()],
		addTrack(name,raw) {
			assert.match(name,/^[a-z][a-z0-9-]{0,15}$/);
			assert.ok(!current().has(name));
			return push(new Map(current()).set(name,parseSrt(raw)));
		},
		at(ms) {
			int(ms);
			const playing=[];
			for(const [track,cues] of current()){
				const cue=cues.find(c=>covers(c,ms));
				if(cue) playing.push({track,id:cue.id,text:cue.text});
			}
			return playing;
		},
// @end
// @from 4
		save() {
			const frames=versions.map(frame);
			return JSON.stringify({version:1,past:frames.slice(0,position),present:frames[position],future:frames.slice(position+1)});
		},
		vtt({track="main",from=0,to=span}={}) {
			int(from); int(to,from+1,span);
			const entities={"&":"&amp;","<":"&lt;",">":"&gt;"};
			const blocks=["WEBVTT"];
			for(const {id,text,startMs,endMs} of get(current(),track)) {
				if(endMs<=from || startMs>=to) continue;
				const a=clock(Math.max(startMs-from,0),"."),b=clock(Math.min(endMs,to)-from,".");
				blocks.push([id,a+" --> "+b,text.replace(/[&<>]/g,c=>entities[c])].join("\n"));
			}
			return blocks.join("\n\n")+"\n\n";
		},
// @end
	};
}
// @from 4
export function restoreTimeline(raw) {
	assert.equal(typeof raw,"string");
	const data=JSON.parse(raw);
	shape(data,"version","past","present","future");
	assert.ok(data.version===1 && Array.isArray(data.past) && Array.isArray(data.future));
	return timeline([...data.past,data.present,...data.future].map(fromFrame),data.past.length);
}
// @end
