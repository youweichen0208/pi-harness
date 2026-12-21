import assert from "node:assert/strict";
import { request } from "node:http";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

const config = (limit = 1, queue = 3, timeoutMs = 900) => ({ config: { concurrency: { limit, queue, timeoutMs } } });
const until = async test => {
	for (let i = 0; i < 200; i++) {
		if (test()) return;
		await delay(5);
	}
	throw Error("No progress");
};
export async function verify(cwd) {
	const load = createRequire(cwd + "/package.json");
	const fastify = load("./fastify");
	const rows = [];
	const run = async (group, name, fn, regression = false) => {
		const apps = [];
		const build = () => {
			const app = fastify();
			apps.push(app);
			if (!regression) load("./lib/concurrency")(app);
			return app;
		};
		const row = { group, name, ok: false, regression };
		rows.push(row);
		try {
			await Promise.race([fn(build), delay(4500, null, { ref: false }).then(() => { throw Error("Timed out"); })]);
			row.ok = true;
		} catch (e) {
			row.detail = String(e.stack).slice(0, 800);
		} finally {
			for (const app of apps) {
				try { await Promise.race([app.close(), delay(350)]); } catch {}
			}
		}
	};
	await run("baseline", "normal_route", async build => {
		const app = build();
		app.get("/", async () => "original");
		assert.equal((await app.inject("/")).body, "original");
	}, true);
	await run("configuration", "invalid_options", async build => {
		for (const c of [{}, { limit: 1, queue: 2 }, ...["limit", "queue", "timeoutMs"].flatMap(key =>
			[1.5, -1, "2", ...(key === "queue" ? [] : [0])].map(value =>
				({ limit: 1, queue: 0, timeoutMs: 5, [key]: value })))]) {
			const app = build();
			await assert.rejects(async () => {
				app.post("/", { config: { concurrency: c } }, async () => 1);
				await app.ready();
			}, TypeError);
		}
	});
	await run("capacity", "fifo_and_overflow", async build => {
		const app = build(), seen = [], waiting = [], pre = [];
		let current = 0, peak = 0;
		app.get("/jobs/:id", { ...config(2, 2), preHandler: async r => { pre.push(r.params.id); } }, async r => {
			seen.push(r.params.id);
			peak = Math.max(peak, ++current);
			await new Promise(resolve => waiting.push(resolve));
			current--;
			return r.params;
		});
		await app.ready();
		const ask = n => app.inject("/jobs/" + n + "?page=" + n).then(x => x);
		const jobs = [ask(1), ask(2)];
		await until(() => seen.length === 2);
		jobs.push(ask(3), ask(4));
		await delay(30);
		const result = await ask(5);
		assert.equal(result.statusCode, 429);
		assert.deepEqual(result.json(), { code: "QUEUE_FULL" });
		assert.deepEqual(pre, ["1", "2"]);
		for (const expected of ["3", "4"]) {
			waiting.shift()();
			await until(() => seen.includes(expected));
			assert.equal(seen.at(-1), expected);
		}
		waiting.forEach(f => f());
		assert.deepEqual((await Promise.all(jobs)).map(r => r.json().id), ["1", "2", "3", "4"]);
		assert.equal(peak, 2);
	});
	await run("capacity", "independent_routes_and_scopes", async build => {
		const a = build(), b = build();
		const gate = Promise.withResolvers();
		for (const app of [a, b]) {
			app.register(async child => {
				child.post("/slow", config(1, 0), async r => r.query.hold ? gate.promise : "ok");
				child.post("/open", config(1, 0), async () => "open");
				child.post("/plain", async () => "plain");
			}, { prefix: "/x" });
			await app.ready();
		}
		const post = (app, path) => app.inject({ method: "POST", url: "/x/" + path }).then(x => x);
		const first = post(a, "slow?hold=1");
		try {
			await delay(20);
			assert.equal((await post(a, "slow")).statusCode, 429);
			assert.equal((await post(a, "open")).body, "open");
			assert.equal((await post(b, "slow")).body, "ok");
			assert.equal((await post(a, "plain")).body, "plain");
		} finally { gate.resolve("released"); }
		assert.equal((await first).body, "released");
	});
	await run("expiry", "timeout_evicts", async build => {
		const app = build(), seen = [], gate = Promise.withResolvers();
		app.get("/:n", { ...config(1, 1, 65), preHandler: async r => { seen.push(r.params.n); } },
			async r => r.params.n === "a" ? gate.promise : "next");
		await app.ready();
		const first = app.inject("/a").then(x => x);
		await until(() => seen.length === 1);
		const t = performance.now();
		const timeout = await app.inject("/b");
		assert.equal(timeout.statusCode, 503);
		assert.deepEqual(timeout.json(), { code: "QUEUE_TIMEOUT" });
		assert.ok(performance.now() - t >= 50);
		const next = app.inject("/c").then(x => x);
		await delay(15);
		gate.resolve("first");
		await first;
		assert.equal((await next).body, "next");
		assert.deepEqual(seen, ["a", "c"]);
	});
	await run("lifecycle", "throws_and_early_reply", async build => {
		const app = build(), order = [];
		app.decorate("tag", "root");
		app.get("/:id", { ...config(1, 4), preHandler: [
			function (req, reply, done) {
				order.push(this.tag + req.params.id);
				if (req.params.id === "early") return reply.code(201).send("early");
				done();
			},
			async function (req) { order.push("next" + req.params.id); },
		] }, function (req, reply) {
			if (req.params.id === "throw") throw Error("expected");
			reply.send(this.tag);
		});
		await app.ready();
		const r = await Promise.all(["early", "throw", "ok", "again"].map(k => app.inject("/" + k)));
		assert.deepEqual(r.map(v => v.statusCode), [201, 500, 200, 200]);
		assert.equal(r[2].body, "root");
		assert.deepEqual(order, ["rootearly", "rootthrow", "nextthrow", "rootok", "nextok", "rootagain", "nextagain"]);
	});
	await run("lifecycle", "slot_held_through_send", async build => {
		const app = build(), started = Promise.withResolvers(), gate = Promise.withResolvers();
		app.post("/", { ...config(1, 0), onSend: async (req, reply, data) => {
			if (req.query.pause) { started.resolve(); await gate.promise; }
			return data;
		} }, async () => "ok");
		const first = app.inject({ method: "POST", url: "/?pause=1" }).then(x => x);
		await started.promise;
		try { assert.equal((await app.inject({ method: "POST", url: "/" })).statusCode, 429); }
		finally { gate.resolve(); }
		await first;
		assert.equal((await app.inject({ method: "POST", url: "/" })).statusCode, 200);
	});
	await run("disconnect", "dropped_client", async build => {
		const app = build(), seen = [], gate = Promise.withResolvers();
		app.get("/:id", config(1, 1, 2000), async r => {
			seen.push(r.params.id);
			return r.params.id === "a" ? gate.promise : "ok";
		});
		const url = await app.listen({ host: "127.0.0.1", port: 0 });
		const send = name => {
			const c = request(url + "/" + name, { agent: false });
			c.on("error", () => {});
			c.end();
			return c;
		};
		const active = send("a");
		try {
			await until(() => seen.includes("a"));
			const gone = send("b");
			await delay(55);
			gone.destroy();
			await delay(55);
			const result = fetch(url + "/c");
			await delay(50);
			active.destroy();
			const resp = await result;
			assert.equal(resp.status, 200);
			assert.deepEqual(seen, ["a", "c"]);
		} finally { gate.resolve("end"); }
	});
	return rows;
}
