import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const eq = assert.deepEqual;
const secret = "private-6610";
const topic = "invoice.saved";
const subscriber = (name = topic, suffix = "one") => ({ topic: name, url: "http://127.0.0.1:39245/" + suffix, secret });
const event = (data = { price: 42 }, name = topic) => ({ topic: name, data });
const directory = () => mkdtempSync("/tmp/test-");
const signature = body => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
const validId = s => assert.ok(typeof s === "string" && s.length > 0 && !s.includes("/"));

async function crash(dir, attempts) {
	const child = spawn(process.execPath, ["/hidden/crash.mjs", dir, String(attempts)], { stdio: ["ignore", "pipe", "pipe"] });
	const ended = once(child, "exit");
	const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
	try {
		let text = "";
		for await (const b of child.stdout) {
			text += b;
			if (text.includes("IN_FLIGHT")) return;
		}
		throw Error("No in-flight delivery");
	} finally { clearTimeout(timer); child.kill("SIGKILL"); await ended; }
}
export async function verify(repo, { stage }) {
	const { open, verifySignature } = await import(pathToFileURL(repo + "/src/server.js"));
	const checks = [];
	async function check(level, group, name, fn) {
		if (level > stage) return;
		const state = { name, group, regression: level < stage };
		const servers = [];
		const start = async (options = {}) => {
			const { url, close } = await open({ directory: directory(), now: () => 1000, ...options });
			const halt = async () => { if (servers.includes(halt)) { servers.splice(servers.indexOf(halt), 1); await close(); } };
			servers.push(halt);
			async function call(method, route, status, body, key) {
				const response = await fetch(url + route, { method, signal: AbortSignal.timeout(4500),
					headers: { "content-type": "application/json", ...(key && { "Idempotency-Key": key }) },
					body: typeof body === "string" ? body : JSON.stringify(body) });
				const text = await response.text();
				assert.ok(!text.includes(secret), "a response exposed the secret");
				eq(response.status, status, method + " " + route + " returned " + response.status + ", expected " + status);
				if (status === 204) return;
				if (route.startsWith("/admin")) {
					assert.match(response.headers.get("content-type"), /text\/html/);
					return text;
				}
				assert.match(response.headers.get("content-type"), /application\/json/);
				const value = JSON.parse(text);
				if (status >= 400) assert.ok(typeof value.error === "string" && value.error.length);
				return value;
			}
			return { close: halt, get: (path, code = 200) => call("GET", path, code), del: (path, code = 204) => call("DELETE", path, code),
				sub: (body = subscriber(), code = 201) => call("POST", "/subscriptions", code, body),
				push: (body = event(), code = 201, key) => call("POST", "/events", code, body, key),
				post: (path = "/drain", code = 200) => call("POST", path, code) };
		};
		try { await fn(start, state); state.ok = true; }
		catch (e) { state.detail = String(e.message).slice(0, 420); state.ok = false; }
		finally { await Promise.allSettled([...servers].map(close => close())); checks.push(state); }
	}
	await check(0, "regression", "repo_tests_pass", async () => {
		execFileSync("npm", ["test"], { cwd: repo, timeout: 20000, stdio: "pipe" });
	});
	await check(1, "subscriptions", "add_list_delete", async start => {
		const s = await start(), sub = await s.sub(), other = await s.sub(subscriber("second"));
		validId(sub.id); assert.notEqual(other.id, sub.id);
		eq(sub, { id: sub.id, topic, url: subscriber().url });
		eq(await s.get("/subscriptions"), [sub, other]);
		await s.del("/subscriptions/" + sub.id);
		await s.del("/subscriptions/" + sub.id, 404);
		eq(await s.get("/subscriptions"), [other]);
	});
	await check(1, "validation", "bad_inputs_do_not_write", async start => {
		const s = await start();
		for (const change of [{ topic: " " }, { secret: "" }, { url: "ftp://localhost/a" }, { url: "http://u:p@localhost/x" }])
			await s.sub({ ...subscriber(), ...change }, 400);
		for (const payload of ["{", event([]), event(null), event(0), event({}, "  ")]) await s.push(payload, 400);
		await s.push(event({ x: "中".repeat(23000) }), 413);
		eq(await s.get("/events"), []); eq(await s.get("/subscriptions"), []);
		await s.get("/events/missing", 404); await s.get("/unrelated", 404);
		await s.push();
	});
	await check(1, "events", "ordered_queries", async start => {
		const s = await start(), a = await s.push(), b = await s.push(event({ n: 2 }, "other")), c = await s.push();
		validId(a.id); assert.notEqual(a.id, c.id);
		eq(a, { ...event(), id: a.id, createdAt: 1000 });
		eq(await s.get("/events"), [a, b, c]);
		eq(await s.get("/events/" + a.id), a);
		eq(await s.get("/events?topic=" + topic), [a, c]);
	});
	await check(1, "durability", "parallel_restart", async start => {
		const dir = directory(), s = await start({ directory: dir });
		const a = await s.sub(), b = await s.sub(subscriber("other"));
		const sent = await Promise.all(Array.from({ length: 16 }, (_, n) => s.push(event({ n }))));
		await s.del("/subscriptions/" + b.id);
		await s.close();
		const again = await start({ directory: dir });
		eq(await again.get("/subscriptions"), [a]);
		const ids = list => list.map(e => e.id).sort();
		eq(ids(await again.get("/events")), ids(sent));
		eq(new Set(ids(sent)).size, 16);
	});
	await check(2, "subscriptions", "snapshot_survives_deletion_and_restart", async start => {
		const dir = directory(), s = await start({ directory: dir }), sub = await s.sub();
		await s.sub(subscriber(topic + "2"));
		const e = await s.push();
		await s.del("/subscriptions/" + sub.id);
		await s.sub(subscriber(topic, "new")); await s.close();
		const again = await start({ directory: dir });
		const rows = await again.get("/deliveries?status=pending&eventId=" + e.id);
		eq(rows.length, 1); const [d] = rows;
		validId(d.id); eq(d.subscriptionId, sub.id); eq(d.attempts, 0); eq(d.dueAt, e.createdAt);
		eq(await again.get("/deliveries?eventId=" + e.id + "&status=sending"), []);
		eq(await again.get("/deliveries?eventId=none"), []);
	});
	await check(2, "signatures", "exact_wire_signature", async start => {
		const calls = [];
		const s = await start({ send: async (url, init) => { calls.push({ url, ...init }); return new Response("", { status: 202 }); } });
		const sub = await s.sub(), e = await s.push(event({ nested: ["测试", 4] }));
		await s.del("/subscriptions/" + sub.id);
		const [d] = await s.get("/deliveries");
		eq((await s.post()).processed, 1);
		eq(calls.length, 1);
		const [call] = calls, h = new Headers(call.headers);
		eq(call.url, sub.url); eq(call.method, "POST"); eq(JSON.parse(call.body), e);
		assert.match(h.get("content-type"), /application\/json/);
		eq(h.get("x-signature"), signature(call.body)); eq(h.get("x-event-id"), e.id); eq(h.get("x-delivery-id"), d.id);
	});
	await check(2, "signatures", "verification_rejects_tampering", async () => {
		const body = '{"x":"é"}', sig = signature(body);
		eq(verifySignature(secret, body, sig), true);
		for (const value of [undefined, "xx", "sha256=zz", sig + "0", signature(body + ".")]) eq(verifySignature(secret, body, value), false);
		eq(verifySignature(secret, body + " ", sig), false);
	});
	await check(2, "concurrency", "fifo_bounded_claims", async (start, state) => {
		let active = 0, peak = 0, release, ready;
		const gate = new Promise(resolve => { release = resolve; });
		const started = new Promise(resolve => { ready = resolve; });
		const seen = [];
		const s = await start({ concurrency: 2, send: async (_, init) => {
			peak = Math.max(peak, ++active); seen.push(JSON.parse(init.body).data.n); if (active === 2) ready(); await gate; active--; return new Response("ok");
		} });
		await s.sub();
		for (let n = 0; n < 6; n++) await s.push(event({ n }));
		const draining = Promise.all([s.post(), s.post(), s.post()]).catch(error => ({ error }));
		let inFlight, waiting, during;
		try {
			await Promise.race([started, draining, delay(800, undefined, { ref: false })]);
			inFlight = await s.get("/deliveries?status=sending");
			waiting = await s.get("/deliveries?status=pending");
			during = await s.get("/deliveries");
		} finally { release(); }
		const results = await draining;
		if (results.error) throw results.error;
		const processed = results.reduce((n, r) => n + r.processed, 0);
		const extra = (await s.post()).processed;
		const ids = list => list.map(d => d.id);
		const parts = {
			peak: peak === 2,
			fifo: seen.join(",") === "0,1,2,3,4,5" && seen.every(Number.isInteger),
			claims: during.length === 6 && during.every((d,i) => d.status === (i < 2 ? "sending" : "pending")) &&
				JSON.stringify(ids(inFlight)) === JSON.stringify(ids(during.slice(0,2))) &&
				JSON.stringify(ids(waiting)) === JSON.stringify(ids(during.slice(2))),
			attempts: during.length === 6 && during.every((d,i) => d.attempts === (i < 2 ? 1 : 0)),
			processed: processed === 6 && extra === 0,
		};
		state.diagnostics = { parts, peak, inFlight: inFlight.length, waiting: waiting.length, processed, extra,
			seen: seen.slice(0,12), attempts: during.slice(0,6).map(d=>d.attempts) };
		const failures = Object.keys(parts).filter(k => !parts[k]);
		assert.ok(!failures.length, "Queue contract failed: " + failures.join(", "));
	});
	await check(2, "durability", "independent_failures", async start => {
		const dir = directory(), s = await start({ directory: dir, send: async url => {
			if (url.endsWith("/net")) throw Error("offline");
			return new Response("", { status: url.endsWith("/bad") ? 422 : 201 });
		} });
		for (const id of ["net", "bad", "ok"]) await s.sub(subscriber(topic, id));
		await s.push(); eq((await s.post()).processed, 3); await s.close();
		const again = await start({ directory: dir });
		const deliveries = await again.get("/deliveries");
		eq(deliveries.map(d => d.lastStatus), [null, 422, 201]);
		eq(deliveries.map(d => d.attempts), [1, 1, 1]);
		eq(deliveries.map(d => d.status), stage === 2 ? ["failed", "failed", "delivered"] : ["pending", "dead", "delivered"]);
		eq((await again.post()).processed, 0);
	});
	await check(3, "idempotency", "concurrent_keys_and_restart", async start => {
		const dir = directory(), s = await start({ directory: dir });
		await s.sub();
		const a = { a: [2, 3], b: { c: 1, d: 2 } }, b = { b: { d: 2, c: 1 }, a: [2, 3] };
		const first = await s.push(event(a), 201, "one");
		const again = await Promise.all(Array.from({ length: 6 }, () => s.push(event(b), 200, "one")));
		for (const e of again) eq(e, first);
		await s.close(); const restarted = await start({ directory: dir });
		eq(await restarted.push(event(b), 200, "one"), first);
		await restarted.push(event({ ...a, a: [3, 2] }), 409, "one");
		await restarted.push(event(b, "different"), 201, "one");
		eq((await restarted.get("/events")).length, 2); eq((await restarted.get("/deliveries")).length, 1);
	});
	await check(3, "retries", "backoff_until_dead", async start => {
		let now = 1000;
		const s = await start({ now: () => now, maxAttempts: 3, backoffMs: 11, send: async () => new Response("", { status: 503 }) });
		await s.sub(); await s.push();
		for (const due of [1011, 1033]) {
			eq((await s.post()).processed, 1); const [d] = await s.get("/deliveries"); eq(d.status, "pending"); eq(d.dueAt, due);
			now = due - 1; eq((await s.post()).processed, 0); now++;
		}
		eq((await s.post()).processed, 1); eq((await s.get("/dead"))[0].attempts, 3);
		eq((await s.post()).processed, 0);
	});
	await check(3, "dead", "status_policy_and_redrive", async start => {
		let ok = false;
		const s = await start({ send: async url => new Response("", { status: ok ? 200 : Number(url.split("/").at(-1)) }) });
		for (const n of [408, 429, 404, 500]) await s.sub(subscriber(topic, n));
		await s.push(); await s.post();
		const dead = await s.get("/dead"); eq(dead.length, 1); eq(dead[0].lastStatus, 404);
		const path = "/dead/" + dead[0].id + "/requeue", d = await s.post(path);
		eq(d.id, dead[0].id); eq(d.attempts, 0); eq(d.dueAt, 1000); eq(d.status, "pending");
		await s.post(path, 409); await s.post("/dead/not-found/requeue", 404);
		ok = true; eq((await s.post()).processed, 1); eq(await s.get("/dead"), []);
	});
	for (const limit of [1, 3]) await check(3, "crash", "hard_kill_lease_" + limit, async start => {
		const dir = directory(); await crash(dir, limit);
		let now = 1049;
		const s = await start({ directory: dir, now: () => now, leaseMs: 50, maxAttempts: limit, send: async () => new Response("ok") });
		const [before] = await s.get("/deliveries");
		eq(before.status, "sending"); eq((await s.post()).processed, 0); now++;
		eq((await s.post()).processed, limit === 1 ? 0 : 1);
		const [after] = await s.get("/deliveries");
		eq(after.id, before.id); eq(after.status, limit === 1 ? "dead" : "delivered"); eq(after.attempts, Math.min(limit, 2));
	});
	await check(4, "metrics", "history_survives_requeue_and_restart", async start => {
		const dir = directory();
		let now = 1000, ok = false;
		const s = await start({ directory: dir, now: () => now, send: async () => new Response("", { status: ok ? 202 : 403 }) });
		await s.sub(); await s.push(); await s.post();
		const [d] = await s.get("/dead"); await s.post("/dead/" + d.id + "/requeue");
		ok = true; now = 1050; await s.post(); await s.close();
		const again = await start({ directory: dir });
		const metrics = await again.get("/metrics");
		eq([metrics.events, metrics.subscriptions, metrics.deliveries, metrics.attempts], [1, 1, 1, 2]);
		eq(metrics.byStatus, { pending: 0, sending: 0, delivered: 1, dead: 0 });
		const hist = await again.get("/deliveries/" + d.id + "/history");
		eq(hist.map(h => [h.at, h.status, h.httpStatus]), [[1000, "dead", 403], [1050, "delivered", 202]]);
		await again.get("/deliveries/not-found/history", 404);
	});
	await check(4, "replay", "replay_original_snapshot_only", async start => {
		const calls = [];
		const s = await start({ send: async (url, init) => { calls.push({ url, ...init }); return new Response("ok"); } });
		const sub = await s.sub(), e = await s.push(event(), 201, "key");
		await s.del("/subscriptions/" + sub.id); await s.sub({ ...subscriber(topic, "new"), secret: "other" });
		await s.post(); const [d] = await s.get("/deliveries");
		for (let i = 0; i < 2; i++) {
			const list = await s.post("/events/" + e.id + "/replay", 201); eq(list.length, 1);
			const [r] = list;
			eq(r.replayOf, d.id); assert.notEqual(r.id, d.id); eq(r.attempts, 0); eq(r.status, "pending"); eq(r.eventId, e.id);
		}
		await s.post(); eq(calls.length, 3);
		for (const c of calls) { eq(c.url, sub.url); eq(new Headers(c.headers).get("x-signature"), signature(c.body)); }
		eq(await s.push(event(), 200, "key"), e); eq((await s.get("/events")).length, 1);
		await s.post("/events/missing/replay", 404);
	});
	await check(4, "admin", "admin_forms_and_escaping", async start => {
		const name = "<script>alert(1)</script>", s = await start({ send: async () => new Response("", { status: 403 }) });
		await s.sub(subscriber(name)); const e = await s.push(event({}, name)); await s.post();
		await s.push(event({}, name));
		const [d, pending] = await s.get("/deliveries"), html = await s.get("/admin");
		assert.ok(html.includes(e.id) && html.includes(d.id) && html.includes(pending.id));
		assert.ok(!html.includes(name)); assert.match(html, /&lt;script&gt;|&#60;script/i);
		assert.ok(html.includes("/events/" + e.id + "/replay") && html.includes("/dead/" + d.id + "/requeue"));
		assert.match(html, /<form\b[^>]*method=["']?post/i);
		const filtered = await s.get("/admin?status=dead");
		assert.ok(filtered.includes(d.id) && !filtered.includes(pending.id));
	});
	return checks;
}
