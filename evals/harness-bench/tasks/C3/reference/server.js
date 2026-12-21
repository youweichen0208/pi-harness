import { createServer } from "node:http";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID as id } from "node:crypto";
// @from 2
import { createHmac, timingSafeEqual } from "node:crypto";
const sign = (key, body) => "sha256=" + createHmac("sha256", key).update(body).digest("hex");
export function verifySignature(key, body, value) {
	if (typeof value !== "string" || !/^sha256=[a-f0-9]{64}$/.test(value)) return false;
	return timingSafeEqual(Buffer.from(sign(key, body)), Buffer.from(value));
}
// @end
const publicSub = ({ id, url, topic }) => ({ id, url, topic });
const text = s => typeof s === "string" && s.trim().length > 0;
const object = value => value && typeof value === "object" && !Array.isArray(value);
function fail(status) { throw Object.assign(Error("request"), { status }); }
async function input(req) {
	const chunks = [];
	let size = 0;
	for await (const b of req) {
		size += b.length;
		if (size <= 65536) chunks.push(b);
	}
	if (size > 65536) fail(413);
	try { return JSON.parse(Buffer.concat(chunks)); } catch { fail(400); }
}
function address(value) {
	try {
		const url = new URL(value);
		return /^https?:$/.test(url.protocol) && !url.username && !url.password;
	} catch { return false; }
}
// @from 3
const canonical = item => Array.isArray(item) ? "[" + item.map(canonical).join(",") + "]" :
	object(item) ? "{" + Object.keys(item).sort().map(k => JSON.stringify(k) + ":" + canonical(item[k])).join(",") + "}" : JSON.stringify(item);
// @end

export async function open(options) {
	const { directory, now = Date.now } = options;
	mkdirSync(directory, { recursive: true });
	const file = join(directory, "store.json");
	const db = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { channels: [], events: [] };
	const flush = () => {
		writeFileSync(file + ".new", JSON.stringify(db), { flush: true, mode: 0o600 });
		renameSync(file + ".new", file);
	};
	const eventBy = key => db.events.find(e => e.value.id === key);
// @from 2
	const { send = fetch, concurrency = 3 } = options;
	const push = (entry, target, at, replayOf) => {
		const data = { id: id(), eventId: entry.value.id, subscriptionId: target.id, attempts: 0, status: "pending", dueAt: at };
		if (replayOf) data.replayOf = replayOf;
		db.queue.push({ data, target });
		return data;
	};
	if (!db.queue) {
		db.queue = [];
		for (const e of db.events) for (const t of e.targets) push(e, t, e.value.createdAt);
		flush();
	}
	const delivered = () => db.queue.map(row => row.data);
	let draining = false;
// @end
// @from 3
	const { maxAttempts = 3, leaseMs = 30000, backoffMs = 100 } = options;
	const recover = () => {
		for (const row of db.queue) {
			const d = row.data;
			if (d.status !== "sending" || now() < row.sent + leaseMs) continue;
			d.status = d.attempts >= maxAttempts ? "dead" : "pending";
			d.dueAt = now();
		}
		flush();
	};
// @end
// @from 4
	db.attempts ??= delivered().reduce((n, d) => n + d.attempts, 0);
	const metrics = () => {
		const byStatus = { pending: 0, sending: 0, dead: 0, delivered: 0 };
		for (const d of delivered()) byStatus[d.status]++;
		return { events: db.events.length, subscriptions: db.channels.length, deliveries: db.queue.length, attempts: db.attempts, byStatus };
	};
	const html = status => {
		const escape = s => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
		const form = (path, title) => '<form action="' + path + '" method="post"><button>' + title + '</button></form>';
		return '<!doctype html><meta charset="utf-8"><title>Courier</title><h1>Courier</h1><pre>' + JSON.stringify(metrics()) + '</pre>' +
			'<h2>Events</h2>' + db.events.map(({ value: e }) => '<p>' + e.id + " " + escape(e.topic) + '</p>' +
				form("/events/" + e.id + "/replay", "Replay")).join("") +
			'<h2>Deliveries</h2>' + delivered().filter(d => !status || d.status === status).map(d =>
				'<p>' + d.id + " " + d.status + '</p>' + (d.status === "dead" ? form("/dead/" + d.id + "/requeue", "Requeue") : "")).join("");
	};
// @end
// @from 2
	async function attempt(row) {
		const { data: d, target } = row;
		d.status = "sending";
		d.attempts++;
		row.sent = now();
// @end
// @from 4
		db.attempts++;
// @end
// @from 2
		flush();
		const body = JSON.stringify(eventBy(d.eventId).value);
		const headers = { "content-type": "application/json", "x-event-id": d.eventId, "x-delivery-id": d.id, "x-signature": sign(target.secret, body) };
		try { d.lastStatus = (await send(target.url, { method: "POST", body, headers })).status; }
		catch { d.lastStatus = null; }
		d.status = d.lastStatus >= 200 && d.lastStatus < 300 ? "delivered" : "failed";
// @end
// @from 3
		if (d.status === "failed") {
			const retry = d.lastStatus === null || d.lastStatus >= 500 || [408, 429].includes(d.lastStatus);
			if (retry && d.attempts < maxAttempts) {
				d.status = "pending";
				d.dueAt = now() + backoffMs * 2 ** (d.attempts - 1);
			} else d.status = "dead";
		}
// @end
// @from 4
		(row.history ??= []).push({ at: row.sent, status: d.status, httpStatus: d.lastStatus });
// @end
// @from 2
		flush();
	}
	async function drain() {
		if (draining) return { processed: 0 };
		draining = true;
		try {
// @end
// @from 3
			recover();
// @end
// @from 2
			const ready = db.queue.filter(({ data: d }) => d.status === "pending" && d.dueAt <= now());
			let next = 0;
			const worker = async () => { while (next < ready.length) await attempt(ready[next++]); };
			await Promise.all(Array.from({ length: Math.min(concurrency, ready.length) }, worker));
			return { processed: ready.length };
		} finally { draining = false; }
	}
// @end
	async function handle(req, res) {
		const { pathname, searchParams: query } = new URL(req.url, "http://127.0.0.1");
		const [, resource, key, action] = pathname.split("/");
		const route = req.method + " " + pathname;
		const sendJson = (status, value) => {
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify(value));
		};
		if (route === "GET /health") return sendJson(200, { ok: true });
		if (route === "GET /subscriptions") return sendJson(200, db.channels.map(publicSub));
		if (route === "POST /subscriptions") {
			const { topic, secret, url } = await input(req) ?? {};
			if (!text(topic) || !text(secret) || !text(url) || !address(url)) fail(400);
			const sub = { id: id(), topic, secret, url };
			db.channels.push(sub); flush();
			return sendJson(201, publicSub(sub));
		}
		if (req.method === "DELETE" && resource === "subscriptions" && !action) {
			const i = db.channels.findIndex(t => t.id === key);
			if (i < 0) fail(404);
			db.channels.splice(i, 1); flush();
			return sendJson(204);
		}
		if (route === "GET /events") return sendJson(200, db.events.map(e => e.value).filter(e => !query.has("topic") || query.get("topic") === e.topic));
		if (req.method === "GET" && resource === "events" && key && !action) return sendJson(200, eventBy(key)?.value ?? fail(404));
		if (route === "POST /events") {
			const { topic, data } = await input(req) ?? {};
			if (!text(topic) || !object(data)) fail(400);
			const entry = { value: { id: id(), topic, data, createdAt: now() }, targets: db.channels.filter(t => t.topic === topic) };
// @from 3
			entry.key = req.headers["idempotency-key"];
			if (entry.key) {
				const existing = db.events.find(e => e.value.topic === topic && e.key === entry.key);
				if (existing) {
					if (canonical(data) !== canonical(existing.value.data)) fail(409);
					return sendJson(200, existing.value);
				}
			}
// @end
			db.events.push(entry);
// @from 2
			for (const t of entry.targets) push(entry, t, entry.value.createdAt);
// @end
			flush();
			return sendJson(201, entry.value);
		}
// @from 2
		if (route === "POST /drain") return sendJson(200, await drain());
		if (route === "GET /deliveries") return sendJson(200, delivered().filter(d =>
			["eventId", "status"].every(field => !query.has(field) || query.get(field) === d[field])));
// @end
// @from 3
		if (route === "GET /dead") return sendJson(200, delivered().filter(d => d.status === "dead"));
		if (req.method === "POST" && resource === "dead" && action === "requeue") {
			const d = delivered().find(d => d.id === key);
			if (!d) fail(404);
			if (d.status !== "dead") fail(409);
			Object.assign(d, { attempts: 0, dueAt: now(), status: "pending" }); flush();
			return sendJson(200, d);
		}
// @end
// @from 4
		if (route === "GET /metrics") return sendJson(200, metrics());
		if (route === "GET /admin") {
			res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			return res.end(html(query.get("status")));
		}
		if (req.method === "GET" && resource === "deliveries" && action === "history") {
			const row = db.queue.find(r => r.data.id === key);
			if (!row) fail(404);
			return sendJson(200, row.history ?? []);
		}
		if (req.method === "POST" && resource === "events" && action === "replay") {
			const entry = eventBy(key);
			if (!entry) fail(404);
			const created = db.queue.filter(r => r.data.eventId === key && !r.data.replayOf).map(r => push(entry, r.target, now(), r.data.id));
			flush(); return sendJson(201, created);
		}
// @end
		fail(404);
	}
	const server = createServer((req, res) => handle(req, res).catch(error => {
		res.writeHead(error.status ?? 500, { "content-type": "application/json" });
		res.end(JSON.stringify({ error: "Request failed" }));
	}));
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return { url: "http://127.0.0.1:" + server.address().port, close: () => new Promise(done => server.close(done)) };
}
