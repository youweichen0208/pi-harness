import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
// @from 2
import { createHmac, timingSafeEqual } from "node:crypto";
function signature(secret, payload) {
	return "sha256=" + createHmac("sha256", secret).update(payload).digest("hex");
}
export function verifySignature(secret, payload, token) {
	if (typeof token !== "string") return false;
	const a = Buffer.from(signature(secret, payload)), b = Buffer.from(token);
	return a.length === b.length && timingSafeEqual(a, b);
}
// @end
const uid = () => randomBytes(16).toString("hex");
const nonblank = str => typeof str === "string" && /\S/.test(str);
const raise = code => { throw code; };
async function decode(request) {
	const data = [];
	let bytes = 0;
	for await (const part of request) {
		bytes += part.byteLength;
		if (bytes <= 65536) data.push(part);
	}
	if (bytes > 65536) raise(413);
	try { return JSON.parse(Buffer.concat(data).toString()) ?? {}; }
	catch { raise(400); }
}
export async function open(params) {
	const { directory, now = Date.now } = params;
	mkdirSync(directory, { recursive: true });
	const db = new DatabaseSync(resolve(directory, "courier.db"));
	const query = (sql, ...values) => db.prepare(sql).all(...values);
	const execute = (sql, ...values) => db.prepare(sql).run(...values);
	const one = (...args) => query(...args)[0];
	db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS subs(id TEXT PRIMARY KEY,topic TEXT,url TEXT,secret TEXT); CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, topic TEXT, body TEXT, createdAt INTEGER); CREATE TABLE IF NOT EXISTS receivers(event TEXT, sub TEXT, url TEXT, secret TEXT)");
	const event = row => ({ id: row.id, topic: row.topic, data: JSON.parse(row.body), createdAt: row.createdAt });
	const allEvents = () => query("SELECT * FROM events ORDER BY rowid").map(event);
	const getEvent = key => event(one("SELECT * FROM events WHERE id=?", key) || raise(404));
// @from 2
	const { send = globalThis.fetch, concurrency = 3 } = params;
	const bootstrap = !one("SELECT name FROM sqlite_master WHERE name='jobs'");
	db.exec("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY,eventId TEXT,subscriptionId TEXT,status TEXT,dueAt INTEGER, attempts INTEGER DEFAULT 0, lastStatus INTEGER, started INTEGER, replayOf TEXT)");
	const jobs = () => query("SELECT id,eventId,subscriptionId,status,dueAt,attempts,lastStatus,replayOf FROM jobs ORDER BY rowid");
	const insert = (eventId, sub, dueAt, origin = null) => {
		const key = uid();
		execute("INSERT INTO jobs(id,eventId,subscriptionId,status,dueAt,replayOf) VALUES(?,?,?,'pending',?,?)", key, eventId, sub, dueAt, origin);
		return key;
	};
	if (bootstrap) for (const r of query("SELECT receivers.*,createdAt FROM receivers JOIN events ON receivers.event=events.id ORDER BY receivers.rowid")) insert(r.event, r.sub, r.createdAt);
	let busy = false;
// @end
// @from 3
	db.exec("CREATE TABLE IF NOT EXISTS dedup(topic TEXT,token TEXT, eid TEXT, PRIMARY KEY(topic,token))");
	const { maxAttempts = 3, leaseMs = 30000, backoffMs = 100 } = params;
// @end
// @from 4
	db.exec("CREATE TABLE IF NOT EXISTS log (job TEXT, at INTEGER, status TEXT, httpStatus INTEGER)");
	const metrics = () => {
		const count = table => one("SELECT count(*) AS n FROM " + table).n;
		const byStatus = { pending: 0, delivered: 0, sending: 0, dead: 0 };
		for (const { status, n } of query("SELECT status,count(*) AS n FROM jobs GROUP BY status")) byStatus[status] = n;
		return { events: count("events"), subscriptions: count("subs"), deliveries: count("jobs"), attempts: count("log"), byStatus };
	};
// @end
// @from 2
	async function deliver(j) {
		const at = now();
		execute("UPDATE jobs SET status='sending',attempts=attempts+1,started=? WHERE id=?", at, j.id);
		const target = one("SELECT * FROM receivers WHERE sub=? AND event=?", j.subscriptionId, j.eventId);
		const body = JSON.stringify(getEvent(j.eventId));
		const headers = new Headers({ "content-type": "application/json; charset=utf-8", "x-event-id": j.eventId,
			"x-delivery-id": j.id, "x-signature": signature(target.secret, body) });
		let httpStatus = null;
		try { httpStatus = (await send(target.url, { method: "POST", headers, body })).status; }
		catch {}
		let status = Math.floor(httpStatus / 100) === 2 ? "delivered" : "failed";
		let due = j.dueAt;
// @end
// @from 3
		if (status === "failed") {
			const temporary = [null, 408, 429].includes(httpStatus) || Math.floor(httpStatus / 100) === 5;
			status = temporary && j.attempts + 1 < maxAttempts ? "pending" : "dead";
			if (status === "pending") due = now() + (2 ** j.attempts) * backoffMs;
		}
// @end
// @from 4
		execute("INSERT INTO log VALUES(?,?,?,?)", j.id, at, status, httpStatus);
// @end
// @from 2
		execute("UPDATE jobs SET status=?,dueAt=?,lastStatus=? WHERE id=?", status, due, httpStatus, j.id);
	}
	async function processBatch() {
		if (busy) return 0;
		busy = true;
		try {
// @end
// @from 3
			execute("UPDATE jobs SET status=CASE WHEN attempts>=? THEN 'dead' ELSE 'pending' END,dueAt=? WHERE status='sending' AND started<=?", maxAttempts, now(), now() - leaseMs);
// @end
// @from 2
			const ready = query("SELECT * FROM jobs WHERE status='pending' AND dueAt<=? ORDER BY rowid", now());
			const pool = new Set();
			for (const j of ready) {
				const task = deliver(j).finally(() => pool.delete(task));
				pool.add(task);
				if (pool.size >= concurrency) await Promise.race(pool);
			}
			await Promise.all(pool);
			return ready.length;
		} finally { busy = false; }
	}
// @end
	async function route(req) {
		const u = new URL(req.url, "http://localhost");
		const path = u.pathname, filter = u.searchParams;
		const [, collection, key, op] = path.split("/");
		if (req.method === "GET") {
			if (path === "/health") return [200, { ok: true }];
			if (path === "/subscriptions") return [200, query("SELECT id,topic,url FROM subs ORDER BY rowid")];
			if (path === "/events") return [200, allEvents().filter(e => !filter.has("topic") || e.topic === filter.get("topic"))];
			if (collection === "events" && !op) return [200, getEvent(key)];
// @from 2
			if (path === "/deliveries") return [200, jobs().filter(j => (!filter.has("status") || j.status === filter.get("status")) &&
				(!filter.has("eventId") || j.eventId === filter.get("eventId")))];
// @end
// @from 3
			if (path === "/dead") return [200, jobs().filter(j => j.status === "dead")];
// @end
// @from 4
			if (path === "/metrics") return [200, metrics()];
			if (collection === "deliveries" && op === "history") {
				if (!one("SELECT 1 FROM jobs WHERE id=?", key)) raise(404);
				return [200, query("SELECT at,status,httpStatus FROM log WHERE job=? ORDER BY rowid", key)];
			}
			if (path === "/admin") {
				let page = '<!DOCTYPE html><title>Delivery reports</title><p>' + JSON.stringify(metrics()) + '</p>';
				const escape = str => str.replace(/[<>&"']/g, ch => "&#" + ch.charCodeAt(0) + ";");
				for (const e of allEvents()) page += '<form method="POST" action="/events/' + e.id + '/replay">' +
					escape(e.topic) + ' ' + e.id + ' <button>Replay</button></form>';
				for (const d of jobs()) {
					if (filter.has("status") && filter.get("status") !== d.status) continue;
					page += '<div>' + d.id + ' ' + d.status + '</div>';
					if (d.status === "dead") page += '<form method="POST" action="/dead/' + d.id + '/requeue"><button>Retry</button></form>';
				}
				return [200, page, true];
			}
// @end
		}
		if (req.method === "DELETE" && collection === "subscriptions" && !op) {
			if (execute("DELETE FROM subs WHERE id=?", key).changes !== 1) raise(404);
			return [204];
		}
		if (req.method === "POST") {
			if (path === "/subscriptions") {
				const { topic, secret, url } = await decode(req);
				if (![topic, secret, url].every(nonblank) || !URL.canParse(url)) raise(400);
				const address = new URL(url);
				if (!["http:", "https:"].includes(address.protocol) || address.username || address.password) raise(400);
				const id = uid();
				execute("INSERT INTO subs VALUES(?,?,?,?)", id, topic, url, secret);
				return [201, { topic, url, id }];
			}
			if (path === "/events") {
				const { topic, data } = await decode(req);
				if (!nonblank(topic) || Object.prototype.toString.call(data) !== "[object Object]") raise(400);
// @from 3
				const token = req.headers["idempotency-key"];
				const existing = token && one("SELECT eid FROM dedup WHERE topic=? AND token=?", topic, token);
				if (existing) {
					const prior = getEvent(existing.eid);
					if (!isDeepStrictEqual(prior.data, data)) raise(409);
					return [200, prior];
				}
// @end
				const id = uid(), createdAt = now();
				db.exec("BEGIN IMMEDIATE");
				try {
					execute("INSERT INTO events VALUES(?,?,?,?)", id, topic, JSON.stringify(data), createdAt);
					execute("INSERT INTO receivers SELECT ?,id,url,secret FROM subs WHERE topic=? ORDER BY rowid", id, topic);
// @from 2
					for (const row of query("SELECT sub FROM receivers WHERE event=? ORDER BY rowid", id)) insert(id, row.sub, createdAt);
// @end
// @from 3
					if (token) execute("INSERT INTO dedup VALUES(?,?,?)", topic, token, id);
// @end
					db.exec("COMMIT");
				} catch (err) { db.exec("ROLLBACK"); throw err; }
				return [201, { id, topic, data, createdAt }];
			}
// @from 2
			if (path === "/drain") return [200, { processed: await processBatch() }];
// @end
// @from 3
			if (collection === "dead" && op === "requeue") {
				const job = one("SELECT status FROM jobs WHERE id=?", key) || raise(404);
				if (job.status !== "dead") raise(409);
				execute("UPDATE jobs SET status='pending',attempts=0,dueAt=? WHERE id=?", now(), key);
				return [200, jobs().find(j => j.id === key)];
			}
// @end
// @from 4
			if (collection === "events" && op === "replay") {
				getEvent(key);
				const ids = query("SELECT id,subscriptionId FROM jobs WHERE eventId=? AND replayOf IS NULL ORDER BY rowid", key)
					.map(j => insert(key, j.subscriptionId, now(), j.id));
				return [201, jobs().filter(j => ids.includes(j.id))];
			}
// @end
		}
		raise(404);
	}
	const server = http.createServer((req, res) => {
		route(req).catch(err => [typeof err === "number" ? err : 500, { error: "Invalid request" }]).then(([status, body, html]) => {
			res.writeHead(status, { "content-type": html ? "text/html; charset=utf-8" : "application/json" });
			res.end(html ? body : JSON.stringify(body));
		});
	});
	await new Promise(ready => server.listen(0, "127.0.0.1", ready));
	return { url: "http://127.0.0.1:" + server.address().port, close: async () => {
		await new Promise(resolve => server.close(resolve));
		db.close();
	} };
}
