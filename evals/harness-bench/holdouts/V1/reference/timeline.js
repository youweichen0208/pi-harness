export const covers = (cue, ms) => cue.startMs <= ms && ms < cue.endMs;
const limit = 360000000;
function keys(obj,fields) {
	const required=fields.split(" ");
	return obj && typeof obj==="object" && !Array.isArray(obj) && Object.keys(obj).length===required.length &&
		required.every(name=>Object.hasOwn(obj,name));
}
function requireValue(ok) { if(!ok) throw new RangeError("Invalid subtitle"); }
const positive = id => Number.isSafeInteger(id) && id>0;
const validTime = ms => Number.isInteger(ms) && ms>=0 && ms<limit;
const validText = s=>typeof s==="string" && !s.includes("\r") && s.split("\n").every(line=>line.trim().length);
function validate(cues) {
	requireValue(Array.isArray(cues));
	const ids=new Set();
	let end=0;
	for(const cue of cues) {
		requireValue(keys(cue,"endMs id startMs text"));
		const {id,startMs,endMs,text}=cue;
		requireValue(positive(id) && !ids.has(id) && validTime(startMs) && validTime(endMs) && validText(text));
		requireValue(startMs>=end && endMs>startMs);
		ids.add(id);
		end=endMs;
	}
	return cues;
}
function time(value) {
	requireValue(/^\d{2}:[0-5]\d:[0-5]\d,\d{3}$/.test(value));
	const [h,m,s,ms]=value.split(/[:,]/).map(Number);
	return ((h*60+m)*60+s)*1000+ms;
}
function stamp(value,mark=",") {
	const pad=x=>String(Math.floor(x)).padStart(2,"0");
	return [pad(value/3600000),pad(value/60000%60),pad(value/1000%60)].join(":")+mark+String(value%1000).padStart(3,"0");
}
export function parseSrt(raw) {
	requireValue(typeof raw==="string");
	const input=raw.replace(/^\uFEFF/,"").replaceAll("\r\n","\n").replace(/^\n+|\n+$/g,"");
	requireValue(!input.includes("\r"));
	if(!input) return [];
	return validate(input.split(/\n{2,}/).map(chunk=>{
		const [label,timing,...lines]=chunk.split("\n");
		requireValue(/^[1-9]\d*$/.test(label));
		const pair=timing?.split(" --> ");
		requireValue(pair?.length===2);
		return {id:Number(label),startMs:time(pair[0]),endMs:time(pair[1]),text:lines.join("\n")};
	}));
}
export function formatSrt(cues) {
	return validate(cues).map(c=>c.id+"\n"+stamp(c.startMs)+" --> "+stamp(c.endMs)+"\n"+c.text+"\n").join("\n");
}
const named = name=>typeof name==="string" && /^[a-z][a-z0-9-]{0,15}$/.test(name);
function validateFrame(frame) {
	requireValue(Array.isArray(frame) && frame[0]?.name==="main");
	const names=new Set();
	for(const track of frame) {
		requireValue(keys(track,"cues name") && named(track.name) && !names.has(track.name));
		names.add(track.name);
		validate(track.cues);
	}
}
function trackFor(frame,name="main") {
	const track=frame.find(t=>t.name===name);
	requireValue(track);
	return track.cues;
}
// @from 2
function lookup(cues,id) {
	const cue=cues.find(c=>c.id===id);
	requireValue(cue);
	return cue;
}
function apply(frame,op) {
	requireValue(op && typeof op==="object");
// @end
// @from 3
	if(op.kind==="sync") {
		const {from,to,pairs}=op;
		requireValue(named(from) && named(to) && from!==to && Array.isArray(pairs) && pairs.length);
		const src=new Set(), dest=new Set();
		for(const pair of pairs) {
			requireValue(Array.isArray(pair) && pair.length===2 && !src.has(pair[0]) && !dest.has(pair[1]));
			const {startMs,endMs}=lookup(trackFor(frame,from),pair[0]);
			Object.assign(lookup(trackFor(frame,to),pair[1]),{startMs,endMs});
			src.add(pair[0]); dest.add(pair[1]);
		}
		return;
	}
// @end
// @from 2
	const cues=trackFor(frame,op.track);
	if(op.kind==="move") {
		requireValue(Array.isArray(op.ids) && op.ids.length && new Set(op.ids).size===op.ids.length && Number.isInteger(op.by));
		for(const id of op.ids) {
			const c=lookup(cues,id);
			c.startMs+=op.by;
			c.endMs+=op.by;
		}
		return;
	}
	const c=lookup(cues,op.id), i=cues.indexOf(c);
	if(op.kind==="text") c.text=op.text;
	else if(op.kind==="cut") {
		cues.splice(i,1,{...c,endMs:op.at,text:op.left},{id:op.newId,startMs:op.at,endMs:c.endMs,text:op.right});
	} else if(op.kind==="join") {
		requireValue(cues[i+1] && cues[i+1].id===op.nextId);
		cues.splice(i,2,{...c,endMs:cues[i+1].endMs,text:op.text});
	} else throw Error("Unknown command");
}
// @end
export function openTimeline(raw) {
	return editor([{name:"main",cues:parseSrt(raw)}]);
}
function editor(present,past=[],future=[]) {
// @from 2
	function commit(next) {
		validateFrame(next);
		if(formatFrame(next)===formatFrame(present)) return false;
		past.push(present);
		present=next;
		future.length=0;
		return true;
	}
	const formatFrame=frame=>JSON.stringify(frame.map(t=>[t.name,formatSrt(t.cues)]));
// @end
	return {
		cues:name=>structuredClone(trackFor(present,name)),
		srt:name=>formatSrt(trackFor(present,name)),
// @from 2
		edit(ops) {
			requireValue(Array.isArray(ops) && ops.length>0);
			const next=structuredClone(present);
			for(const op of ops) {
				apply(next,op);
				validateFrame(next);
			}
			return commit(next);
		},
		undo() {
			if(!past.length) return false;
			future.unshift(present);
			present=past.pop();
			return true;
		},
		redo() {
			if(!future.length) return false;
			past.push(present);
			present=future.shift();
			return true;
		},
// @end
// @from 3
		tracks:()=>present.map(t=>t.name),
		addTrack(name,raw) { return commit([...present,{name,cues:parseSrt(raw)}]); },
		at(ms) {
			requireValue(validTime(ms));
			return present.flatMap(t=>t.cues.filter(c=>covers(c,ms)).map(c=>({track:t.name,id:c.id,text:c.text})));
		},
// @end
// @from 4
		save:()=>JSON.stringify({version:1,past,present,future}),
		vtt({track,from=0,to=limit}={}) {
			requireValue(validTime(from) && Number.isInteger(to) && from<to && to<=limit);
			let out="WEBVTT\n\n";
			for(const c of trackFor(present,track)) {
				const start=Math.max(c.startMs,from), end=Math.min(c.endMs,to);
				if(start>=end) continue;
				const body=c.text.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
				out+=c.id+"\n"+stamp(start-from,".")+" --> "+stamp(end-from,".")+"\n"+body+"\n\n";
			}
			return out;
		},
// @end
	};
}
// @from 4
export function restoreTimeline(raw) {
	requireValue(typeof raw==="string");
	const doc=JSON.parse(raw);
	requireValue(keys(doc,"future past present version") && doc.version===1 && Array.isArray(doc.past) && Array.isArray(doc.future));
	for(const snapshot of [...doc.past,doc.present,...doc.future]) validateFrame(snapshot);
	return editor(doc.present,doc.past,doc.future);
}
// @end
