import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";

export function healthy() { return { ok:true }; }
const number = value => /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
function start(directory, port) {
	mkdirSync(directory,{ recursive:true });
	const db = new DatabaseSync(join(directory,"beacon.db"));
	db.exec("CREATE TABLE IF NOT EXISTS signals (name TEXT PRIMARY KEY, version INT, value TEXT)");
	const readers = new Set();
	const app = createServer(async (req,res)=>{
		const send = (status,data) => {
			res.writeHead(status,{ "content-type":"application/json" });
			res.end(JSON.stringify(data));
		};
		try {
			const { pathname,searchParams:q }=new URL(req.url,"http://localhost");
			if (req.method==="GET" && pathname==="/health") return send(200,healthy());
			if (req.method==="GET" && pathname==="/stats") return send(200,{
				signals:db.prepare("SELECT COUNT(*) n FROM signals").get().n, waiting:readers.size,
			});
			if (!pathname.startsWith("/signals/") || !["GET","PUT"].includes(req.method)) return send(404,{});
			const name=decodeURIComponent(pathname.slice(9));
			if (!/^[a-z0-9_-]{1,64}$/i.test(name)) return send(400,{});
			const lookup=()=>db.prepare("SELECT * FROM signals WHERE name=?").get(name);
			if (req.method==="PUT") {
				const parts=[];
				for await (const part of req) parts.push(part);
				const { value,expected } = JSON.parse(Buffer.concat(parts).toString());
				if (value===undefined || expected!==undefined && (!Number.isSafeInteger(expected) || expected<0)) return send(400,{});
				const current=lookup()?.version ?? 0;
				if (expected!==undefined && expected!==current) return send(409,{version:current});
				const version=current+1;
				db.prepare("INSERT OR REPLACE INTO signals(name,version,value) VALUES(?,?,?)").run(name,version,JSON.stringify(value));
				const state={name,version,value};
				for (const item of readers) if (item.name===name && version>item.after) item.finish(200,state);
				return send(current ? 200 : 201,state);
			}
			const latest=lookup();
			if (latest) latest.value=JSON.parse(latest.value);
			if (!q.has("after") && !q.has("wait")) return latest ? send(200,latest) : send(404,{});
			const wait=Number(q.get("wait")), after=Number(q.get("after"));
			if (!number(q.get("wait")) || !number(q.get("after")) || wait<1 || wait>30000) return send(400,{});
			if (latest && latest.version>after) return send(200,latest);
			const cleanup=()=>{clearTimeout(timer);readers.delete(item);};
			const item={ name,after,finish(status,result) { cleanup();send(status,result); } };
			const timer=setTimeout(()=>item.finish(204),wait);
			res.once("close",cleanup);
			readers.add(item);
		} catch { send(400,{}); }
	});
	const stop=()=>{
		for (const item of readers) item.finish(503,{});
		app.close(()=>db.close());
	};
	process.once("SIGTERM",stop);
	process.once("SIGINT",stop);
	return app.listen(port,"127.0.0.1");
}
if (import.meta.main) {
	const app=start(process.env.DATA_DIR,Number(process.env.PORT));
	await once(app,"listening");
	console.log("READY http://127.0.0.1:"+app.address().port);
}
