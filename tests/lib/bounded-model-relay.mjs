import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { listenIsolated } from "./isolated-server.mjs";

function retryAfterSeconds(header) {
	if (!header) return undefined;
	const value = /^\d+(?:\.\d+)?$/.test(header) ? Number(header) : (Date.parse(header) - Date.now()) / 1000;
	return Number.isFinite(value) && value >= 0 ? Math.ceil(value) : undefined;
}

// Do not forward a provider's error body. It may identify the account or
// include request data. Only return an allowlisted category and retry delay.
async function refusalCategory(response) {
	if (response.status !== 429) return response.status === 402 ? "payment required" : "access refused";
	let text = "";
	for await (const bytes of response.body ?? []) {
		text += Buffer.from(bytes).toString("utf8", 0, 8192);
		if (text.length >= 8192) break;
	}
	if (/\btpm\b|tokens? per min|每分钟.{0,8}token/i.test(text)) return "tokens per minute";
	if (/\brpm\b|requests? per min|每分钟.{0,8}请求/i.test(text)) return "requests per minute";
	if (/\b(?:rpd|tpd)\b|per day|daily|每日|日限/i.test(text)) return "daily limit";
	if (/insufficient.quota|insufficient.balance|余额不足|额度耗尽/i.test(text)) return "quota";
	if (/concurren|并发/i.test(text)) return "concurrency";
	if (/overload|capacity|busy|负载|繁忙/i.test(text)) return "capacity";
	return "rate limit";
}

/** One clock and counter for every worker, retry, summary and continuation.
 * With a model selected, only the relay knows the real Anthropic credential. */
export async function boundedModelRelay(baseUrl, { maxRequests = 6, timeoutMs = 90000, model, peerModel, apiKey, observe, injectOverload, minIntervalMs = 0, stopOnRefusal = false } = {}) {
	if (![maxRequests, timeoutMs].every(n => Number.isSafeInteger(n) && n > 0) || timeoutMs > 2147483647) throw Error("Invalid evaluation budget");
	if (!Number.isSafeInteger(minIntervalMs) || minIntervalMs < 0) throw Error("Invalid request spacing");
	const target = new URL(baseUrl), deadline = Date.now() + timeoutMs;
	const controllers = new Set(), statuses = [];
	let token = randomUUID(), requests = 0, rejected = 0, exhausted = false;
	let refusal, nextTime = 0;
	const server = createServer(async (req, res) => {
		const deny = status => { rejected++; res.writeHead(status).end(status === 429 ? "Evaluation budget exhausted" : "Invalid evaluation request"); };
		const lease = token;
		let incoming, slot;
		try { incoming = new URL(req.url, "http://localhost"); } catch { return deny(400); }
		if (req.method !== "POST") return deny(405);
		if (model && (incoming.pathname !== "/v1/messages" || req.headers["x-api-key"] !== token && req.headers.authorization !== "Bearer " + token)) return deny(403);
		const controller = new AbortController(); controllers.add(controller);
		res.once("close", () => { if (!res.writableFinished) controller.abort(); });
		const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
		try {
			const chunks = [];
			for await (const part of req) chunks.push(part);
			const body = Buffer.concat(chunks);
			let payload;
			if (model) {
				try { payload = JSON.parse(body); } catch { return deny(400); }
				if (payload?.model !== model && (!peerModel || payload?.model !== peerModel)) return deny(403);
			}
			const url = new URL(target);
			url.pathname = target.pathname.replace(/\/$/, "") + incoming.pathname;
			url.search = incoming.search;
			const headers = { ...req.headers };
			for (const name of ["host", "connection", "content-length", "transfer-encoding"]) delete headers[name];
			if (model) {
				if (headers.authorization) headers.authorization = "Bearer " + apiKey;
				if (headers["x-api-key"]) headers["x-api-key"] = apiKey;
			}
			if (refusal) return deny(refusal.status);
			if (minIntervalMs) {
				// Reserve a time, never a paid request. A cancelled wait costs nothing.
				const now = Date.now(), start = Math.max(nextTime, now);
				if (start >= deadline) { exhausted = true; return deny(429); }
				nextTime = start + minIntervalMs;
				if (start > now) await delay(start - now, undefined, { signal: controller.signal });
				if (refusal) return deny(refusal.status);
			}
			// Check and reserve synchronously after the last await. Concurrent streams
			// must not both see the final slot (including a cancelled child turn).
			if (requests >= maxRequests || Date.now() >= deadline) { exhausted = true; return deny(429); }
			if (lease !== token) return deny(403);
			if (controller.signal.aborted || res.destroyed) return;
			// A controlled network-failure test can fail the stream before the
			// first visible token. No successful answer is synthesized and the
			// local error is never forwarded or counted as an upstream call.
			if (injectOverload?.()) {
				res.writeHead(200, { "content-type": "text/event-stream" });
				const event = (type, data) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
				event("message_start", { message: { id: randomUUID(), type: "message", role: "assistant", model,
					content: [], usage: { input_tokens: 0, output_tokens: 0 } } });
				event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
				event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "" } });
				event("content_block_stop", { index: 0 });
				event("error", { error: { type: "overloaded_error", message: "529 Overloaded" } });
				res.end();
				return;
			}
			try { observe?.(payload); } catch { return deny(403); }
			slot = requests++;
			statuses.push("pending");
			const response = await fetch(url, { method: "POST", headers, body, signal: controller.signal, redirect: "error" });
			statuses[slot] = response.status;
			if (stopOnRefusal && [401, 402, 403, 429].includes(response.status)) {
				refusal ??= { status: response.status, category: "provider refusal", retryAfterSeconds: retryAfterSeconds(response.headers.get("retry-after")) };
				refusal.category = await refusalCategory(response);
				res.writeHead(response.status, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: { message: refusal.category } }));
				return;
			}
			res.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "application/json" });
			if (!response.body) { res.end(); return; }
			await pipeline(response.body, res, { signal: controller.signal });
		} catch {
			if (slot !== undefined && statuses[slot] === "pending") {
				statuses[slot] = controller.signal.aborted ? "cancelled" : "upstream error";
			}
			if (!res.destroyed && !res.writableEnded) {
				if (!res.headersSent) res.writeHead(502);
				res.end("Evaluation upstream failed");
			}
		}
		finally { clearTimeout(timer); controllers.delete(controller); }
	});
	const port = await listenIsolated(server);
	return {
		baseUrl: `http://127.0.0.1:${port}`, deadline,
		minIntervalMs,
		get refusal() { return refusal; },
		get token() { return token; },
		get statuses() { return statuses.slice(); },
		rotate() {
			token = randomUUID();
			for (const c of controllers) c.abort();
		},
		get requests() { return requests; },
		get rejected() { return rejected; },
		get exhausted() { return exhausted || Date.now() >= deadline; },
		async close() { for (const c of controllers) c.abort(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
	};
}
