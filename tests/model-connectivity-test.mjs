// No real keys or external requests. A test must prove inference, not accept an
// HTTP login page, a redirect, a partial stream, or an error wrapped in 200.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { testPiModel } from "../dist/server/pi/model-test.js";
import { configuredProviders } from "../dist/server/pi/model-config.js";
import { closeModels } from "../dist/server/pi/models.js";
import { writeProfile } from "./lib/pi-profile.mjs";
import { listenIsolated } from "./lib/isolated-server.mjs";

const profile = mkdtempSync(join(tmpdir(), "pi-probe-"));
const file = join(profile, "models.json"), key = randomUUID();
const envName = "PI_HARNESS_MODEL_TEST_KEY";
let count = 0, mode = "ok";
let expectedKey = key, expectedModel = "chat", expectedHeader, expectedPath = "/v1/chat/completions";
const requests = [];
const server = createServer(async (req, res) => {
	count++;
	let raw = "";
	for await (const part of req) raw += part;
	if (req.url === "/other") {
		requests.push({ url: req.url, headers: req.headers });
		return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "redirected" } }] }));
	}
	const body = JSON.parse(raw);
	requests.push({ url: req.url, headers: req.headers, body });
	assert.equal(req.method, "POST");
	assert.equal(req.url, expectedPath);
	assert.equal(req.headers.authorization, "Bearer " + expectedKey);
	assert.equal(req.headers["x-test-header"], expectedHeader);
	assert.equal(body.model, expectedModel);
	assert.equal(body.messages.length, 1);
	assert(body.messages[0].content.length < 20);
	assert((body.max_tokens ?? body.max_completion_tokens) <= 16 && !body.tools);
	if (mode === "compat") {
		assert.equal(body.max_tokens, 16);
		assert.equal(body.max_completion_tokens, undefined);
	}
	if (mode === "edited") {
		assert.equal(req.headers["x-secret"], undefined);
		assert.equal(body.max_completion_tokens, 16);
		assert.equal(body.max_tokens, undefined);
	}
	if (typeof mode === "number") return res.writeHead(mode).end(JSON.stringify({ error: { message: expectedKey } }));
	if (mode === "redirect") return res.writeHead(307, { Location: "/other" }).end();
	if (mode === "html") return res.end("<html>Sign in</html>");
	if (mode === "large") return res.end(" ".repeat(70000) + JSON.stringify({ choices: [{ message: {} }] }));
	if (mode === "error") return res.end(JSON.stringify({ error: { message: expectedKey } }));
	if (mode === "empty") return res.end(JSON.stringify({ choices: [{ message: {} }] }));
	if (mode === "broken-stream") return res.end('data: {"choices":[{"delta":{},"finish_reason":null}]}\n\ndata: [DONE]\n\n');
	if (mode === "stream-error") return res.end('data: {"error":{"message":"failed"}}\n\ndata: [DONE]\n\n');
	if (mode === "timeout") return res.write(" ");
	return res.end('data: {"choices":[{"delta":{"role":"assistant","content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\ndata: [DONE]\n\n');
});
try {
	const baseUrl = "http://127.0.0.1:" + await listenIsolated(server) + "/v1";
	const api = "openai-completions", settings = { api, baseUrl, apiKey: key, models: [{ id: "chat", name: "Chat" }] };
	const save = entry => writeProfile(profile, { providers: { fixture: entry } });
	save(settings);
	const original = readFileSync(file, "utf8");
	const req = { type: "pi_test_model", requestId: randomUUID(), conversationId: randomUUID(), provider: "fixture", modelId: "chat" };
	const probe = (partial = {}, signal) => testPiModel(profile, { ...req, ...partial }, signal);
	assert.deepEqual(configuredProviders(profile), [{ provider: "fixture", api, baseUrl, modelIds: ["chat"] }]);
	for (const [response, status] of [["ok", "ok"], [401,"auth"], [403,"auth"], [404,"missing"], [429,"limited"], [500,"http"],
		["redirect","network"], ["html","response"], ["large","response"], ["error","response"], ["empty","response"], ["broken-stream","response"], ["stream-error","response"], ["timeout","timeout"]]) {
		mode = response;
		const result = await probe({}, mode === "timeout" ? AbortSignal.timeout(150) : undefined);
		assert.equal(result.status, status, String(mode));
		assert(!JSON.stringify(result).includes(key));
		if (typeof mode === "number") assert.equal(result.httpStatus, mode);
	}
	assert.equal(count, 14, "no redirects or automatic retries");
	assert.equal(readFileSync(file, "utf8"), original, "testing cannot edit settings");
	mode = "ok";
	assert.equal((await probe({ connection: { api, baseUrl } })).status, "ok");
	assert.equal((await probe({ connection: { api, baseUrl: baseUrl + "/" } })).status, "ok", "trailing slash still reuses saved route");

	// Saved references and OAuth use the same ModelRuntime resolution as chat.
	process.env[envName] = key;
	save({ ...settings, apiKey: "$" + envName });
	assert.equal((await probe()).status, "ok", "saved environment API key");
	save({ ...settings, apiKey: `!printf ${key}` });
	assert.equal((await probe()).status, "ok", "saved command API key");

	mode = "compat";
	expectedHeader = "header-ok";
	save({ ...settings, headers: { "X-Test-Header": expectedHeader }, compat: { maxTokensField: "max_tokens" } });
	assert.equal((await probe()).status, "ok", "saved custom headers and compatibility settings");
	mode = "ok";
	expectedHeader = undefined;

	const oauthAccess = randomUUID(), oauthProfile = join(profile, "auth.json");
	writeFileSync(oauthProfile, JSON.stringify({ openai: { type: "oauth", access: oauthAccess, refresh: "unused-refresh", expires: Date.now() + 600_000 } }), { mode: 0o600 });
	const oauthBefore = readFileSync(oauthProfile, "utf8");
	writeProfile(profile, { providers: { openai: { ...settings, apiKey: undefined } } });
	expectedKey = oauthAccess;
	assert.equal((await probe({ provider: "openai" })).status, "ok", "saved OAuth access token");
	assert.equal(readFileSync(oauthProfile, "utf8"), oauthBefore, "a valid-token probe cannot rewrite OAuth credentials");
	expectedKey = key;

	// Literal-key drafts are isolated and never persist credentials.
	const draftKey = randomUUID();
	save({ ...settings, apiKey: "$" + envName });
	expectedKey = draftKey;
	assert.equal((await probe({ connection: { api, baseUrl, apiKey: draftKey } })).status, "ok", "literal draft key");
	expectedModel = "draft-model";
	assert.equal((await probe({ provider: "draft", modelId: expectedModel, connection: { api, baseUrl, apiKey: draftKey } })).status, "ok", "unsaved provider draft");
	expectedModel = "chat";

	// An exact draft inherits non-secret request behavior, while an edited endpoint does not.
	mode = "compat";
	expectedHeader = "header-ok";
	save({ ...settings, headers: { "X-Test-Header": expectedHeader, "X-Secret": "saved-secret" }, compat: { maxTokensField: "max_tokens" } });
	assert.equal((await probe({ connection: { api, baseUrl, apiKey: draftKey } })).status, "ok", "exact draft retains headers/compat");
	assert.equal((await probe({ connection: { api, baseUrl: baseUrl + "/", apiKey: draftKey } })).status, "ok", "trailing slash draft keeps exact headers/compat");
	mode = "edited";
	expectedHeader = undefined;
	expectedPath = "/alt/v1/chat/completions";
	assert.equal((await probe({ connection: { api, baseUrl: baseUrl.replace("/v1", "/alt/v1"), apiKey: draftKey } })).status, "ok", "edited draft excludes saved headers/compat");
	mode = "ok";
	expectedPath = "/v1/chat/completions";
	expectedKey = key;

	const beforeInvalid = count;
	for (const partial of [
		{ provider: "__proto__" }, { modelId: "other" }, { modelId: "chat\n" },
		{ connection: { api, baseUrl: baseUrl + "/different" } },
		{ connection: { api: "openai-responses", baseUrl } },
		{ connection: { api, baseUrl: baseUrl + "?key=" + key, apiKey: key } },
		{ connection: { api, baseUrl, apiKey: "!false" } },
	]) assert.notEqual((await probe(partial)).status, "ok");
	assert.equal(count, beforeInvalid, "invalid input and edited saved-credential routes make no request");

	for (const entry of [
		{ ...settings, apiKey: "!false" },
		{ ...settings, apiKey: "$PI_HARNESS_MODEL_TEST_MISSING" },
		{ ...settings, headers: { "X-Secret": "!false" } },
	]) {
		save(entry);
		assert.equal((await probe()).status, "credentials");
	}
	assert.equal(count, beforeInvalid, "failed saved credential resolution makes no request");
	save({ ...settings, baseUrl: baseUrl + "?key=" + key });
	assert.deepEqual(configuredProviders(profile), []);
	assert.notEqual((await probe()).status, "ok");
	assert.equal(count, beforeInvalid, "unsafe endpoints make no request");
	assert(!requests.some(request => request.url === "/other"), "redirects are never followed");
	console.log("PASS ModelRuntime model checks validate replies, auth/headers/compat, bound latency, reject redirects and protect credentials");
} finally {
	delete process.env[envName];
	server.closeAllConnections();
	await new Promise(resolve => server.close(resolve));
	await closeModels();
	rmSync(profile, { recursive: true, force: true });
}
