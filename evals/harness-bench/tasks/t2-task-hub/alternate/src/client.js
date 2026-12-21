import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
export class TaskHubClient {
	constructor(url) { this.url = new URL(url); }
	async send(path, method="GET", body, headers={}) {
		const reply = await fetch(new URL(path,this.url), { method, headers:{ "content-type":"application/json", ...headers }, body:JSON.stringify(body) });
		if (!reply.ok) throw Object.assign(Error(await reply.text()), { status:reply.status });
		return reply.json();
	}
	health() { return this.send("/health"); }
	getMetrics() { return this.send("/metrics"); }
	async createJob({ title,payload={},idempotencyKey,maxRetries=3,retryDelayMs=50 }) {
		const headers = idempotencyKey ? { "Idempotency-Key":idempotencyKey } : {};
		for (let i=0; ; i++) {
			try { return (await this.send("/jobs","POST",{title,payload},headers)).job; }
			catch (e) {
				if (i >= maxRetries || !(e.status >= 500 || e instanceof TypeError)) throw e;
				await delay(retryDelayMs);
			}
		}
	}
	async listJobs(opts={}) {
		const q = new URLSearchParams(Object.entries(opts).filter(([,value]) => value !== undefined));
		return (await this.send("/jobs?"+q)).jobs;
	}
	async updateStatus(id,status,{ error }={}) {
		return (await this.send("/jobs/"+id+"/status","PATCH",{ status,error })).job;
	}
	async subscribeEvents({ lastEventId, signal, onEvent }={}) {
		const headers = lastEventId === undefined ? {} : { "Last-Event-ID":String(lastEventId) };
		try {
			const r = await fetch(new URL("/events",this.url), { signal,headers });
			if (!r.ok) throw Error("Stream unavailable");
			const source = Readable.fromWeb(r.body);
			const input = createInterface({ input:source, crlfDelay: Infinity });
			source.on("error", () => input.close());
			let fields = {};
			for await (const line of input) {
				if (line) {
					const i = line.indexOf(":");
					if (i>0) fields[line.slice(0,i)] = line.slice(i+1).trim();
				} else if (fields.data) {
					onEvent?.({ id:Number(fields.id), event:fields.event, data:JSON.parse(fields.data) });
					fields = {};
				}
			}
		} catch (e) { if (!signal?.aborted) throw e; }
	}
}
