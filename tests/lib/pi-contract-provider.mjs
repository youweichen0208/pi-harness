import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { listenIsolated } from "./isolated-server.mjs";

/** The provider is the only simulated part. Retain requests in memory for assertions. */
export async function scriptedProvider() {
	const requests = [];
	let failures = [];
	const server = createServer(async (req, res) => {
		try {
			req.setEncoding("utf8");
			let raw = "";
			for await (const chunk of req) raw += chunk;
			const body = JSON.parse(raw);
			requests.push(body);
			const result = await fixture.reply(body, requests.length, req.headers);
			if (res.destroyed) return;
			if (!result) throw Error("Unscripted model request");
			res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
			const reply = typeof result === "string" ? { text: result } : result;
			if (body.model === "qwen-4-max") anthropic(res, body.model, reply);
			else await openai(res, body.model, reply);
		} catch (error) { failures.push(error); res.destroy(); }
	});
	const port = await listenIsolated(server);
	const baseUrl = "http://127.0.0.1:" + port;
	const fixture = {
		baseUrl, requests,
		models: {
			providers: {
				fixture: { api: "openai-completions", baseUrl: baseUrl + "/v1", apiKey: "fixture-only",
					models: [{ id: "fixture-chat", name: "Fixture", input: ["text", "image"], contextWindow: 128000, maxTokens: 4096 }] },
				vision: { api: "anthropic-messages", baseUrl, apiKey: "fixture-only",
					models: [{ id: "qwen-4-max", name: "Qwen 4 Max", input: ["text", "image"], contextWindow: 128000, maxTokens: 4096 }] },
			},
		},
		reply: () => "ok",
		async close() {
			server.closeAllConnections();
			await new Promise(resolve => server.close(resolve));
			if (failures.length) throw new AggregateError(failures, "Loopback model failed");
		},
	};
	return fixture;
}

async function openai(res, model, { text, calls, continuation }) {
	const id = "chatcmpl-" + randomUUID();
	const chunk = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({
		id, object: "chat.completion.chunk", model, created: Math.floor(Date.now() / 1000),
		choices: [{ index: 0, delta, finish_reason }],
		...(finish_reason && { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
	}) + "\n\n");
	chunk({ role: "assistant", content: text, tool_calls: calls?.map(({ id, name, input }, index) => ({
		index, id, type: "function", function: { name, arguments: JSON.stringify(input) },
	})) });
	// Tests can wait until the first partial is visible before streaming more.
	if (continuation) chunk({ content: await continuation() });
	chunk({}, calls ? "tool_calls" : "stop");
	res.end("data: [DONE]\n\n");
}

function anthropic(res, model, { text, calls }) {
	const event = (type, data) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
	event("message_start", { message: { id: randomUUID(), type: "message", role: "assistant", model,
		content: [], usage: { input_tokens: 12, output_tokens: 0 } } });
	for (const [index, call] of (calls ?? [null]).entries()) {
		event("content_block_start", { index, content_block: call
			? { type: "tool_use", id: call.id, name: call.name, input: {} }
			: { type: "text", text: "" } });
		event("content_block_delta", { index, delta: call
			? { type: "input_json_delta", partial_json: JSON.stringify(call.input) } : { type: "text_delta", text } });
		event("content_block_stop", { index });
	}
	event("message_delta", { delta: { stop_reason: calls ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } });
	event("message_stop", {});
	res.end();
}
