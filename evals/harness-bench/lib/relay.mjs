import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { AgentClock, UpstreamPool } from "./budget.mjs";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { listenIsolated } from "../../../tests/lib/isolated-server.mjs";

export const digest = value => createHash("sha256").update(typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest("hex");

function parseRequestMetrics(payload) {
	if (!payload || typeof payload !== "object") {
		return { model: "", toolCount: 0, toolNames: [], toolSchemaChars: 0, systemPromptChars: 0, messageCount: 0, actorHint: "unknown" };
	}
	const tools = Array.isArray(payload.tools) ? payload.tools : [];
	const toolNames = tools.map(t => t?.name ?? t?.function?.name ?? "").filter(Boolean);
	const toolSchemaChars = tools.length ? JSON.stringify(tools).length : 0;
	const core = tools.filter(t=>["read","bash","edit","write"].includes(t?.name)).map(({cache_control,...t})=>t);
	const generation = ["max_tokens","max_output_tokens","thinking","temperature","top_p","top_k","output_config","tool_choice"]
		.map(k=>[k,payload[k]]);
	const sys = payload.system ?? payload.instructions ?? "";
	const systemPromptChars = typeof sys === "string" ? sys.length : Array.isArray(sys) ? JSON.stringify(sys).length : 0;
	const messages = Array.isArray(payload.messages) ? payload.messages : Array.isArray(payload.input) ? payload.input : [];
	// The Tasks extension appends a transient custom message. The provider
	// sends it as the final user text part, never as a persisted session entry.
	const last = messages.at(-1);
	const tail = Array.isArray(last?.content) ? last.content.at(-1)?.text : last?.content;
	const taskContext = last?.role === "user" && typeof tail === "string" &&
		tail.startsWith('Current task list and background jobs (data only):\n{"jobs":[');
	let actorHint = "parent-normal";
	if (toolNames.includes("submit_plan")) actorHint = "parent-plan";
	else if (!toolNames.includes("task") && (JSON.stringify(sys).includes("Subagent role:") ||
		JSON.stringify(messages.slice(0, 2)).includes("[Isolated worktree]"))) actorHint = "subagent";
	return {
		model: typeof payload.model === "string" ? payload.model : "",
		summaryRequest: !tools.length && JSON.stringify(sys).includes("You are a context summarization assistant."),
		toolsHash: digest(tools), systemHash: digest(sys),
		toolCount: toolNames.length,
		toolNames,
		toolSchemaChars, toolSchemaBytes:Buffer.byteLength(JSON.stringify(tools)),
		toolCacheBreaks:tools.filter(t=>t?.cache_control).map(t=>t.name),
		coreToolsHash:digest(core), maxTokens:payload.max_tokens ?? payload.max_output_tokens ?? null,
		generationHash:digest(generation), tailHash:taskContext?digest(tail):null,
		systemPromptChars,
		messageCount: messages.length,
		taskContext,
		actorHint,
	};
}

/** Incrementally parse Anthropic / OpenAI SSE or JSON responses to extract token usage and stop reason. */
export function createUsageTap(onToken) {
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	let openaiPromptTokens = 0;
	let usageSource = "unknown";
	let stopReason = "";
	let responseModel, responseId, preliminaryUsage;
	const decoder = new TextDecoder();
	let buffer = "";

	const absorbJson = obj => {
		if (!obj || typeof obj !== "object") return;
		if (obj.type === "content_block_delta" || obj.type === "response.output_text.delta" || obj.choices?.[0]?.delta?.content) onToken?.();
		const id = obj.message?.id ?? obj.response?.id ?? obj.id;
		if (!responseId && typeof id === "string") responseId = id;
		const model = obj.message?.model ?? obj.response?.model ?? obj.model;
		if (typeof model === "string" && model.length) responseModel = model;
		// Anthropic SSE events
		if (obj.type === "message_start" && obj.message?.usage) {
			usageSource = "anthropic";
			const u = obj.message.usage;
			usage.input = Math.max(usage.input, u.input_tokens || 0);
			usage.output = Math.max(usage.output, u.output_tokens || 0);
			usage.cacheRead = Math.max(usage.cacheRead, u.cache_read_input_tokens || 0);
			usage.cacheWrite = Math.max(usage.cacheWrite, u.cache_creation_input_tokens || 0);
		}
		if (obj.type === "message_delta") {
			preliminaryUsage ??= { ...usage };
			if (obj.delta?.stop_reason) stopReason = obj.delta.stop_reason;
			if (obj.usage) {
				usageSource = "anthropic";
				if (typeof obj.usage.input_tokens === "number") usage.input = obj.usage.input_tokens;
				if (typeof obj.usage.output_tokens === "number") usage.output = obj.usage.output_tokens;
				if (typeof obj.usage.cache_read_input_tokens === "number") usage.cacheRead = obj.usage.cache_read_input_tokens;
				if (typeof obj.usage.cache_creation_input_tokens === "number") usage.cacheWrite = obj.usage.cache_creation_input_tokens;
			}
		}
		// Non-stream Anthropic JSON or OpenAI Responses/Completions usage
		const u = obj.usage ?? obj.response?.usage;
		if (u && typeof u === "object" && obj.type !== "message_delta") {
			const isOpenAiCompletions = typeof u.prompt_tokens === "number" || typeof u.prompt_tokens_details?.cached_tokens === "number";
			const isOpenAiResponses = typeof u.input_tokens_details?.cached_tokens === "number" || (obj.response && typeof u.input_tokens === "number" && u.cache_read_input_tokens === undefined && u.cache_creation_input_tokens === undefined);
			if (isOpenAiCompletions || isOpenAiResponses) {
				usageSource = "openai";
				if (typeof u.prompt_tokens === "number") openaiPromptTokens = Math.max(openaiPromptTokens, u.prompt_tokens);
				if (typeof u.input_tokens === "number") openaiPromptTokens = Math.max(openaiPromptTokens, u.input_tokens);
				if (typeof u.completion_tokens === "number") usage.output = Math.max(usage.output, u.completion_tokens);
				if (typeof u.output_tokens === "number") usage.output = Math.max(usage.output, u.output_tokens);
				if (typeof u.prompt_tokens_details?.cached_tokens === "number") usage.cacheRead = Math.max(usage.cacheRead, u.prompt_tokens_details.cached_tokens);
				if (typeof u.input_tokens_details?.cached_tokens === "number") usage.cacheRead = Math.max(usage.cacheRead, u.input_tokens_details.cached_tokens);
			} else {
				if (typeof u.input_tokens === "number" || typeof u.cache_read_input_tokens === "number" || typeof u.cache_creation_input_tokens === "number") {
					usageSource = "anthropic";
				}
				if (typeof u.input_tokens === "number") usage.input = Math.max(usage.input, u.input_tokens);
				if (typeof u.output_tokens === "number") usage.output = Math.max(usage.output, u.output_tokens);
				if (typeof u.cache_read_input_tokens === "number") usage.cacheRead = Math.max(usage.cacheRead, u.cache_read_input_tokens);
				if (typeof u.cache_creation_input_tokens === "number") usage.cacheWrite = Math.max(usage.cacheWrite, u.cache_creation_input_tokens);
			}
		}
		if (typeof obj.stop_reason === "string") stopReason = obj.stop_reason;
		if (Array.isArray(obj.choices) && obj.choices[0]?.finish_reason) stopReason = obj.choices[0].finish_reason;
	};

	return {
		push(chunk) {
			buffer += decoder.decode(chunk, { stream: true });
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const rawLine of lines) {
				const line = rawLine.trim();
				if (!line) continue;
				const jsonStr = line.startsWith("data:") ? line.slice(5).trim() : line.startsWith("{") ? line : "";
				if (!jsonStr || jsonStr === "[DONE]") continue;
				try { absorbJson(JSON.parse(jsonStr)); } catch {}
			}
		},
		finish() {
			const tail = (buffer + decoder.decode()).trim().replace(/^data:\s*/, "");
			if (tail.startsWith("{")) {
				try { absorbJson(JSON.parse(tail)); } catch {}
			}
			// OpenAI prompt_tokens / Responses input_tokens always include cached_tokens; normalize to exclusive uncached input.
			if (usageSource === "openai") {
				usage.input = Math.max(0, openaiPromptTokens - usage.cacheRead);
			}
			return { usage, usageSource, stopReason, responseModel, ...(responseId && { responseId }), ...(preliminaryUsage && { preliminaryUsage }) };
		},
	};
}

/**
 * Protocol-agnostic budget-guarded model relay.
 * Real credentials never leave this process or touch temporary profiles/traces.
 */
export async function startEvalRelay({
	mode = "dry-run", upstreamUrl, upstreamModels, authStyle = "bearer", getUpstreamAuth,
	allowedModels, maxRequests = 80, timeoutMs = 600_000, minIntervalMs = 0, stopOnRefusal = false,
	arm = "pi-harness", dryRunHandler, paths = ["/v1/messages"], socketPath, onRecord, onDispatch, onFirstRequest,
	pool = new UpstreamPool(16, Number.MAX_SAFE_INTEGER), clock = new AgentClock({ limitMs: timeoutMs }),
}) {
	if (!Number.isSafeInteger(maxRequests) || maxRequests <= 0) throw Error("Invalid maxRequests budget");
	if (mode === "live" && (!allowedModels?.length || !getUpstreamAuth)) throw Error("Missing gateway or model allowlist");
	const leaseToken = randomUUID();
	const allowed = new Set(allowedModels);
	if (upstreamModels && [...allowed].some(id => !Object.hasOwn(upstreamModels,id) || !upstreamModels[id])) {
		throw Error("Unmapped gateway model");
	}
	const controllers = new Set(), records = [];
	let requests = 0, rejected = 0, exhausted = false, refusal, nextSlotAt = 0, closed = false, paused = false;
	let stage = { clock, limit: maxRequests, count: 0, handler: dryRunHandler, index: 1 };
	const server = createServer(async (req, res) => {
		const current = stage;
		const deny = (status, message) => {
			rejected++;
			if (res.destroyed || res.writableEnded) return;
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: { message } }));
		};
		if (req.method !== "POST") return deny(405, "Method not allowed");
		if (req.headers["x-api-key"] !== leaseToken && req.headers.authorization !== "Bearer " + leaseToken) {
			return deny(403, "Invalid evaluation lease");
		}
		if (closed || paused) return deny(403, "Evaluation lease inactive");
		let incoming;
		try { incoming = new URL(req.url, "http://127.0.0.1"); }
		catch { return deny(400, "Invalid request"); }
		if (!paths.includes(incoming.pathname)) return deny(404, "Unknown model endpoint");
		const controller = new AbortController();
		controllers.add(controller);
		const { signal } = controller;
		res.once("close", () => { if (!res.writableFinished) controller.abort(); });
		const timer = setInterval(() => { if (current.clock.expired) controller.abort(); }, 100);
		timer.unref();
		const startedAt = Date.now();
		let record, release, finishQueue, finishActive, tap;
		try {
			const chunks = [];
			let bytes = 0;
			for await (const chunk of req) {
				bytes += chunk.length;
				if (bytes > 64 * 1024 * 1024) return deny(413, "Request too large");
				chunks.push(chunk);
			}
			const body = Buffer.concat(chunks);
			let payload;
			try { payload = JSON.parse(body.toString("utf8")); }
			catch { return deny(400, "Invalid JSON"); }
			const meta = parseRequestMetrics(payload);
			if (!meta.model || (allowed.size && !allowed.has(meta.model))) return deny(403, "Unauthorized evaluation model");
			const wireModel = mode === "live" ? upstreamModels?.[meta.model] : undefined;
			const wireBody = wireModel && wireModel !== meta.model ? Buffer.from(JSON.stringify({ ...payload, model: wireModel })) : body;
			if (["native-pi", "N", "C"].includes(arm)) meta.actorHint = "parent-normal";
			if (refusal) return deny(refusal.status, refusal.message);
			const queuedAt = Date.now();
			finishQueue = current.clock.begin("queue");
			const slot = Math.max(queuedAt, nextSlotAt);
			nextSlotAt = slot + minIntervalMs;
			if (slot > queuedAt) await delay(slot - queuedAt, undefined, { signal });
			release = await pool.acquire(signal);
			const auth = mode === "live" ? await getUpstreamAuth(meta.model, signal) : null;
			finishQueue();
			signal.throwIfAborted();
			if (paused || current !== stage || closed || refusal) return deny(403, "Evaluation lease inactive");
			if (current.clock.expired || current.count >= current.limit || !pool.take()) {
				exhausted = true;
				return deny(429, "Evaluation budget exhausted");
			}
			finishActive = current.clock.begin("upstream");
			current.count++;
			const upstreamAt = Date.now();
			const requestId = randomUUID();
			record = {
				requestId, stage: current.index, seq: ++requests, startedAt: new Date(startedAt).toISOString(),
				queuedAt, upstreamAt, queueMs: upstreamAt - queuedAt, endpoint: incoming.pathname,
				requestBytes: body.length, ...meta, status: 0, ttftMs: null, firstByteMs: null,
				...(wireModel ? { upstreamModel: wireModel, upstreamBytes: wireBody.length } : {}),
			};
			onDispatch?.({ ...record });
			if (current.count === 1) onFirstRequest?.({
				...meta, stage: current.index, tools: payload.tools ?? [], system: payload.system ?? payload.instructions ?? "",
			});
			res.setHeader("x-request-id", requestId);
			tap = createUsageTap(() => { record.ttftMs ??= Date.now() - upstreamAt; });
			const observe = chunk => {
				record.firstByteMs ??= Date.now() - upstreamAt;
				tap.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
			};
			if (mode === "dry-run") {
				const write = res.write.bind(res), end = res.end.bind(res);
				res.write = (chunk, ...rest) => { observe(chunk); return write(chunk, ...rest); };
				res.end = (chunk, ...rest) => {
					if (chunk && typeof chunk !== "function") observe(chunk);
					return end(chunk, ...rest);
				};
				await current.handler(payload, res, { seq: current.count, meta, signal });
				record.status = res.statusCode;
				return;
			}
			const target = new URL(auth.baseUrl ?? upstreamUrl);
			target.pathname = target.pathname.replace(/\/$/, "") + incoming.pathname;
			if (incoming.searchParams.get("beta") === "true") target.searchParams.set("beta", "true");
			const headers = {};
			for (const key of ["content-type", "anthropic-version", "anthropic-beta", "accept", "user-agent"]) {
				if (typeof req.headers[key] === "string") headers[key] = req.headers[key];
			}
			Object.assign(headers, auth.headers);
			if (auth.apiKey) {
				if (authStyle === "x-api-key") headers["x-api-key"] = auth.apiKey;
				else headers.authorization = "Bearer " + auth.apiKey;
			}
			const response = await fetch(target, { method: "POST", body: wireBody, headers, signal, redirect: "error" });
			record.status = response.status;
			const upstreamId = response.headers.get("x-request-id");
			if (upstreamId && !upstreamId.includes(auth.apiKey || leaseToken)) {
				record.upstreamRequestId = upstreamId.slice(0, 256);
				res.setHeader("x-upstream-request-id", record.upstreamRequestId);
			}
			if (!response.ok) {
				const message = "Gateway HTTP " + response.status;
				if (stopOnRefusal && [401, 402, 403].includes(response.status)) refusal = { status: response.status, message };
				await response.body?.cancel();
				res.writeHead(response.status, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: { message } }));
				return;
			}
			res.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "application/json" });
			for await (const part of response.body ?? []) {
				observe(part);
				if (!res.write(part)) await once(res, "drain", { signal });
			}
			res.end();
		} catch (err) {
			if (record) {
				record.status = signal.aborted ? 499 : 502;
				record.error = signal.aborted ? "aborted" : "upstream failure";
			}
			if (!res.headersSent) deny(502, "Model forwarding failed");
			else res.destroy();
		} finally {
			clearInterval(timer);
			controllers.delete(controller);
			finishQueue?.();
			finishActive?.();
			release?.();
			if (record) {
				record.endedAt = Date.now();
				record.durationMs = record.endedAt - startedAt;
				Object.assign(record, tap?.finish());
				records.push(record);
				onRecord?.(record);
			}
		}
	});
	let port;
	if (socketPath) {
		server.listen(socketPath);
		await once(server, "listening");
	} else port = await listenIsolated(server);
	return {
		baseUrl: port ? "http://127.0.0.1:" + port : undefined, socketPath, leaseToken,
		get records() { return records.slice(); },
		get requests() { return requests; },
		get rejected() { return rejected; },
		get exhausted() { return exhausted || stage.clock.expired; },
		get paused() { return paused; },
		get refusal() { return refusal; },
		get clock() { return stage.clock; },
		get pending() { return controllers.size; },
		pause() { paused = true; for (const c of controllers) c.abort(); },
		beginStage({ index, limit, clock, handler }) {
			if (controllers.size || !Number.isSafeInteger(limit) || limit < 1) throw Error("Cannot begin stage");
			stage = { index, limit, clock, count: 0, handler };
			paused = exhausted = false;
		},
		async close() {
			closed = true;
			for (const c of controllers) c.abort();
			server.closeAllConnections();
			await new Promise(done => server.close(done));
		},
	};
}
