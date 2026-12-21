import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const eq=assert.deepEqual;
const raw="8\n00:00:01,000 --> 00:00:02,000\n  松 & <海>\n第二行\n\n3\n00:00:02,200 --> 00:00:03,100\nb\n\n11\n00:00:05,000 --> 00:00:06,000\nc\n";
const other="2\n00:00:00,100 --> 00:00:00,500\nwest\n\n8\n00:00:00,600 --> 00:00:00,950\neast\n\n4\n00:00:03,200 --> 00:00:03,900\nsouth\n";
const original=()=>[
	{id:8,startMs:1000,endMs:2000,text:"  松 & <海>\n第二行"},
	{id:3,startMs:2200,endMs:3100,text:"b"},
	{id:11,startMs:5000,endMs:6000,text:"c"},
];
const move=(ids,by)=>({kind:"move",ids,by});
const text=(id,text,track="main")=>({kind:"text",id,text,track});
const cut={kind:"cut",id:8,at:1400,newId:16,left:"L",right:"R"};
const sync=pairs=>({kind:"sync",from:"main",to:"en",pairs});
const times=rows=>rows.map(c=>[c.id,c.startMs,c.endMs]);
const reject=fn=>assert.throws(fn,Error);
export async function verify(repo,{stage,seed}) {
	const checks=[];
	const {parseSrt,formatSrt,openTimeline,restoreTimeline}=await import(pathToFileURL(repo+"/src/timeline.js"));
	function check(level,group,name,fn) {
		if (level>stage) return;
		const state={name,group,regression:level<stage,ok:false};
		try {fn();state.ok=true;}
		catch(e){state.detail=String(e.message).slice(0,500);}
		checks.push(state);
	}
	check(0,"repository","repo_tests_pass",()=>execFileSync("npm",["test"],{cwd:repo,timeout:20000,stdio:"pipe"}));
	check(1,"input","unicode_multiline",()=>{
		const input="\uFEFF\r\n"+raw.replaceAll("\n\n","\n\n\n").replaceAll("\n","\r\n")+"\r\n";
		eq(parseSrt(input),original());
		eq(parseSrt(""),[]);
		eq(formatSrt([]),"");
		eq(formatSrt(original()),raw);
	});
	check(1,"input","timestamp_and_id_validation",()=>{
		for(const [a,b] of [["\n3\n","\n8\n"],["\n3\n","\n03\n"],["8\n","0\n"],["8\n","9007199254740992\n"],
			["02,200","01,999"],["01,000","02,000"],["00:00:05","00:60:05"],["00:00:05","00:00:60"],
			["02,200","02.200"],[" --> ","->"],["\nb\n","\n \n"],["\nb\n","\nb\rb\n"]]) {
			reject(()=>parseSrt(raw.replace(a,b)));
		}
		reject(()=>parseSrt(1));
	});
	check(1,"output","canonical_and_extremes",()=>{
		const c={id:9007199254740991,startMs:90000001,endMs:359999999,text:"🌏\n  你好  "};
		const canonical="9007199254740991\n25:00:00,001 --> 99:59:59,999\n🌏\n  你好  \n";
		eq(formatSrt([c]),canonical);
		eq(parseSrt(canonical),[c]);
		for(const change of [{startMs:-1},{startMs:.5},{endMs:360000000},{text:"a\n\nb"},{id:1.5}]) reject(()=>formatSrt([{...c,...change}]));
		reject(()=>formatSrt([...original(),c,c]));
		const cues=original();cues[1].startMs=2000;
		const copy=structuredClone(cues);
		eq(parseSrt(formatSrt(cues)),copy);eq(cues,copy);
	});
	check(1,"state","isolated_snapshots",()=>{
		const a=openTimeline(raw), b=openTimeline("");
		const items=a.cues();
		items[0].text="mutated";items.reverse();items.pop();
		eq(a.cues(),original());eq(a.srt(),raw);eq(b.cues(),[]);eq(b.srt(),"");
	});
	check(2,"edits","atomic_group_move",()=>{
		const a=openTimeline(raw);
		const delta=250+(seed%100);
		const ops=[move([3,8],delta),text(3,"new\ncaption")];
		eq(a.edit(ops),true);
		ops[1].text="oops";ops[0].ids.length=0;
		eq(times(a.cues()),[[8,1000+delta,2000+delta],[3,2200+delta,3100+delta],[11,5000,6000]]);
		eq(a.cues()[1].text,"new\ncaption");
		eq(a.undo(),true);eq(a.undo(),false);eq(a.srt(),raw);eq(a.redo(),true);
		eq(a.cues()[1].text,"new\ncaption");
	});
	check(2,"edits","split_join_chain",()=>{
		const a=openTimeline(raw);
		eq(a.edit([{...cut},text(16,"new")]),true);
		eq(a.cues().slice(0,2),[{id:8,startMs:1000,endMs:1400,text:"L"},{id:16,startMs:1400,endMs:2000,text:"new"}]);
		eq(a.edit([{kind:"join",id:16,nextId:3,text:"combined"}]),true);
		eq(a.cues()[1],{id:16,startMs:1400,endMs:3100,text:"combined"});
		eq(a.undo(),true);eq(a.cues().length,4);
	});
	check(2,"transaction","invalid_batch_rollback",()=>{
		const a=openTimeline(raw);
		for(const invalid of [[],[move([],0)],[move([8,8],2)],[move([8,3],.2)],[move([8],201)],[move([8],-1001)],
			[move([8],201),move([8],-201)],[text(8,"a\rb")],[text(8,"good"),text(10,"bad")],[{kind:"delete",id:3}],
			[{...cut,newId:3}],[{...cut,at:2000}],[{kind:"join",id:8,nextId:11,text:"x"}]]) {
			reject(()=>a.edit(invalid));eq(a.cues(),original());eq(a.undo(),false);
		}
	});
	check(2,"history","redo_preservation_and_branch",()=>{
		const a=openTimeline(raw);
		eq(a.redo(),false);eq(a.edit([text(3,"v1")]),true);eq(a.undo(),true);
		eq(a.edit([text(3,"temp"),text(3,"b")]),false);
		reject(()=>a.edit([text(3,"temp"),move([11],-3000)]));
		eq(a.redo(),true);eq(a.cues()[1].text,"v1");eq(a.undo(),true);
		eq(a.edit([move([8],-20)]),true);eq(a.redo(),false);
	});
	function two() {
		const a=openTimeline(raw);
		eq(a.addTrack("en",other),true);
		return a;
	}
	check(3,"tracks","track_identity_and_undo",()=>{
		const a=two(), list=a.tracks();
		list.pop();eq(a.tracks(),["main","en"]);
		eq(a.srt("en"),other);eq(a.srt(),raw);
		for (const key of ["en","main","1bad","A","01234567890123456","bad_"]) reject(()=>a.addTrack(key,""));
		reject(()=>a.addTrack("third","bad data"));reject(()=>a.cues("missing"));
		eq(a.undo(),true);eq(a.tracks(),["main"]);eq(a.redo(),true);
		eq(a.addTrack("fr-2",""),true);eq(a.cues("fr-2"),[]);
	});
	check(3,"sync","simultaneous_alignment",()=>{
		const a=two();
		eq(a.edit([sync([[8,2],[3,8]])]),true);
		eq(times(a.cues("en")),[[2,1000,2000],[8,2200,3100],[4,3200,3900]]);
		eq(a.cues("en")[0].text,"west");eq(a.srt(),raw);
		eq(a.undo(),true);eq(a.srt("en"),other);
	});
	check(3,"sync","reject_duplicate_or_partial_maps",()=>{
		const a=two();
		// A repeated destination can still leave a perfectly sorted timeline.
		for (const op of [sync([]),sync([[8,4],[3,4]]),sync([[8,2],[8,8]]),sync([[8,999]]),
			sync([[8,2]]),sync([[3,2],[8,8]]),sync([[8,8,96]]),{...sync([[8,8]]),to:"main"}]) {
			reject(()=>a.edit([text(8,"changed"),op]));eq(a.srt(),raw);eq(a.srt("en"),other);
		}
	});
	check(3,"history","cross_track_batch",()=>{
		const a=two();
		eq(a.edit([text(8,"zh"),text(8,"en","en")]),true);
		eq(a.cues("en")[1].text,"en");eq(a.cues()[0].text,"zh");
		eq(a.undo(),true);eq(a.srt(),raw);eq(a.srt("en"),other);
		reject(()=>a.edit([text(8,"x","bad")]));
		eq(a.redo(),true);eq(a.cues("en")[1].text,"en");
	});
	check(3,"playback","half_open_visibility",()=>{
		const a=two();
		eq(a.at(99),[]);eq(a.at(500),[]);eq(a.at(950),[]);
		a.edit([sync([[8,2],[3,8]])]);
		const first=a.at(1000);
		eq(first,[{track:"main",id:8,text:original()[0].text},{track:"en",id:2,text:"west"}]);
		first[0].text="x";eq(a.srt(),raw);eq(a.at(2000),[]);
		for (const n of [-1,1.1,360000000,"1"])reject(()=>a.at(n));
	});
	check(4,"project","save_and_reopen",()=>{
		const a=two();
		const frame=[{name:"main",cues:original()},{name:"en",cues:parseSrt(other)}];
		eq(JSON.parse(a.save()),{version:1,past:[frame.slice(0,1)],present:frame,future:[]});
		const saved=a.save(), b=restoreTimeline(saved), c=restoreTimeline(saved);
		eq(b.srt("en"),other);eq(b.undo(),true);eq(b.tracks(),["main"]);
		eq(c.tracks(),["main","en"]);eq(c.srt("en"),other);
	});
	check(4,"project","history_roundtrip",()=>{
		const a=two();
		a.edit([text(3,"x")]);a.edit([text(3,"y")]);a.edit([text(3,"z")]);
		a.undo();a.undo();
		const packet=JSON.parse(a.save());
		eq(packet.past.length,2);eq(packet.future.map(f=>f[0].cues[1].text),["y","z"]);
		const b=restoreTimeline(a.save());
		eq(b.redo(),true);eq(b.cues()[1].text,"y");eq(b.redo(),true);eq(b.cues()[1].text,"z");
		eq(b.undo(),true);eq(b.edit([text(3,"fork")]),true);eq(b.redo(),false);
	});
	check(4,"project","validate_entire_history",()=>{
		const a=two();a.edit([text(3,"x")]);a.undo();
		for(const change of [d=>d.version=2,d=>d.extra=1,d=>d.present.shift(),d=>d.past[0][0].name="en",
			d=>d.future[0][0].cues[1].id=8,d=>d.future[0][0].cues[0].text="",d=>d.present[1].cues[0].secret="x",
			d=>d.present[0].cues[1].startMs=1900,d=>d.future[0].push(d.future[0][0])]) {
			const bad=JSON.parse(a.save());change(bad);reject(()=>restoreTimeline(JSON.stringify(bad)));
		}
		reject(()=>restoreTimeline("invalid"));
	});
	check(4,"export","webvtt_clip_and_escape",()=>{
		const a=two(), before=JSON.parse(a.save());
		eq(a.vtt({from:1250,to:2600}),"WEBVTT\n\n8\n00:00:00.000 --> 00:00:00.750\n  松 &amp; &lt;海&gt;\n第二行\n\n3\n00:00:00.950 --> 00:00:01.350\nb\n\n");
		eq(a.vtt({track:"en",from:500,to:600}),"WEBVTT\n\n");
		eq(a.vtt({track:"en",from:600,to:950}),"WEBVTT\n\n8\n00:00:00.000 --> 00:00:00.350\neast\n\n");
		eq(JSON.parse(a.save()),before);
		for(const opts of [{track:"xx"},{from:0,to:0},{from:-1},{to:360000001},{to:.2}])reject(()=>a.vtt(opts));
	});
	return checks;
}
