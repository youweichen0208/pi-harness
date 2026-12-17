import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { testEnv } from "./lib/test-env.mjs";
import test from "node:test";
import { boundedModelRelay } from "./lib/bounded-model-relay.mjs";
import { listenIsolated } from "./lib/isolated-server.mjs";
import { localModel } from "./lib/omp-model-fixture.mjs";
import { createHash } from "node:crypto";

test("live CLI rejects missing authorization, invalid scopes and budget overrides before reading profiles", () => {
	for (const args of [[], ["--suite=advanced"], ["--claude-settings", "--suite=unknown"],
		["--claude-settings", "--min-interval-ms=1.5"], ["--claude-settings", "--min-interval-ms=-5"],
		["--claude-settings", "--min-interval-ms=500000"], ["--claude-settings", "--scenario=unknown"], ["--claude-settings", "--max-requests=61"],
		["--claude-settings", "--max-requests=0"], ["--claude-settings", "--max-requests=NaN"],
		["--claude-settings", "--omp-model=default"], ["--omp-model=../unsafe"], ["--omp-model=bad"],
		["--omp-model=default", "--max-requests=61"], ["--claude-settings", "--wiki", "--suite=advanced"]]) {
		const result = spawnSync(process.execPath, ["tests/omp-live-workbench-test.mjs", ...args], {
			encoding: "utf8", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: "/unused-test-profile", USERPROFILE: "/unused-test-profile" }, timeout: 5000,
		});
		assert.equal(result.status, 1);
		assert.match(result.stderr, /--claude-settings|--omp-model|--suite|--scenario|--max-requests|--min-interval-ms|--wiki/);
		assert.doesNotMatch(result.stderr, /ENOENT|settings\.json/);
	}
});

test("live UI scenarios require an explicit OMP model and open a browser", async () => {
	const { selection } = await import("./lib/omp-options.mjs");
	for (const scenario of ["plan-ui", "goal-ui", "subagents-ui", "diagnostics-ui", "background-ui", "plan-ui,goal-ui"]) {
		const choice = "--scenario=" + scenario;
		assert.throws(() => selection([choice], false), /scenario/);
		assert.throws(() => selection(["--claude-settings", choice], true), /omp-model/);
		assert.equal(selection(["--omp-model=local/sample", choice], true).browser, true);
	}
});

test("live OMP selection resolves only the authorized model and never evaluates settings", async t => {
	const { ompModel, selection } = await import("./lib/omp-options.mjs");
	const root = await mkdtemp(join(tmpdir(), "omp-profile-choice-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const profile = join(root, ".omp", "agent");
	await mkdir(profile, { recursive: true });
	await writeFile(join(profile, "config.yml"), "modelRoles:\n  default: local/qwen4-max:high\n  advisor: other/test\n");
	const provider = {
		baseUrl: "https://example.invalid/compatible/anthropic", apiKey: "synthetic-key", api: "anthropic-messages",
		models: [{ id: "deepseek-v4.1-flash" }, { id: "qwen4-max", reasoning: true, headers: { private: "ignore" } }],
	};
	const save = fields => writeFile(join(profile, "models.yml"), JSON.stringify({ providers: { local: { ...provider, ...fields } } }));
	await save({});
	assert.equal(selection(["--omp-model=default"], true).ompModel, "default");
	assert.throws(() => selection(["--omp-model=default"], false));
	assert.equal(selection(["--fixture-model=qwen4-max"], false).fixtureModel, "qwen4-max");
	const main = await ompModel("default", root);
	assert.deepEqual(main, { provider: "local", model: "qwen4-max", apiKey: provider.apiKey, baseUrl: provider.baseUrl, reasoning: true });
	assert.equal((await ompModel("local/deepseek-v4.1-flash", root)).model, "deepseek-v4.1-flash");
	await assert.rejects(ompModel("local/missing", root), /OMP/);
	for (const invalid of [{ apiKey: "!echo synthetic-key" }, { baseUrl: "http://remote.invalid" }, { api: "openai-completions" },
		{ baseUrl: "https://example.invalid/?key=private" }, { baseUrl: "https://synthetic-key@example.invalid" }]) {
		await save(invalid);
		await assert.rejects(ompModel("default", root), { message: "Expected an OMP Anthropic model, direct credential and HTTPS endpoint" });
	}
	await writeFile(join(profile, "models.yml"), "private-fragment: [");
	await assert.rejects(ompModel("default", root), { message: "Unable to read or parse OMP model settings" });
});

test("the 100-turn run requires an explicit standalone scenario and bounded budget", async () => {
	const { selection } = await import("./lib/omp-options.mjs");
	const args = ["--omp-model=default", "--scenario=soak", "--max-requests=110"];
	assert.equal(selection(args, true).maxRequests, 110);
	for (const invalid of [args.slice(0, 2), [args[0], "--scenario=soak,long", args[2]],
		["--claude-settings", ...args.slice(1)], [args[0], args[1], "--max-requests=111"],
		[args[0], args[1], "--max-requests=100"], [args[0], args[2]]]) {
		assert.throws(() => selection(invalid, true), /--scenario|--max-requests|--omp-model/);
	}
});

test("stability cases require explicit models, capabilities and isolated switch scope", async t => {
	const { advanced, liveCredentials, selection } = await import("./lib/omp-options.mjs");
	const start = ["--omp-model=default", "--scenario=switch"], pair = "--switch-to=local/second";
	assert.equal(advanced.length, 19);
	assert.throws(() => selection([start[0], "--scenario=auto-compact-off"], true), /scenario/);
	assert.throws(() => selection(["--claude-settings", "--scenario=auto-compact"], true), /omp-model/);
	assert.deepEqual(selection(["--scenario=auto-compact-off"], false).names, ["auto-compact-off"]);
	assert.equal(selection([start[0], "--scenario=fallback", pair], true).switchTo, "local/second");
	for (const args of [[start[0], "--scenario=fallback"], ["--claude-settings", "--scenario=fallback", pair],
		[start[0], "--scenario=switch,fallback", pair]]) {
		assert.throws(() => selection(args, true), /--switch-to|--omp-model/);
	}
	const million = ["--omp-model=default", "--scenario=million"];
	assert.equal(selection([...million, "--target-input=993000"], true).targetInput, 993000);
	for (const count of ["0", "nan", "960000.4", "1000000", "995001", "959999"])
		assert.throws(() => selection([...million, "--target-input=" + count], true), /--target-input/);
	assert.throws(() => selection(["--omp-model=default", "--target-input=980000"], true), /--target-input/);
	for (const args of [start, ["--claude-settings", "--scenario=switch", pair], [...start, "--switch-to=default"],
		["--omp-model=default", "--scenario=chat", pair], ["--omp-model=default", "--scenario=chat,switch", pair],
		["--claude-settings", "--scenario=vision"], ["--claude-settings", "--scenario=million"]]) {
		assert.throws(() => selection(args, true), /--switch-to|--omp-model/);
	}
	const root = await mkdtemp(join(tmpdir(), "omp-switch-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const profile = join(root, ".omp", "agent");
	await mkdir(profile, { recursive: true });
	await writeFile(join(profile, "config.yml"), "modelRoles:\n  default: local/one\n");
	const provider = { api: "anthropic-messages", baseUrl: "https://example.invalid", apiKey: "fixture-only",
		models: [{ id: "one", input: ["text", "image"], contextWindow: 1000000, maxTokens: 8192 }, { id: "second", reasoning: true }] };
	await writeFile(join(profile, "models.yml"), JSON.stringify({ providers: { local: provider, other: provider } }));
	const config = async args => liveCredentials(selection(args, true), root);
	for (const target of ["local/one", "other/second"]) await assert.rejects(config([...start, "--switch-to=" + target]), /same provider/);
	const result = await config([...start, pair]);
	assert.deepEqual(result.peer, { model: "second", reasoning: true });
	assert.equal(result.model, "one");
	assert.equal(result.contextWindow, 1000000);
	assert.equal(result.maxTokens, 8192);
	assert.equal(result.vision, true);
	for (const what of ["vision", "million"]) {
		await assert.rejects(config(["--omp-model=local/second", "--scenario=" + what]), /declared/);
	}
});

test("Claude settings accept an env-only primary model and keep explicit model precedence", async t => {
	const root = await mkdtemp(join(tmpdir(), "omp-model-settings-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	await mkdir(join(root, ".claude"));
	const env = {
		ANTHROPIC_BASE_URL: "https://example.invalid/compatible/anthropic",
		ANTHROPIC_AUTH_TOKEN: "synthetic",
		ANTHROPIC_MODEL: "primary[1m]",
		ANTHROPIC_DEFAULT_SONNET_MODEL: "alternate[1m]",
	};
	for (const [model, expected] of [[undefined, "primary"], ["explicit[1M]", "explicit"]]) {
		await writeFile(join(root, ".claude", "settings.json"), JSON.stringify({ env, model }));
		const result = spawnSync(process.execPath, ["--input-type=module", "-e",
			'import { claudeModel } from "./tests/lib/omp-options.mjs"; console.log((await claudeModel()).model);',
		], { encoding: "utf8", env: testEnv({ HOME: root, USERPROFILE: root }), timeout: 5000 });
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim(), expected);
	}
});

test("malformed Claude settings never echo a configuration excerpt", async t => {
	const root = await mkdtemp(join(tmpdir(), "omp-bad-settings-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	await mkdir(join(root, ".claude"));
	await writeFile(join(root, ".claude", "settings.json"), '{"key":private-fragment}');
	for (const args of [["tests/omp-live-workbench-test.mjs"], ["--import", "tsx", "tests/omp-binary-test.mjs"]]) {
		const run = (...extra) => spawnSync(process.execPath, [...args, "--claude-settings", ...extra], {
			encoding: "utf8", env: testEnv({ HOME: root, USERPROFILE: root }), timeout: 10000,
		});
		const invalid = run("--max-requests=61");
		assert.equal(invalid.status, 1);
		assert.match(invalid.stderr, /--max-requests/);
		assert.doesNotMatch(invalid.stderr, /private-fragment|Claude settings/);
		const result = run();
		assert.equal(result.status, 1);
		assert.doesNotMatch(result.stderr + result.stdout, /private-fragment/);
		assert.match(result.stderr, /Claude settings/);
	}
});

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

test("workspace guard distinguishes the full directory from OMP markup and sibling names", async () => {
	const { includesWorkspace } = await import("./lib/omp-suite.mjs");
	const contains = (message, root = "/work") => includesWorkspace(JSON.stringify({ message }), root);
	assert(!contains("<workstation>model</workstation>"));
	assert(!contains("/workspace/file.txt"));
	assert(!contains("/work-other"));
	assert(contains("Located in /work"));
	assert(contains("cwd=/work\n"));
	assert(contains("Reference /work/file.txt"));
	assert(contains("/workspace /work/next"));
	assert(contains("C:\\work\\probe.txt", "C:\\work"));
	assert(contains("C:/work/probe.txt", "C:\\work"));
	assert(!contains("C:\\workstation\\probe.txt", "C:\\work"));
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

async function rejectedSuite(t, names, model) {
	const root = await mkdtemp(join(tmpdir(), "omp-refusal-"));
	t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
	const report = join(root, "refused.json");
	// Exercise the full live error path in a child with synthetic credentials.
	// Do not load the CLI or any Claude settings in this test.
	const code = `import { runSuite } from "./tests/lib/omp-suite.mjs";
		await runSuite({ names: ${JSON.stringify(names)}, maxRequests: 6, report: process.argv[1] },
			${JSON.stringify(model)});`;
	const privateText = /private-record|synthetic-upstream|(?:draft|reviewed)-[a-f0-9]{16}/;
	await assert.rejects(promisify(execFile)(process.execPath, ["--input-type=module", "--eval", code, report],
		{ timeout: 60000, env: testEnv({ HOME: root, USERPROFILE: root }) }), error => {
		assert.equal(error.code, 1);
		assert.doesNotMatch(error.stdout + error.stderr, privateText);
		return true;
	});
	const raw = await readFile(report, "utf8");
	assert.doesNotMatch(raw, privateText);
	return JSON.parse(raw);
}

test("the suite reports a refused scenario, skips remaining cases and never exports the provider body", async t => {
	let requests = 0;
	const upstream = createServer((req, res) => {
		requests++;
		res.writeHead(429, { "retry-after": "45" });
		res.end("request limit for private-record");
	});
	const port = await listenIsolated(upstream);
	t.after(() => upstream.close());
	const summary = await rejectedSuite(t, ["goal", "files"], {
		baseUrl: "http://127.0.0.1:" + port, model: "test-refusal", apiKey: "synthetic-upstream",
	});
	assert.equal(summary.requests, 1);
	assert.equal(requests, 1);
	assert.deepEqual(summary.results.map(r => [r.name, r.status, r.requests, r.upstream]), [
		["goal", "failed", 1, [429]], ["files", "unverified", 0, []],
	]);
	assert.match(summary.results[0].reason, /HTTP 429.*retry after 45s/);
	assert.match(summary.results[1].reason, /Stopped after.*HTTP 429/);
});

test("a correct Playground proposal cannot substitute for the requested output marker", async t => {
	const context = {
		requests: [],
		observeRequest(body) { this.requests.push(body); },
		reply(body, index) {
			if (index > 1) return "2";
			const [proof] = JSON.stringify(body.messages).match(/# proof [a-f0-9]{16}/) ?? [];
			assert(proof, "Expected a frozen Playground draft");
			return { name: "propose_playground_code", input: { code: proof + "\nprint(2)\n", explanation: "Update literal" } };
		},
	};
	const model = await localModel(() => context, "qwen3.8-max");
	t.after(() => model.close());
	const { results: [row] } = await rejectedSuite(t, ["playground"], model);
	if (context.failure) throw context.failure;
	assert.equal(row.status, "failed");
	assert.match(row.reason, /Final answer missing independent verification value/);
	assert.deepEqual(row.upstream, [200, 200]);
	assert.deepEqual(row.tools, ["propose_playground_code"]);
	assert.deepEqual(row.evidence, ["exact restricted tool list at provider", "frozen draft hash, matching proposal and unchanged scratch"]);
});

test("a refusal immediately after reading a file cannot certify the edit or the second read", async t => {
	const context = {
		requests: [],
		observeRequest(body) { this.requests.push(body); },
		reply(_, index) {
			return index === 1 ? { name: "read", input: { path: "case.txt" } } : { httpError: 429, message: "private-record" };
		},
	};
	const model = await localModel(() => context);
	t.after(() => model.close());
	const { results: [row] } = await rejectedSuite(t, ["files"], model);
	if (context.failure) throw context.failure;
	assert.equal(row.status, "failed");
	assert.match(row.reason, /HTTP 429/);
	assert.deepEqual(row.upstream, [200, 429]);
	assert.deepEqual(row.tools, ["read"]);
	assert.deepEqual(row.evidence, ["initial read matched original proof and pending state"]);
});

test("a refused final Wiki turn preserves independently checked writes without passing the scenario", async t => {
	const context = {
		requests: [],
		observeRequest(body) { this.requests.push(body); },
		reply(body, index) {
			const path = "marker.md";
			if (index === 1) return { name: "wiki_read", input: { path } };
			if (index === 4) return { httpError: 429, message: "private-record" };
			const [original] = JSON.stringify(body.messages).match(/draft-[a-f0-9]{16}/) ?? [];
			assert(original, "Expected a real read result before writing");
			const version = createHash("sha256").update(original).digest("hex");
			const text = index === 2 ? original.replace("draft", "reviewed") : "stale";
			return { name: "wiki_write", input: { path, text, version } };
		},
	};
	const model = await localModel(() => context);
	t.after(() => model.close());
	const { results: [wiki, task] } = await rejectedSuite(t, ["wiki-write", "task"], model);
	if (context.failure) throw context.failure;
	assert.equal(wiki.status, "failed");
	assert.match(wiki.reason, /HTTP 429/);
	assert.deepEqual(wiki.upstream, [200, 200, 200, 429]);
	assert.deepEqual(wiki.tools, ["wiki_read", "wiki_write", "wiki_write (error)"]);
	assert.equal(task.status, "unverified");
	assert.equal(task.requests, 0);
	assert.equal(context.requests.length, 4);
	assert(wiki.evidence.includes("versioned write succeeded, stale version rejected, disk unchanged by conflict"));
});
