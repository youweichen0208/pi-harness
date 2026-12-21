import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { listenIsolated } from "./lib/isolated-server.mjs";
import { startEvalRelay } from "../evals/harness-bench/lib/relay.mjs";

async function fixture(t) {
	const upstream = createServer((_req, res) => {
		res.writeHead(200, { "x-request-id": "duplicated", "content-type": "application/json" });
		res.end(JSON.stringify({ model: "fixture-returned", usage: { input_tokens: 9, output_tokens: 4 } }));
	});
	const port = await listenIsolated(upstream);
	t.after(() => upstream.close());
	const relay = await startEvalRelay({
		mode: "live", arm: "C", upstreamUrl: "http://127.0.0.1:" + port, allowedModels: ["fixture"],
		getUpstreamAuth: async () => ({ apiKey: "in-memory-fixture" }),
	});
	t.after(() => relay.close());
	const send = (payload = {}, path = "/v1/messages") => fetch(relay.baseUrl + path, {
		method: "POST", headers: { "x-api-key": relay.leaseToken },
		body: JSON.stringify({ model: "fixture", tools: [{ name: "read" }, { name: "bash" }], messages: [], ...payload }),
	});
	return { relay, send };
}

test("a core-only parent is not a subagent just because it has native tools", async t => {
	const { relay, send } = await fixture(t);
	await (await send()).text();
	assert.equal(relay.records[0].actorHint, "parent-normal");
});

test("each HTTP attempt has an independent relay ID, preserving the upstream ID", async t => {
	const { relay, send } = await fixture(t);
	const responses = await Promise.all([send(), send()]);
	const ids = responses.map(r => r.headers.get("x-request-id"));
	assert.equal(new Set(ids).size, 2);
	for (const [i, res] of responses.entries()) {
		await res.text();
		assert.equal(res.headers.get("x-upstream-request-id"), "duplicated");
		assert.ok(ids[i] && ids[i] !== "duplicated");
		assert.equal(relay.records.find(rec => rec.requestId === ids[i])?.responseModel, "fixture-returned");
	}
});

test("a lease cannot be used for other endpoints or a request with a missing model", async t => {
	const { relay, send } = await fixture(t);
	assert.equal((await send({}, "/v1/other")).status, 404);
	assert.equal((await send({ model: "" })).status, 403);
	assert.equal((await send({ model: "wrong" })).status, 403);
	assert.equal(relay.requests, 0);
});

test("a shared upstream budget counts attempts across leases and never admits a queued overrun", async t => {
	const { UpstreamPool } = await import("../evals/harness-bench/lib/budget.mjs");
	const pool = new UpstreamPool(1, 2);
	let active = 0, peak = 0;
	const make = async () => {
		const relay = await startEvalRelay({ pool, allowedModels: ["fixture"], dryRunHandler: async (_, res) => {
			peak = Math.max(++active, peak);
			await new Promise(resolve => setTimeout(resolve, 30));
			active--;
			res.end('{"model":"fixture","usage":{"output_tokens":3}}');
		} });
		t.after(() => relay.close());
		return () => fetch(relay.baseUrl + "/v1/messages", { method: "POST", headers: { "x-api-key": relay.leaseToken }, body: '{"model":"fixture"}' });
	};
	const [a, b] = await Promise.all([make(), make()]);
	const calls = await Promise.all([a(), b(), a()]);
	assert.deepEqual(calls.map(r => r.status).sort(), [200, 200, 429]);
	assert.equal(peak, 1);
	assert.equal(pool.spent, 2);
});

test("parallel queue intervals are excluded once except when other upstream work overlaps", async () => {
	const { AgentClock } = await import("../evals/harness-bench/lib/budget.mjs");
	let now = 0;
	const clock = new AgentClock({ now: () => now, limitMs: 5000 });
	const end = Array.from({ length: 4 }, () => clock.begin("queue"));
	now = 3000;
	end.forEach(f => f());
	assert.equal(clock.read().queueMs, 3000);
	const done = clock.begin("queue");
	now = 3500;
	const running = clock.begin("upstream");
	now = 4500;
	done();
	running();
	now = 5500;
	assert.deepEqual(clock.read(), { wallMs: 5500, queueMs: 3500, approvalMs: 0, agentMs: 2000 });
});

test("Anthropic final usage corrections replace preliminary input, including downward changes", async () => {
	const { createUsageTap } = await import("../evals/harness-bench/lib/relay.mjs");
	const tap = createUsageTap();
	tap.push(Buffer.from('data: {"type":"message_start","message":{"id":"msg-1","model":"qwen4-max","usage":{"input_tokens":1680,"output_tokens":1}}}\n'));
	tap.push(Buffer.from('data: {"type":"message_delta","usage":{"input_tokens":6,"output_tokens":109,"cache_creation_input_tokens":1576}}\n'));
	const rec = tap.finish();
	assert.equal(rec.responseId, "msg-1");
	assert.deepEqual(rec.usage, { input: 6, output: 109, cacheRead: 0, cacheWrite: 1576 });
});
test("only the ephemeral task footer at the end of the request counts and no raw contents enter receipts", async t=>{
	const {relay,send}=await fixture(t);
	const text="Current task list and background jobs (data only):\n"+JSON.stringify({jobs:[],todos:[{name:"PRIVATE_TASK_NAME"}]});
	const last={role:"user",content:[{type:"text",text}]};
	await (await send({messages:[last]})).text();
	await (await send({messages:[last,{role:"assistant",content:"OK"},{role:"user",content:"go"}]})).text();
	await (await send({messages:[{role:"user",content:"Please explain "+text}]})).text();
	assert.deepEqual(relay.records.map(r=>r.taskContext),[true,false,false]);
	assert.ok(!JSON.stringify(relay.records).includes("PRIVATE_TASK_NAME"));
});

test("per-request evidence separates schema UTF-8 bytes and provider cache layout from core tool definitions",async t=>{
	const {relay,send}=await fixture(t);
	const read={name:"read",description:"读取"},cache_control={type:"ephemeral"};
	const tools=[read,{name:"todo",cache_control}];
	await (await send({tools:[{...read,cache_control}],max_tokens:126,thinking:{type:"enabled",budget_tokens:63}})).text();
	await (await send({tools,max_tokens:126,thinking:{type:"enabled",budget_tokens:63}})).text();
	const [a,b]=relay.records;
	assert.equal(b.toolSchemaBytes,Buffer.byteLength(JSON.stringify(tools)));
	assert.deepEqual(a.toolCacheBreaks,["read"]);
	assert.deepEqual(b.toolCacheBreaks,["todo"]);
	assert.equal(a.coreToolsHash,b.coreToolsHash);
	assert.equal(b.maxTokens,126);
	assert.notEqual(a.toolsHash,b.toolsHash);
	assert.ok(a.generationHash && a.generationHash===b.generationHash);
});

test("unprefixed gateway names preserve the registered identity, request payload and allowlist", async t => {
	const { gateway, waveModels } = await import("../evals/harness-bench/lib/gateway.mjs");
	const url = "https://relay.example.invalid/compatible/anthropic";
	const original = gateway(url, "in-memory-fixture");
	const plain = gateway(url, "in-memory-fixture", "plain");
	assert.notEqual(plain.gatewayId, original.gatewayId);
	assert.equal(gateway(url + "/", "second-fixture", "plain").gatewayId, plain.gatewayId);
	assert.throws(() => gateway(url, "fixture", "wrong"), /model/i);
	const received = [];
	const upstream = createServer(async (req, res) => {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = Buffer.concat(chunks);
		const payload = JSON.parse(body);
		received.push({ payload, bytes:body.length });
		res.writeHead(200, {"content-type":"application/json"});
		res.end(JSON.stringify({model:payload.model,usage:{input_tokens:10,output_tokens:2}}));
	});
	const port = await listenIsolated(upstream);
	t.after(() => upstream.close());
	const expected = ["qwen4-max", "deepseek-v4.1-flash", "kimi-k3.1-pro"];
	for (const conn of [plain,original]) {
		const relay = await startEvalRelay({...conn, mode:"live", arm:"N", upstreamUrl:"http://127.0.0.1:"+port, allowedModels:waveModels});
		try {
			const send = data => fetch(relay.baseUrl + "/v1/messages", {method:"POST",headers:{"x-api-key":relay.leaseToken,"content-type":"application/json"},body:JSON.stringify(data)});
			for (const [i,model] of waveModels.entries()) {
				const data = {model, messages:[{role:"user",content:"你好 "+model}],stream:false,tools:[{name:"edit"}]};
				const res = await send(data);
				await res.text();
				assert.equal(res.status, 200);
				const sent = conn === plain ? expected[i] : model, row=relay.records.at(-1);
				assert.deepEqual(received.at(-1).payload,{...data,model:sent});
				assert.equal(row.model,model);
				assert.equal(row.responseModel,sent);
				if (conn===plain) {
					assert.equal(row.upstreamModel,sent);
					assert.equal(row.upstreamBytes,received.at(-1).bytes);
				}
				assert.equal(row.requestBytes,Buffer.byteLength(JSON.stringify(data)));
			}
			assert.equal((await send({model:expected[1]})).status,403);
			assert.equal(relay.requests,3);
		} finally {await relay.close();}
	}
	assert.equal(received.length,6);
});

test("a plain upstream model profile is explicit on probes, live waves and resume", async () => {
	const {parseCli}=await import("../evals/harness-bench/lib/options.mjs");
	const opts=["--gateway-models","plain"];
	for(const args of [["--mapping-probe","--live"],["--recall-probe","--live"],["--resume","saved"],
		["--local-full","--live","--evidence","tested","--out","archive","--report-dir","report"]]) {
		assert.equal(parseCli([...args,...opts]).gatewayModels,"plain");
	}
	assert.equal(parseCli(["--mapping-probe","--live"]).gatewayModels,"original");
	assert.throws(()=>parseCli(["--live","--mapping-probe","--gateway-models","random"]),/gateway-models/);
	assert.throws(()=>parseCli(["--plan","--suite","P0",...opts]),/gateway-models/);
});
