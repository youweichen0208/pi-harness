import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { listenIsolated } from "../../../tests/lib/isolated-server.mjs";

function parseRequestMetrics(payload) {
	if (!payload || typeof payload !== "object") {
		return { model: "", toolCount: 0, toolNames: [], toolSchemaChars: 0, systemPromptChars: 0, messageCount: 0, actorHint: "unknown" };
	}
	const tools = Array.isArray(payload.tools) ? payload.tools : [];
	const toolNames = tools.map(t => t?.name ?? t?.function?.name ?? "").filter(Boolean);
	const toolSchemaChars = tools.length ? JSON.stringify(tools).length : 0;
	const sys = payload.system ?? payload.instructions ?? "";
	const systemPromptChars = typeof sys === "string" ? sys.length : Array.isArray(sys) ? JSON.stringify(sys).length : 0;
	const messages = Array.isArray(payload.messages) ? payload.messages : Array.isArray(payload.input) ? payload.input : [];
	let actorHint = "parent-normal";
	if (toolNames.includes("submit_plan")) actorHint = "parent-plan";
	else if (
		!toolNames.includes("task") &&
		!toolNames.includes("ask") &&
		!toolNames.includes("bash_task") &&
		!toolNames.includes("request_plan_mode") &&
		(
			(typeof sys === "string" && (sys.includes("Subagent role:") || sys.includes("Isolated worktree"))) ||
			JSON.stringify(messages.slice(0, 2)).includes("[Isolated worktree]") ||
			(toolNames.length > 0 && toolNames.every(n => ["read", "grep", "find", "ls", "bash", "write", "edit"].includes(n)))
		)
	) {
		actorHint = "subagent-or-native";
	}
	return {
		model: typeof payload.model === "string" ? payload.model : "",
		toolCount: toolNames.length,
		toolNames,
		toolSchemaChars,
		systemPromptChars,
		messageCount: messages.length,
		actorHint,
	};
}

/** Incrementally parse Anthropic / OpenAI SSE or JSON responses to extract token usage and stop reason. */
export function createUsageTap() {
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	let openaiPromptTokens = 0;
	let usageSource = "unknown";
	let stopReason = "";
	let buffer = "";

	const absorbJson = obj => {
		if (!obj || typeof obj !== "object") return;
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
			if (obj.delta?.stop_reason) stopReason = obj.delta.stop_reason;
			if (obj.usage) {
				usageSource = "anthropic";
				if (typeof obj.usage.input_tokens === "number") usage.input = Math.max(usage.input, obj.usage.input_tokens);
				if (typeof obj.usage.output_tokens === "number") usage.output = Math.max(usage.output, obj.usage.output_tokens);
				if (typeof obj.usage.cache_read_input_tokens === "number") usage.cacheRead = Math.max(usage.cacheRead, obj.usage.cache_read_input_tokens);
				if (typeof obj.usage.cache_creation_input_tokens === "number") usage.cacheWrite = Math.max(usage.cacheWrite, obj.usage.cache_creation_input_tokens);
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
			buffer += chunk.toString("utf8");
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
			const tail = buffer.trim();
			if (tail.startsWith("{")) {
				try { absorbJson(JSON.parse(tail)); } catch {}
			}
			// OpenAI prompt_tokens / Responses input_tokens always include cached_tokens; normalize to exclusive uncached input.
			if (usageSource === "openai") {
				usage.input = Math.max(0, openaiPromptTokens - usage.cacheRead);
			}
			return { usage, usageSource, stopReason };
		},
	};
}

/**
 * Protocol-agnostic budget-guarded model relay.
 * Real credentials never leave this process or touch temporary profiles/traces.
 */
export async function startEvalRelay({
	mode = "dry-run",
	upstreamUrl,
	authStyle = "bearer", // "bearer" | "x-api-key" | "model-runtime"
	getUpstreamAuth,
	allowedModels,
	maxRequests = 80,
	timeoutMs = 10 * 60 * 1000,
	minIntervalMs = 0,
	stopOnRefusal = false,
	arm = "pi-harness",
	dryRunHandler,
	onRecord,
} = {}) {
	if (!Number.isSafeInteger(maxRequests) || maxRequests <= 0) throw Error("Invalid maxRequests budget");
	const leaseToken = randomUUID();
	const deadline = Date.now() + timeoutMs;
	const allowed = allowedModels?.length ? new Set(allowedModels) : undefined;
	const controllers = new Set();
	const records = [];
	let requests = 0, rejected = 0, exhausted = false, refusal, nextSlotAt = 0;

	const server = createServer(async (req, res) => {
		const deny = (status, text) => {
			rejected++;
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: { message: text } }));
		};
		if (req.method !== "POST") return deny(405, "Method not allowed");
		const keyHeader = req.headers["x-api-key"];
		const authHeader = req.headers.authorization;
		if (keyHeader !== leaseToken && authHeader !== `Bearer ${leaseToken}`) {
			return deny(403, "Invalid evaluation lease token");
		}
		let incoming;
		try { incoming = new URL(req.url ?? "/", "http://127.0.0.1"); }
		catch { return deny(400, "Invalid URL"); }

		const controller = new AbortController();
		controllers.add(controller);
		res.once("close", () => { if (!res.writableFinished) controller.abort(); });
		const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));

		const startedAt = Date.now();
		let seq, record;
		try {
			const chunks = [];
			for await (const part of req) chunks.push(part);
			const bodyBuf = Buffer.concat(chunks);
			let payload;
			try { payload = JSON.parse(bodyBuf.toString("utf8")); }
			catch { return deny(400, "Invalid JSON request body"); }

			const meta = parseRequestMetrics(payload);
			if (allowed && meta.model && !allowed.has(meta.model)) {
				return deny(403, `Model "${meta.model}" is outside the authorized evaluation set`);
			}
			// Refine actor hint for native-pi arm
			if (arm === "native-pi") meta.actorHint = "parent-normal";
			else if (meta.actorHint === "subagent-or-native") meta.actorHint = "subagent";

			if (refusal) return deny(refusal.status, refusal.message);
			if (minIntervalMs > 0) {
				const now = Date.now();
				const slotTime = Math.max(nextSlotAt, now);
				if (slotTime >= deadline) { exhausted = true; return deny(429, "Evaluation time budget exhausted"); }
				nextSlotAt = slotTime + minIntervalMs;
				if (slotTime > now) await delay(slotTime - now, undefined, { signal: controller.signal });
			}
			if (requests >= maxRequests || Date.now() >= deadline) {
				exhausted = true;
				return deny(429, "Evaluation request budget exhausted");
			}
			if (controller.signal.aborted || res.destroyed) return;

			seq = ++requests;
			record = {
				seq,
				startedAt: new Date(startedAt).toISOString(),
				endpoint: incoming.pathname,
				requestBytes: bodyBuf.length,
				...meta,
				status: 0,
				ttftMs: null,
				durationMs: 0,
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				stopReason: "",
			};

			if (mode === "dry-run") {
				const tap = createUsageTap();
				const origWrite = res.write.bind(res);
				res.write = (chunk, ...rest) => {
					if (record.ttftMs === null) record.ttftMs = Date.now() - startedAt;
					tap.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
					return origWrite(chunk, ...rest);
				};
				await dryRunHandler(payload, res, { seq, meta, signal: controller.signal });
				record.status = res.statusCode || 200;
				const final = tap.finish();
				record.usage = final.usage;
				record.usageSource = final.usageSource;
				record.stopReason = final.stopReason;
				record.durationMs = Date.now() - startedAt;
				records.push(record);
				onRecord?.(record);
				return;
			}

			// Live upstream forwarding
			const resolved = await getUpstreamAuth(meta.model, controller.signal);
			const targetBase = new URL(resolved.baseUrl || upstreamUrl);
			const targetUrl = new URL(targetBase);
			targetUrl.pathname = targetBase.pathname.replace(/\/$/, "") + incoming.pathname;
			targetUrl.search = incoming.search;

			const headers = {};
			for (const [k, v] of Object.entries(req.headers)) {
				const lower = k.toLowerCase();
				if (["host", "connection", "content-length", "transfer-encoding", "authorization", "x-api-key"].includes(lower)) continue;
				if (typeof v === "string") headers[lower] = v;
			}
			if (resolved.headers) {
				for (const [k, v] of Object.entries(resolved.headers)) headers[k.toLowerCase()] = v;
			}
			if (resolved.apiKey) {
				if (authStyle === "x-api-key") headers["x-api-key"] = resolved.apiKey;
				else headers.authorization = `Bearer ${resolved.apiKey}`;
			}

			const upstreamRes = await fetch(targetUrl, {
				method: "POST",
				headers,
				body: bodyBuf,
				signal: controller.signal,
				redirect: "error",
			});
			record.status = upstreamRes.status;

			if (stopOnRefusal && [401, 402, 403, 429].includes(upstreamRes.status)) {
				const errText = (await upstreamRes.text().catch(() => "")).slice(0, 300);
				refusal = { status: upstreamRes.status, message: `Upstream refused (${upstreamRes.status}): ${errText}` };
				record.durationMs = Date.now() - startedAt;
				records.push(record);
				onRecord?.(record);
				res.writeHead(upstreamRes.status, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: { message: refusal.message } }));
				return;
			}

			res.writeHead(upstreamRes.status, {
				"content-type": upstreamRes.headers.get("content-type") ?? "application/json",
			});
			const tap = createUsageTap();
			if (upstreamRes.body) {
				for await (const part of upstreamRes.body) {
					const buf = Buffer.from(part);
					if (record.ttftMs === null) record.ttftMs = Date.now() - startedAt;
					tap.push(buf);
					if (!res.destroyed && !res.writableEnded) res.write(buf);
				}
			}
			if (!res.destroyed && !res.writableEnded) res.end();
			const final = tap.finish();
			record.usage = final.usage;
			record.usageSource = final.usageSource;
			record.stopReason = final.stopReason;
			record.durationMs = Date.now() - startedAt;
			records.push(record);
			onRecord?.(record);
		} catch (error) {
			if (record) {
				record.status = controller.signal.aborted ? 499 : 502;
				record.durationMs = Date.now() - startedAt;
				record.error = error instanceof Error ? error.message.slice(0, 200) : String(error);
				records.push(record);
				onRecord?.(record);
			}
			if (!res.destroyed && !res.writableEnded) {
				if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: { message: "Evaluation upstream failed" } }));
			}
		} finally {
			clearTimeout(timer);
			controllers.delete(controller);
		}
	});

	const port = await listenIsolated(server);
	return {
		baseUrl: `http://127.0.0.1:${port}`,
		leaseToken,
		get records() { return records.slice(); },
		get requests() { return requests; },
		get rejected() { return rejected; },
		get exhausted() { return exhausted || Date.now() >= deadline; },
		get refusal() { return refusal; },
		async close() {
			for (const c of controllers) c.abort();
			server.closeAllConnections?.();
			await new Promise(done => server.close(done));
		},
	};
}
