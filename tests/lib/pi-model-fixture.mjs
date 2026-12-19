import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { listenIsolated } from "./isolated-server.mjs";
import { requestToolNames, toolName } from "./pi-workbench.mjs";

// Script only the provider responses. The SDK must still discover,
// validate, execute and persist every call through the production workbench.
export async function localModel(current, model = "fixture") {
	const server = createServer(async (req, res) => {
		const context = current();
		try {
			req.setEncoding("utf8");
			let raw = "";
			for await (const part of req) raw += part;
			const body = JSON.parse(raw);
			context.observeRequest?.(body, req.headers);
			const index = context.requests.length;
			const answer = await context.reply(body, index);
			assert(answer !== undefined, "Unexpected provider request in " + context.name + " at " + index);
			if (res.destroyed) return;
			if (answer.httpError) {
				res.writeHead(answer.httpError, { "content-type": "application/json", ...answer.headers });
				res.end(JSON.stringify({ type: "error", error: { type: answer.type ?? "invalid_request_error", message: answer.message } }));
				return;
			}
			// Multi-block replies exercise Pi's own stream assembly and parallel
			// dispatch. A fixture may hold a block open for a DOM assertion.
			const parts = answer.blocks ?? [answer];
			const available = requestToolNames(body);
			let structured = false;
			res.writeHead(200, { "content-type": "text/event-stream", ...answer.headers });
			const event = (type, data) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
			const startUsage = {
				input_tokens: answer.inputTokens ?? 500,
				output_tokens: 0,
				...(answer.cacheRead !== undefined && { cache_read_input_tokens: answer.cacheRead }),
				...(answer.cacheWrite !== undefined && { cache_creation_input_tokens: answer.cacheWrite }),
			};
			event("message_start", { message: { id: randomUUID(), type: "message", role: "assistant", model: body.model ?? model, content: [], usage: startUsage } });
			for (const [index, part] of parts.entries()) {
				const tool = typeof part === "object" && "name" in part;
				const name = tool && available.find(name => toolName(name) === part.name);
				if (tool) assert(name, "Tool unavailable: " + part.name + " in " + available);
				const start = block => event("content_block_start", { index, content_block: block });
				const delta = data => event("content_block_delta", { index, delta: data });
				if (tool) {
					structured = true;
					start({ type: "tool_use", id: part.callId ?? "call_" + randomUUID(), name, input: {} });
					delta({ type: "input_json_delta", partial_json: JSON.stringify(part.input) });
				} else if (typeof part.thinking === "string") {
					start({ type: "thinking", thinking: "", signature: "" });
					delta({ type: "thinking_delta", thinking: part.thinking });
					if (part.signature) delta({ type: "signature_delta", signature: part.signature });
				} else {
					const text = typeof part === "string" ? part : part.text;
					start({ type: "text", text: "" });
					if (part.beforeText) {
						// Flush the start event before waiting on its round trip through Pi.
						await new Promise((resolve, reject) => res.write(": checkpoint\n\n", err => err ? reject(err) : resolve()));
						await part.beforeText();
					}
					delta({ type: "text_delta", text });
				}
				if (part.hold) await part.hold;
				if (res.destroyed) return;
				event("content_block_stop", { index });
			}
			if (answer.streamError) {
				event("error", { error: { type: "overloaded_error", message: "529 Overloaded" } });
				res.end();
				return;
			}
			event("message_delta", { delta: { stop_reason: structured ? "tool_use" : answer.stopReason ?? "end_turn" }, usage: { output_tokens: answer.outputTokens ?? 10 } });
			event("message_stop", {}); res.end();
		} catch (error) {
			context.failure = error;
			res.destroy();
		}
	});
	const port = await listenIsolated(server);
	return { model, apiKey: "offline-only", baseUrl: "http://127.0.0.1:" + port, async close() {
		server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
	} };
}
