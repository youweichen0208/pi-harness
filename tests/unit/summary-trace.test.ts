import { expect, it } from "vitest";
import type { AgentSessionEvent, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { lazyStream, type Model, type Api, type AssistantMessage } from "@earendil-works/pi-ai";
import { withSummaryTrace } from "../../server/summary-trace.js";
import { ExecutionTraceSession } from "../../server/execution-trace.js";
const model: Model<Api> = { id: "summary", name: "Summary", provider: "fixture", api: "openai-completions", baseUrl: "http://localhost:8999", reasoning: false, input: ["text"], contextWindow: 32000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
const emit = (trace: ExecutionTraceSession, event: object) => trace.observe(event as AgentSessionEvent, "conversation");
it("keeps manual summary retries, errors, usage and session ownership separate without inventing headers", async () => {
	let attempt = 0, clock = 0;
	const trace = new ExecutionTraceSession("session", () => ++clock);
	const other = new ExecutionTraceSession("other", () => ++clock);
	const runtime = { streamSimple: () => lazyStream(model, async () => (async function* () {
		const failed = ++attempt === 1;
		const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: 1, content: [], stopReason: failed ? "error" : "stop", usage: { input: 11, output: 3, cacheRead: 7, cacheWrite: 2, totalTokens: 23, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
		if (failed) yield { type: "error" as const, reason: "error" as const, error: message };
		else yield { type: "done" as const, reason: "stop" as const, message };
	})()) } as unknown as ModelRuntime;
	const wrapped = withSummaryTrace(runtime, trace);
	emit(trace, { type: "compaction_start", reason: "manual" });
	await wrapped.streamSimple(model, { messages: [] }).result();
	await wrapped.streamSimple(model, { messages: [] }).result();
	await withSummaryTrace(runtime, other).streamSimple(model, { messages: [] }).result();
	emit(trace, { type: "compaction_end", reason: "manual", aborted: false });
	const report = trace.report();
	const runs = report.runs as any[];
	expect(runs).toHaveLength(1);
	expect(runs[0].conversationId).toBe("conversation");
	expect(runs[0].requests).toHaveLength(2);
	expect(runs[0].requests.map((r: any) => r.status)).toEqual(["failed", "measured"]);
	for (const request of runs[0].requests) {
		expect(request.purpose).toBe("compaction");
		expect(request.usage).toMatchObject({ source: "native_summary", input: 11, output: 3, cacheRead: 7, cacheWrite: 2 });
		expect(request.metrics.provider_hook_to_headers_ms).toMatchObject({ status: "unmeasured", value: null });
	}
	expect(other.report().runs).toHaveLength(0);
});
it("does not fill missing summary usage with zeros and closes an aborted standalone run", () => {
	const trace = new ExecutionTraceSession("session");
	emit(trace, { type: "compaction_start", reason: "manual" });
	const id = trace.beginSummaryRequest(model);
	trace.endSummaryRequest(id, undefined, true);
	trace.endSummaryRequest(id, { input: 99 }, false);
	emit(trace, { type: "compaction_end", reason: "manual", aborted: true });
	const run = (trace.report().runs as any[])[0];
	expect(run.status).toBe("failed");
	expect(run.requests[0].usage).toBeUndefined();
	expect(run.requests[0].status).toBe("failed");
});

it("does not attach a pending chat receipt to standalone compaction", () => {
	const trace = new ExecutionTraceSession("session");
	trace.promptAccepted("conversation", "queued-user", "started");
	emit(trace, { type: "compaction_start", reason: "manual" });
	const id = trace.beginSummaryRequest(model);
	trace.endSummaryRequest(id, { input: 11 }, false);
	emit(trace, { type: "compaction_end", reason: "manual", aborted: false });
	let report = trace.report() as any;
	expect(report.runs[0].purpose).toBe("compaction");
	expect(report.hostRequests[0].runId).toBeUndefined();
	emit(trace, { type: "agent_start" });
	report = trace.report() as any;
	expect(report.hostRequests[0].runId).toBe(report.runs[1].runId);
});
