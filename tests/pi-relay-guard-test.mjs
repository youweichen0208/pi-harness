import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { boundedModelRelay } from "./lib/bounded-model-relay.mjs";
import { listenIsolated } from "./lib/isolated-server.mjs";

test("the relay charges concurrent POSTs once, enforces the model and keeps the upstream key out of profiles", async t => {
	const calls = [];
	const upstream = createServer(async (req, res) => {
		let data = ""; for await (const part of req) data += part;
		calls.push([req.url, req.headers["x-api-key"], JSON.parse(data).model]);
		res.end("ok");
	});
	const base = "http://127.0.0.1:" + await listenIsolated(upstream);
	t.after(() => upstream.close());
	const relay = await boundedModelRelay(base + "/mock", { maxRequests: 2, model: "mock", apiKey: "synthetic" });
	t.after(() => relay.close());
	const send = (model, token = relay.token) => fetch(relay.baseUrl + "/v1/messages", {
		method: "POST", headers: { "x-api-key": token }, body: JSON.stringify({ model }),
	});
	assert(relay.token && relay.token !== "synthetic");
	assert.equal((await send("other")).status, 403);
	assert.equal((await send("mock", "wrong")).status, 403);
	const results = await Promise.all([send("mock"), send("mock"), send("mock")]);
	assert.deepEqual(results.map(r => r.status).sort(), [200, 200, 429]);
	assert.equal(relay.requests, 2);
	assert.equal(relay.rejected, 3);
	assert.deepEqual(calls, Array(2).fill(["/mock/v1/messages", "synthetic", "mock"]));
});

test("switch permits only the explicitly paired model under the same counter", async t => {
	const server = createServer((req, res) => res.end());
	const relay = await boundedModelRelay("http://127.0.0.1:" + await listenIsolated(server),
		{ model: "one", peerModel: "two", apiKey: "synthetic", maxRequests: 2 });
	t.after(async () => { await relay.close(); server.close(); });
	for (const [model, status] of [["one", 200], ["third", 403], ["two", 200], ["one", 429]]) {
		const response = await fetch(relay.baseUrl + "/v1/messages", { method: "POST", headers: { "x-api-key": relay.token }, body: JSON.stringify({ model }) });
		assert.equal(response.status, status);
	}
	assert.deepEqual(relay.statuses, [200, 200]);
});

test("global time budget aborts an in-flight upstream and refuses later requests", async t => {
	const upstream = createServer(() => {});
	const port = await listenIsolated(upstream);
	t.after(() => { upstream.closeAllConnections(); upstream.close(); });
	const relay = await boundedModelRelay("http://127.0.0.1:" + port, { timeoutMs: 300 });
	t.after(() => relay.close());
	const send = () => fetch(relay.baseUrl, { method: "POST", signal: AbortSignal.timeout(3000) });
	assert.equal((await send()).status, 502);
	assert.equal((await send()).status, 429);
	assert.equal(relay.requests, 1);
});

test("a late request cannot be charged to the next scenario or transmit rejected data", async t => {
	let received = 0;
	const upstream = createServer((req, res) => { received++; res.writeHead(201); res.end("ok"); });
	const port = await listenIsolated(upstream);
	t.after(() => upstream.close());
	const relay = await boundedModelRelay("http://127.0.0.1:" + port, { model: "local", apiKey: "synthetic",
		observe(body) { if (body.blocked) throw Error("Blocked"); },
	});
	t.after(() => relay.close());
	const send = (token, blocked = false) => fetch(relay.baseUrl + "/v1/messages", {
		method: "POST", headers: { authorization: "Bearer " + token }, body: JSON.stringify({ model: "local", blocked }),
	});
	const prior = relay.token;
	relay.rotate();
	assert.equal((await send(prior)).status, 403);
	assert.equal((await send(relay.token, true)).status, 403);
	assert.equal((await send(relay.token)).status, 201);
	assert.equal(received, 1);
	assert.equal(relay.requests, 1);
	assert.deepEqual(relay.statuses, [201]);
});

test("a live refusal stops later calls and reports only safe diagnostics", async t => {
	let calls = 0;
	const upstream = createServer((req, res) => {
		calls++;
		res.writeHead(429, { "retry-after": "60", "content-type": "application/json" });
		res.end(JSON.stringify({ error: { message: "TPM exceeded for customer private-id", unrelated: "private-key" } }));
	});
	const port = await listenIsolated(upstream);
	t.after(() => upstream.close());
	const relay = await boundedModelRelay("http://127.0.0.1:" + port, { stopOnRefusal: true });
	t.after(() => relay.close());
	const send = () => fetch(relay.baseUrl, { method: "POST" });
	const reply = await send();
	assert.equal(reply.status, 429);
	assert.doesNotMatch(await reply.text(), /private/);
	assert.deepEqual(relay.refusal, { status: 429, category: "tokens per minute", retryAfterSeconds: 60 });
	relay.rotate();
	assert.equal((await send()).status, 429);
	assert.equal(calls, 1);
	assert.equal(relay.requests, 1);
	assert(!relay.exhausted);
});

test("optional live spacing applies across workers without exceeding the deadline", async t => {
	const starts = [];
	const upstream = createServer((req, res) => { starts.push(performance.now()); res.end("ok"); });
	const port = await listenIsolated(upstream);
	t.after(() => upstream.close());
	const relay = await boundedModelRelay("http://127.0.0.1:" + port, { minIntervalMs: 160 });
	t.after(() => relay.close());
	const send = () => fetch(relay.baseUrl, { method: "POST" });
	await Promise.all([send(), send(), send()]);
	assert.equal(starts.length, 3);
	assert(starts[1] - starts[0] >= 120 && starts[2] - starts[1] >= 120, "workers must share the rate limit");
	const limited = await boundedModelRelay("http://127.0.0.1:" + port, { minIntervalMs: 1000, timeoutMs: 500 });
	t.after(() => limited.close());
	assert.equal((await fetch(limited.baseUrl, { method: "POST" })).status, 200);
	assert.equal((await fetch(limited.baseUrl, { method: "POST" })).status, 429);
	assert.equal(limited.requests, 1);
	assert(limited.exhausted);
});
