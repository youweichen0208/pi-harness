import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
	buildRedactedPayloadPreview,
	extractPayloadSkeleton,
	isContentOrThinkingDelta,
	pickSafeHeaders,
	redactSecrets,
	RequestCollector,
	type TelemetryDraft,
} from "../../server/pi/request-collector.js";
import { FirstRequestGate } from "../../server/pi/first-request-gate.js";

function makeAnthropicModel(baseUrl = "https://api.anthropic.com"): Model<Api> {
	return {
		id: "claude-sonnet-4-5",
		name: "Claude Sonnet 4.5",
		api: "anthropic-messages",
		provider: "anthropic",
		baseUrl,
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
		contextWindow: 200_000,
		maxTokens: 8192,
		promptCache: { short: 300, long: 3600 },
	};
}

function makeFakePi() {
	const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
	const pi = {
		on(event: string, fn: (...args: unknown[]) => unknown) {
			const list = handlers.get(event) ?? [];
			list.push(fn);
			handlers.set(event, list);
			return () => {};
		},
		getThinkingLevel: () => "medium",
	};
	const emit = (event: string, payload: unknown, ctx: unknown = {}) => {
		for (const fn of handlers.get(event) ?? []) fn(payload, ctx);
	};
	return { pi: pi as unknown as Parameters<RequestCollector["factory"]>[0], emit };
}

describe("RequestCollector utilities", () => {
	it("allowlists operational response headers and strips auth/cookies/unknown headers", () => {
		const picked = pickSafeHeaders({
			"Authorization": "Bearer sk-secret-1234567890",
			"Set-Cookie": "sid=abc",
			"x-api-key": "secret-key",
			"X-Request-Id": "req_12345",
			"Anthropic-Ratelimit-Tokens-Remaining": "50000",
			"Retry-After": "3",
			"X-Custom-Unknown": "leak",
		});
		expect(picked).toEqual({
			"x-request-id": "req_12345",
			"anthropic-ratelimit-tokens-remaining": "50000",
			"retry-after": "3",
		});
	});

	it("redacts secrets and base64 images in previews", () => {
		const redacted = redactSecrets("Authorization: Bearer sk-ant-api03-abcdefghijklmnop api_key=mysecretvalue12345");
		expect(redacted).not.toContain("sk-ant-api03");
		expect(redacted).not.toContain("mysecretvalue12345");

		const preview = buildRedactedPayloadPreview({
			authorization: "Bearer secret",
			messages: [
				{
					role: "user",
					content: [
						{ type: "text", text: "key=sk-1234567890abcdef123456" },
						{ type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(50_000) } },
					],
				},
			],
		}) as Record<string, unknown>;
		const json = JSON.stringify(preview);
		expect(json).not.toContain("Bearer secret");
		expect(json).not.toContain("sk-1234567890abcdef");
		expect(json).toContain("[base64:50000B]");
	});

	it("detects true delta-based TTFT across Anthropic and OpenAI formats (ignoring message_start)", () => {
		expect(isContentOrThinkingDelta({ type: "message_start", message: {} }, "anthropic-messages")).toBe(false);
		expect(isContentOrThinkingDelta({ type: "content_block_start" }, "anthropic-messages")).toBe(false);
		expect(isContentOrThinkingDelta({ type: "ping" }, "anthropic-messages")).toBe(false);
		expect(isContentOrThinkingDelta({ type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } }, "anthropic-messages")).toBe(true);
		expect(isContentOrThinkingDelta({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hmm" } }, "anthropic-messages")).toBe(true);
		expect(isContentOrThinkingDelta({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: "{" } }, "anthropic-messages")).toBe(true);

		expect(isContentOrThinkingDelta({ choices: [{ delta: { role: "assistant" } }] }, "openai-completions")).toBe(false);
		expect(isContentOrThinkingDelta({ choices: [{ delta: { content: "hello" } }] }, "openai-completions")).toBe(true);
		expect(isContentOrThinkingDelta({ choices: [{ delta: { reasoning_content: "step 1" } }] }, "openai-completions")).toBe(true);
		expect(isContentOrThinkingDelta({ type: "response.output_text.delta", delta: "a" }, "openai-responses")).toBe(true);
	});
});

describe("RequestCollector state machine", () => {
	it("tracks retries in attempts[], computes delta TTFT, enriches tool errors on turn_end, and tags thread-candidate wire mode", () => {
		let clock = 10_000;
		const emitted: TelemetryDraft[] = [];
		const collector = new RequestCollector({
			emit: d => emitted.push(d),
			now: () => clock,
			isPlanMode: () => false,
		});
		const { pi, emit } = makeFakePi();
		collector.factory(pi);
		const model = makeAnthropicModel("https://api.anthropic.com");

		emit("agent_start", {});
		emit("context", {
			messages: [
				{ role: "user", content: "hello" },
				{ role: "custom", customType: "harness:task-context", content: "note" },
			],
		});
		// Attempt 1 -> HTTP 429
		emit("before_provider_request", {
			payload: {
				system: [{ type: "text", text: "You are Pi", cache_control: { type: "ephemeral", ttl: "5m" } }],
				tools: [{ name: "read", input_schema: { type: "object" } }],
				messages: [
					{ role: "user", content: [{ type: "text", text: "hello", cache_control: { type: "ephemeral" } }] },
				],
			},
		}, { model });
		clock += 120;
		emit("after_provider_response", { status: 429, headers: { "retry-after": "1", authorization: "Bearer nope" } });

		// Attempt 2 -> HTTP 200 + message_start (ignored for TTFT) + text_delta (TTFT)
		clock += 500;
		emit("before_provider_request", {
			payload: {
				system: [{ type: "text", text: "You are Pi", cache_control: { type: "ephemeral", ttl: "5m" } }],
				tools: [{ name: "read", input_schema: { type: "object" } }],
				messages: [
					{ role: "user", content: [{ type: "text", text: "hello", cache_control: { type: "ephemeral" } }] },
				],
			},
		}, { model });
		clock += 80;
		emit("after_provider_response", { status: 200, headers: { "x-request-id": "req-ok-2" } });
		clock += 5;
		emit("provider_stream_event", { api: "anthropic-messages", data: { type: "message_start" } });
		clock += 215;
		emit("provider_stream_event", { api: "anthropic-messages", data: { type: "content_block_delta", delta: { type: "text_delta", text: "Ok" } } });
		clock += 400;
		emit("message_end", {
			message: {
				role: "assistant",
				provider: "anthropic",
				api: "anthropic-messages",
				model: "claude-sonnet-4-5",
				stopReason: "toolUse",
				usage: { input: 100, output: 40, cacheRead: 1000, cacheWrite: 0, cost: { total: 0.002 } },
				content: [{ type: "toolCall", id: "tc-1", name: "read" }],
			},
		});

		// Tool runs and fails, then turn_end updates the same localSeq
		clock += 10;
		emit("tool_execution_start", { toolCallId: "tc-1", toolName: "read" });
		clock += 90;
		emit("tool_execution_end", {
			toolCallId: "tc-1",
			toolName: "read",
			isError: true,
			result: { content: [{ type: "text", text: "ENOENT: missing.ts" }] },
		});
		emit("turn_end", { toolResults: [{ toolCallId: "tc-1" }] });

		const finalRec = emitted.at(-1)!;
		expect(finalRec.localSeq).toBe(1);
		expect(finalRec.wireMode).toBe("thread-candidate");
		expect(finalRec.structureKnown).toBe(true);
		expect(finalRec.ttlMs).toBe(300_000);
		expect(finalRec.attempts).toHaveLength(2);
		expect(finalRec.attempts[0]).toMatchObject({ attempt: 1, httpStatus: 429, headersMs: 120, outcome: "http_error" });
		expect(finalRec.attempts[0].safeResponseHeaders).toEqual({ "retry-after": "1" });
		expect(finalRec.attempts[1]).toMatchObject({ attempt: 2, httpStatus: 200, headersMs: 80, ttftMs: 300, outcome: "ok" });
		expect(finalRec.ttftMs).toBe(300);
		expect(finalRec.cacheBreakpoints?.length).toBe(2);
		expect(finalRec.syntheticMessages?.[0]).toMatchObject({ customType: "harness:task-context", isTail: true });
		expect(finalRec.toolCalls?.[0]).toMatchObject({ id: "tc-1", name: "read", isError: true, durationMs: 90 });
		expect(finalRec.toolCalls?.[0].errorPreview).toContain("ENOENT");
	});

	it("isolates cache-warming replays from main turns and skips requests aborted by FirstRequestGate", async () => {
		let clock = 50_000;
		const gate = new FirstRequestGate();
		gate.arm(async () => { throw Error("gate blocked"); });
		await expect(gate.pass()).rejects.toThrow("gate blocked");
		expect(gate.aborted).toBe(true);

		const emitted: TelemetryDraft[] = [];
		const collector = new RequestCollector({
			emit: d => emitted.push(d),
			now: () => clock,
			isAbortedByGate: () => gate.aborted,
		});
		const { pi, emit } = makeFakePi();
		collector.factory(pi);
		const model = makeAnthropicModel("https://proxy.example.com");

		// Gate aborted -> monitor skips completely (no phantom record)
		emit("before_provider_request", { payload: { messages: [{ role: "user", content: "blocked" }] } }, { model });
		expect(emitted).toHaveLength(0);

		// Reset gate (next normal request passes)
		await gate.pass();
		expect(gate.aborted).toBe(false);

		// Cache warming decision -> max_tokens: 1 replay
		emit("cache_warming_decision", { action: "warm", warmCost: 0.001, missCost: 0.01, continuationProbability: 0.5 });
		emit("before_provider_request", { payload: { max_tokens: 1, messages: [{ role: "user", content: "hi" }] } }, { model });
		clock += 45;
		emit("after_provider_response", { status: 200, headers: {} });
		emit("provider_stream_event", {
			api: "anthropic-messages",
			data: { type: "message_start", message: { usage: { input_tokens: 5, cache_read_input_tokens: 4000, output_tokens: 1 } } },
		});
		emit("provider_stream_event", { api: "anthropic-messages", data: { type: "message_stop" } });

		expect(emitted).toHaveLength(1);
		expect(emitted[0].actor).toBe("cache-warm");
		expect(emitted[0].wireMode).toBe("standard");
		expect(emitted[0].usage.cacheRead).toBe(4000);
	});

	it("sweeps open records as orphaned when session shuts down unexpectedly", () => {
		let clock = 1_000;
		const emitted: TelemetryDraft[] = [];
		const collector = new RequestCollector({ emit: d => emitted.push(d), now: () => clock });
		const { pi, emit } = makeFakePi();
		collector.factory(pi);

		emit("agent_start", {});
		emit("before_provider_request", { payload: { messages: [{ role: "user", content: "hang" }] } }, { model: makeAnthropicModel() });
		clock += 500;
		emit("session_shutdown", {});

		const last = emitted.at(-1)!;
		expect(last.stopReason).toBe("aborted");
		expect(last.attempts[0].outcome).toBe("orphaned");
		expect(last.durationMs).toBe(500);
	});

	it("keeps the configured model id and records a differing upstream model id separately", () => {
		const emitted: TelemetryDraft[] = [];
		const collector = new RequestCollector({ emit: d => emitted.push(d), now: () => 1_000 });
		const { pi, emit } = makeFakePi();
		collector.factory(pi);
		const send = (responseModel: string) => {
			emit("before_provider_request", { payload: { messages: [{ role: "user", content: "hi" }] } }, { model: makeAnthropicModel() });
			emit("message_end", { message: { role: "assistant", model: "claude-sonnet-4-5", responseModel, stopReason: "stop", usage: { input: 1, output: 1 }, content: [] } });
		};
		send("claude-sonnet-4-5-20250929");
		expect(emitted.at(-1)).toMatchObject({ model: "claude-sonnet-4-5", responseModel: "claude-sonnet-4-5-20250929" });
		send("claude-sonnet-4-5");
		expect(emitted.at(-1)!.responseModel).toBeUndefined();
	});
});

describe("RequestCollector performance & footprint gate", () => {
	it("extracts a 1 MB / 100-message / 20-tool + base64 image payload with P95 <= 5ms and skeleton <= 12 KiB", () => {
		const bigText = "const x = 1; // deterministic fixture line for cache prefix hashing\n".repeat(140); // ~9.5 KB
		const messages = Array.from({ length: 100 }, (_, i) => ({
			role: i % 2 === 0 ? "user" : "assistant",
			content: i === 50
				? [
					{ type: "text", text: bigText },
					{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo".repeat(5000) } },
				]
				: [{ type: "text", text: bigText, ...(i === 99 ? { cache_control: { type: "ephemeral" } } : {}) }],
		}));
		const tools = Array.from({ length: 20 }, (_, i) => ({
			name: `tool_${i}`,
			description: "Tool schema description ".repeat(15),
			input_schema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } } },
		}));
		const payload = {
			system: [{ type: "text", text: "System instructions\n".repeat(400), cache_control: { type: "ephemeral" } }],
			tools,
			messages,
		};

		// Warm up JIT
		for (let i = 0; i < 3; i++) extractPayloadSkeleton(payload, "anthropic-messages");

		const timings: number[] = [];
		let lastSkeleton!: ReturnType<typeof extractPayloadSkeleton>;
		for (let i = 0; i < 25; i++) {
			const t0 = performance.now();
			lastSkeleton = extractPayloadSkeleton(payload, "anthropic-messages");
			timings.push(performance.now() - t0);
		}
		timings.sort((a, b) => a - b);
		const p95 = timings[Math.floor(timings.length * 0.95)];
		const skeletonBytes = Buffer.byteLength(JSON.stringify(lastSkeleton), "utf8");

		expect(lastSkeleton.logicalRequestBytes).toBeGreaterThan(900_000);
		expect(lastSkeleton.imageCount).toBe(1);
		expect(lastSkeleton.skeletonTruncated).toBe(60);
		expect(lastSkeleton.messageSkeleton).toHaveLength(40);
		expect(skeletonBytes).toBeLessThanOrEqual(12 * 1024);
		expect(p95).toBeLessThanOrEqual(5);
	});

	it("preserves the runtime.ts extension registration ordering invariant (FirstRequestGate strictly before harness-monitor)", () => {
		const runtimeSrc = readFileSync(resolve(process.cwd(), "server/pi/runtime.ts"), "utf8");
		const planIdx = runtimeSrc.indexOf('name: "harness-plan"');
		const gateIdx = runtimeSrc.indexOf("this.gate.pass()");
		const monitorIdx = runtimeSrc.indexOf('name: "harness-monitor"');
		expect(planIdx).toBeGreaterThan(-1);
		expect(gateIdx).toBeGreaterThan(planIdx);
		expect(monitorIdx).toBeGreaterThan(gateIdx);
	});
});
