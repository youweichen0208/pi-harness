import http from "node:http";
import { text } from "node:stream/consumers";
import { mkdirSync, readFileSync, existsSync, writeFileSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { EventEmitter } from "node:events";

export const healthy = () => ({ok:true});
function valid(n) { return Number.isSafeInteger(n) && n>=0; }
function init(home) {
	mkdirSync(home,{recursive:true});
	const file=resolve(home,"state.json");
	const table=new Map(existsSync(file)?JSON.parse(readFileSync(file)):[]);
	const events=new EventEmitter();
	events.setMaxListeners(0);
	function persist(item) {
		const copy=new Map(table);
		copy.set(item.name,item);
		writeFileSync(file+".tmp",JSON.stringify([...copy]),{flush:true});
		renameSync(file+".tmp",file);
		table.set(item.name,item);
		events.emit("publish",item);
	}
	async function handle(req,res) {
		const url = new URL(req.url,"http://beacon");
		const query = url.searchParams;
		if (req.method==="GET" && url.pathname==="/health") return [200,healthy()];
		if (req.method==="GET" && url.pathname==="/stats") return [200,{signals:table.size,waiting:events.listenerCount("publish")}];
		const [,root,...rest]=url.pathname.split("/");
		if (root!=="signals" || !rest.length) return [404];
		const name=decodeURIComponent(rest.join("/"));
		if (!/^[-_\da-zA-Z]{1,64}$/.test(name)) return [400];
		if (req.method==="PUT") {
			const incoming=JSON.parse(await text(req));
			const {value,expected}=incoming;
			if (!Object.hasOwn(incoming,"value") || expected!==undefined && !valid(expected)) return [400];
			const version=table.get(name)?.version || 0;
			if (expected!==undefined && expected!==version) return [409,{version}];
			const row={name,value,version:version+1};
			persist(row);
			return [version===0 ? 201 : 200,row];
		}
		if (req.method!=="GET") return [404];
		const saved=table.get(name);
		if (!query.has("wait") && !query.has("after")) return saved ? [200,saved] : [404];
		const values=["wait","after"].map(k=>query.get(k));
		if (!values.every(x=>/^[0-9]+$/.test(x) && valid(+x))) return [400];
		const [ms,n]=values.map(Number);
		if (!ms || ms>30000) return [400];
		if (saved?.version>n) return [200,saved];
		return new Promise(resolve=>{
			const receive=item=>{
				if (!item) return done(503);
				if (item.name===name && item.version>n) done(200,item);
			};
			const gone=()=>done(204);
			const timer=setTimeout(gone,ms);
			function done(code,payload) {
				clearTimeout(timer);
				res.off("close",gone);
				events.off("publish",receive);
				resolve([code,payload]);
			}
			events.on("publish",receive);
			res.on("close",gone);
		});
	}
	const server=http.createServer(async(req,res)=>{
		const [status,data={}]=await handle(req,res).catch(()=>[400]);
		if (!res.destroyed) {
			res.writeHead(status,{"Content-Type":"application/json","connection":"close"});
			res.end(status===204 ? "" : JSON.stringify(data));
		}
	});
	for (const sig of ["SIGTERM","SIGINT"]) process.once(sig,()=>{
		events.emit("publish");
		server.close();
	});
	server.listen(+process.env.PORT,"127.0.0.1",()=>console.log("READY http://127.0.0.1:"+server.address().port));
}
if (import.meta.main) init(process.env.DATA_DIR);
