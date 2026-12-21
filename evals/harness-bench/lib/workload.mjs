// Runs only in a throwaway scoring container. Do not time repository tests,
// interpreter startup or dependency installation against a public API workload.
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
const [task,level,load="40"]=process.argv.slice(2);
const folder=()=>mkdtempSync("/tmp/workload-");
async function prepare() {
	if (task==="C1") {
		const {openLibrary}=await import("/work/src/library.js");
		const input=folder();
		const files=Array.from({length:60},(_,i)=>{
			const path=join(input,"image-"+i+".bin");
			writeFileSync(path,Buffer.alloc(4096,i));
			return path;
		});
		return async()=>{
			const library=await openLibrary(folder());
			try {
				const ids=[];
				for (const path of files) ids.push((await library.importFile(path,{tags:["local","review"]})).id);
				for (const id of ids) {
					await library.setTags(id,["local","archive"]);
					assert.equal((await library.read(id)).length,4096);
				}
				for(let i=0;i<25;i++)assert.equal((await library.list({tags:["archive"]})).length,60);
			} finally {await library.close();}
		};
	}
	if (task==="C2") {
		const {openCalendar}=await import("/work/src/schedule.js");
		const weekly=Object.fromEntries(Array.from({length:7},(_,i)=>[String(i+1),[["08:00","18:00"]]]));
		const from=Date.UTC(2025,9,31),to=from+5*86400000;
		return async()=>{
			const c=await openCalendar({directory:folder(),staff:[{id:"one",zone:"America/New_York",weekly}]});
			try {
				for(let i=0;i<8;i++){
					const slots=await c.slots({staffId:"one",from,to,duration:30,zone:"Asia/Shanghai"});
					assert.ok(slots.length);
					const booking=await c.book({staffId:"one",customer:"A",start:slots[0].start,duration:30,key:String(i)});
					await c.cancel(booking.id);
				}
			} finally {await c.close();}
		};
	}
	if (task==="C3") {
		const {open}=await import("/work/src/server.js");
		const stage=Number(level), count=Number(load);
		assert.ok(count===40 || count===80);
		return async()=>{
			const options={directory:folder(),now:()=>1700000000000};
			if(stage>1) options.send=async()=>new Response("",{status:200});
			const s=await open(options);
			async function request(path,body,expected=200) {
				const response=await fetch(s.url+path,{method:body?"POST":"GET",headers:{"content-type":"application/json"},
					...(body && {body:JSON.stringify(body)}),signal:AbortSignal.timeout(4000)});
				assert.equal(response.status,expected);
				return response.json();
			}
			try {
				const topic="sample.test";
				await request("/subscriptions",{topic,url:"http://127.0.0.1:39245/receive",secret:"sample-key"},201);
				for(let i=0;i<count;i++)await request("/events",{topic,data:{n:i}},201);
				for(let i=0;i<12;i++)assert.equal((await request("/events?topic=sample.test")).length,count);
				if(stage>1)assert.equal((await request("/drain",{})).processed,count);
				if(stage>2)assert.equal((await request("/dead")).length,0);
				if(stage>3)assert.equal((await request("/metrics")).events,count);
			} finally {await s.close();}
		};
	}
	throw Error("Unknown benchmark");
}
try {
	const work=await prepare();
	const samples=[];
	const batches=task==="C3"?2:4;
	// All repetitions start with a fresh data directory. Discard the first
	// sample to remove import, lazy initialization and connection warm-up.
	for(let i=0;i<4;i++) {
		const start=performance.now();
		for(let repeat=0;repeat<batches;repeat++)await work();
		if(i>0)samples.push(performance.now()-start);
	}
	process.stdout.write("\nWORKLOAD "+JSON.stringify(samples)+"\n",()=>process.exit(0));
} catch {
	process.exitCode=1;
}
