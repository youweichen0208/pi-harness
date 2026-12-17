// No real keys or external requests. A test must prove inference, not accept an
// HTTP login page, a redirect, a partial stream, or an error wrapped in 200.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { testPiModel } from "../dist/server/pi/model-test.js";
import { configuredProviders } from "../dist/server/pi/model-config.js";
import { writeProfile } from "./lib/pi-profile.mjs";
import { listenIsolated } from "./lib/isolated-server.mjs";

const profile = mkdtempSync(join(tmpdir(), "pi-probe-"));
const file = join(profile, "models.json"), key = randomUUID();
let count = 0, mode = "ok";
const server = createServer(async (req, res) => {
	count++;
	let raw = "";
	for await (const part of req) raw += part;
	const body = JSON.parse(raw);
	assert.equal(req.method, "POST");
	assert.equal(req.url, "/v1/chat/completions");
	assert.equal(req.headers.authorization, "Bearer " + key);
	assert.equal(body.model, "chat");
	assert.equal(body.messages.length, 1);
	assert(body.messages[0].content.length < 20);
	assert(body.max_tokens <= 16 && !body.tools);
	if (typeof mode === "number") return res.writeHead(mode).end(JSON.stringify({ error: { message: key } }));
	if (mode === "redirect") return res.writeHead(307, { Location: "/other" }).end();
	if (mode === "html") return res.end("<html>Sign in</html>");
	if (mode === "large") return res.end(" ".repeat(70000) + JSON.stringify({ choices: [{ message: {} }] }));
	if (mode === "error") return res.end(JSON.stringify({ error: { message: key } }));
	if (mode === "empty") return res.end(JSON.stringify({ choices: [{ message: {} }] }));
	if (mode === "broken-stream") return res.end('data: {"choices":[{"delta":{},"finish_reason":null}]}\n\ndata: [DONE]\n\n');
	if (mode === "stream-error") return res.end('data: {"error":{"message":"failed"}}\n\ndata: [DONE]\n\n');
	if (mode === "timeout") return res.write(" ");
	return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }));
});
try {
	const baseUrl = "http://127.0.0.1:" + await listenIsolated(server) + "/v1";
	const api = "openai-completions", settings = { api, baseUrl, apiKey: key, models: [{ id: "chat", name: "Chat" }] };
	const save = entry => writeProfile(profile, { providers: { fixture: entry } });
	save(settings);
	const original = readFileSync(file, "utf8");
	const req = { type: "omp_test_model", requestId: randomUUID(), conversationId: randomUUID(), provider: "fixture", modelId: "chat" };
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
	const before = count;
	for (const partial of [
		{ provider: "__proto__" }, { modelId: "other" }, { modelId: "chat\n" },
		{ connection: { api, baseUrl: baseUrl + "/different" } },
		{ connection: { api: "openai-responses", baseUrl } },
		{ connection: { api, baseUrl: baseUrl + "?key=" + key, apiKey: key } },
		{ connection: { api, baseUrl, apiKey: "!false" } },
	]) assert.notEqual((await probe(partial)).status, "ok");
	for (const apiKey of ["!false", "$TEST_KEY", "TEST_API_KEY"]) {
		save({ ...settings, apiKey });
		assert.equal((await probe()).status, "credentials");
	}
	save({ ...settings, headers: { "X-Secret": "!false" } });
	assert.equal((await probe()).status, "credentials");
	save({ ...settings, baseUrl: baseUrl + "?key=" + key });
	assert.deepEqual(configuredProviders(profile), []);
	assert.equal((await probe()).status, "credentials");
	assert.equal(count, before, "never route stored keys to a user-edited endpoint or resolve arbitrary credentials");
	console.log("PASS model checks validate replies, bound latency, reject redirects and protect credentials");
} finally {
	server.closeAllConnections();
	await new Promise(resolve => server.close(resolve));
	rmSync(profile, { recursive: true, force: true });
}
