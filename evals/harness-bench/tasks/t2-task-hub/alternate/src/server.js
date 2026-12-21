import { createServer } from "node:http";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { TaskStore } from "./store.js";
import { summarizeMetrics } from "./metrics.js";
import { HttpError, validateStatusInput } from "./protocol.js";

export async function createTaskHubServer({ dbPath=":memory:",port=0,host="127.0.0.1",eventBufferSize=200 }={}) {
	const store = new TaskStore(dbPath), clients = new Set(), replay = new Map();
	let seq = 0;
	function publish(type,job) {
		const frame = "id: "+(++seq)+"\nevent: "+type+"\ndata: "+JSON.stringify({ job })+"\n\n";
		replay.set(seq,frame);
		if (replay.size > eventBufferSize) replay.delete(replay.keys().next().value);
		clients.forEach(socket => socket.write(frame));
	}
	const server = createServer(async (req,res) => {
		const { pathname:p, searchParams:q } = new URL(req.url,"http://localhost");
		const method = req.method;
		function send(status,data) {
			res.writeHead(status,{"content-type":"application/json"}).end(JSON.stringify(data));
		}
		try {
			if (method === "GET") {
				if (p === "/health") return send(200,{ ok:true });
				if (p === "/metrics") return send(200,summarizeMetrics(store.list()));
				if (p === "/jobs") return send(200,{ jobs:store.list({ status:q.get("status") ?? undefined,
					limit:q.has("limit") ? Number(q.get("limit")) : undefined,offset:Number(q.get("offset")) }) });
				if (p === "/events") {
					res.writeHead(200,{"content-type":"text/event-stream; charset=utf-8","cache-control":"no-cache","connection":"keep-alive"});
					res.flushHeaders();
					const id = req.headers["last-event-id"] ?? q.get("lastEventId");
					if (id !== null) for (const [n,text] of replay) if (n>Number(id)) res.write(text);
					clients.add(res);
					res.on("close",()=>clients.delete(res));
					return;
				}
				if (p.startsWith("/jobs/")) {
					const job = store.get(p.slice(6));
					if (job) return send(200,{ job });
				}
			}
			const parts = [];
			for await (const chunk of req) parts.push(chunk);
			const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
			if (p === "/jobs" && method === "POST") {
				const { job,created } = store.create(body,{ idempotencyKey:req.headers["idempotency-key"] });
				if (created) publish("job.created",job);
				return send(created ? 201 : 200,{ job });
			}
			const route = p.match(/^\/jobs\/([^/]+)\/status$/);
			if (route && method === "PATCH") {
				const { status,error } = validateStatusInput(body);
				const job = store.transition(route[1],status,{ error });
				publish("job.updated",job);
				return send(200,{ job });
			}
			throw new HttpError(404,"NOT_FOUND","Not found");
		} catch (e) { send(e.status ?? 400,{ error:{ code:e.code ?? "INVALID_JSON",message:e.message } }); }
	});
	server.listen(port,host);
	await once(server,"listening");
	return {
		url:"http://"+host+":"+server.address().port,store,
		async close() {
			clients.forEach(c=>c.end());
			server.close();
			server.closeAllConnections();
			await once(server,"close");
			store.close();
		},
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const app = await createTaskHubServer({ port:Number(process.env.PORT ?? 0) });
	console.log("READY "+app.url);
	for (const sig of ["SIGTERM","SIGINT"]) process.once(sig,()=>app.close());
}
