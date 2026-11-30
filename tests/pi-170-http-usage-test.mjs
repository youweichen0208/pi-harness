/** Independent HTTP counts versus native callbacks, Trace and Usage. No paid calls. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { listenIsolated } from "./lib/isolated-server.mjs";
import { scrubHostEnv } from "./lib/test-env.mjs";
import { ExecutionTraceSession } from "../dist/server/execution-trace.js";
scrubHostEnv();
const { stream } = await import(new URL("./api/openai-completions.js", import.meta.resolve("@earendil-works/pi-ai")));
let mode = "retry", attempts = 0;
const server = createServer(async (req, res) => {
	for await (const _ of req) { /* drain */ }
	attempts++;
	if (mode === "failure" || (mode === "retry" && attempts === 1)) {
		res.writeHead(503, { "content-type": "application/json", "retry-after": "0" });
		res.end(JSON.stringify({ error: { message: "fixture unavailable" } })); return;
	}
	res.writeHead(200, { "content-type": "text/event-stream" });
	res.write(`data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: null }] })}\n\n`);
	if (mode === "cancel") { req.on("close", () => res.end()); return; }
	if (mode === "partial") { res.write(`data: ${JSON.stringify({ id: "fixture", choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })}\n\n`); setTimeout(() => res.destroy(), 10); return; }
	res.end(`data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, completion_tokens_details: { reasoning_tokens: 5 } } })}\n\ndata: [DONE]\n\n`);
});
const port = await listenIsolated(server);
try {
	for (mode of ["success", "retry", "failure", "cancel", "partial"]) {
		attempts = 0;
		const callbacks = [];
		const trace = new ExecutionTraceSession(mode);
		trace.promptAccepted("conversation", mode, "started");
		trace.observe({ type: "agent_start" }, "conversation");
		trace.beforeProviderRequest();
		const controller = new AbortController();
		const result = await stream({ id: "fixture", name: "Fixture", api: "openai-completions", provider: "fixture", baseUrl: `http://127.0.0.1:${port}`, reasoning: false, input: ["text"], contextWindow: 32000, maxTokens: 4096, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }, { messages: [{ role: "user", content: "fixture", timestamp: 1 }] }, {
			apiKey: "fixture", maxRetries: 1, signal: controller.signal,
			onResponse(response) { callbacks.push(response.status); trace.afterProviderResponse(response.status); if (mode === "cancel") controller.abort(); },
		}).result();
		const report = trace.report();
		assert.equal(report.coverage.provider_requests_total, 1);
		assert.deepEqual(report.runs[0].requests[0].responseAttempts.map(a => a.status), callbacks);
		assert.equal(attempts, mode === "retry" || mode === "failure" ? 2 : 1);
		assert.deepEqual(callbacks, mode === "retry" ? [503, 200] : mode === "failure" ? [503, 503] : [200]);
		if (mode === "success" || mode === "retry") {
			assert.equal(result.usage.output, 20);
			assert.equal(result.usage.totalTokens, 120);
			assert.equal(result.usage.cost.total, .00014);
		} else {
			assert.notEqual(result.stopReason, "stop");
			if (mode === "partial") assert.equal(result.usage.cost.total, .00014, "reported partial usage survives a broken stream");
		}
		console.log(`PASS ${mode}: ${attempts} HTTP attempts, ${callbacks.length} callbacks, one SDK request, native cost ${result.usage.cost.total}`);
	}
} finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
