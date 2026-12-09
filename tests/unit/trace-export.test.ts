import { describe, expect, it } from "vitest";
import { summarizeTrace } from "../../web/src/trace-summary.js";
import type { UiState, UiTraceSnapshot } from "../../server/protocol.js";
import { escapeTraceHtml, renderTraceExportHtml, traceExportFileName, traceTranscript } from "../../web/src/trace-export.js";

const attack = `</pre><script>globalThis.__traceExportExecuted=true</script><iframe src="https://invalid.example"></iframe><meta http-equiv="refresh" content="0;url=https://invalid.example"><img src=x onerror=alert(1)><a href="javascript:alert(1)">click</a> & \"'`;
const trace: UiTraceSnapshot = {
	schemaVersion: 1, sessionId: "session-<unsafe>", runs: [{ runId: "run-1", sessionId: "session-<unsafe>", agentStartMs: 0, agentSettledMs: 10, status: "measured", requests: [{ requestId: "request-1", provider: "provider<iframe>", model: "model</td><script>alert(1)</script>", status: "measured", metrics: {} }], tools: [{ toolCallId: "tool-1", toolName: "extension<script>", startMs: 1, endMs: 3, status: "measured" }], hostSpans: [], aggregates: { host_wall_union_ms: { value: null, status: "unmeasured", reason: "run_open" } } }],
	hostRequests: [], coverage: { provider_requests_total: 0, provider_requests_matched: 0, trace_coverage: null, scope: "identified_requests_only" }, persistence: { state: "ready" }, privacy: { containsMessageContent: false, anonymous: false, notice: "Not anonymous" },
};
const state = { conversationId: "conversation-<script>", messages: [
	{ id: "message-1", role: "user", content: [{ type: "text" as const, text: attack }] },
	{ id: "message-2", role: "custom<script>", provider: "extension<iframe>", model: "model</code>", content: [{ type: "custom", text: attack }], errorMessage: attack },
] } as unknown as UiState;

it("keeps a fixed 21-run diagnostic summary below 1 MB without individual host spans", () => {
	const fixture = { ...trace, runs: Array.from({ length: 21 }, (_, index) => ({ ...trace.runs[0], runId: `run-${index}`, requests: Array.from({ length: 16 }, (_, n) => ({ ...trace.runs[0].requests[0], requestId: `request-${n}`, usage: { input: 100000, output: 1000, cacheRead: 90000, cacheWrite: 0, source: "native_message" as const } })), hostSpans: Array.from({ length: 2048 }, (_, n) => ({ kind: "snapshot_build", startMs: n, endMs: n + 1 })) })) };
	const summary = JSON.stringify(summarizeTrace(fixture));
	expect(Buffer.byteLength(summary)).toBeLessThan(1_000_000);
	expect(summary.length).toBeLessThan(JSON.stringify(fixture).length / 10);
	expect(summary).not.toContain("hostSpans");
	expect(summary).toContain("native_message");
});

describe("trace export", () => {
	it("escapes transcript, extension, tool, model and identifier fields in every HTML context", () => {
		const html = renderTraceExportHtml(state, trace, "2026-01-01T00:00:00.000Z");
		expect(html).toContain(escapeTraceHtml(attack));
		expect(html).toContain("extension&lt;script&gt;");
		expect(html).toContain("session-&lt;unsafe&gt;");
		expect(html).toContain("conversation-&lt;script&gt;");
		expect(html).toContain("model&lt;/td&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
		for (const raw of ["<script", "<iframe", "<img", "<meta http-equiv=\"refresh\"", 'href="javascript:'] ) expect(html).not.toContain(raw);
		expect(html).toContain("default-src 'none'");
		expect(html).toContain("base-uri 'none'");
		expect(html).toContain("form-action 'none'");
	});

	it("exports transcript blocks as text rather than interpolating raw markup", () => {
		expect(traceTranscript(state.messages)).toContain(attack);
		expect(escapeTraceHtml("\"'<>&")).toBe("&quot;&#39;&lt;&gt;&amp;");
	});

	it("uses a safe local filename even for traversal and markup characters", () => {
		const malicious = { ...trace, sessionId: "../../session-<unsafe>" };
		for (const format of ["html", "json"] as const) {
			const name = traceExportFileName(malicious, format);
			expect(name).not.toMatch(/[\\/<>]/);
			expect(name.startsWith("pi-harness-")).toBe(true);
			expect(name.endsWith(format === "html" ? "-session.html" : "-trace.json")).toBe(true);
		}
	});
});

it("redacts transcript credentials by default and retains them only in explicit original rendering", () => {
	const privateState = { ...state, messages: [{ id: "secret", role: "user", content: [{ type: "text", text: "password=fake-trace-secret\nRepeated: fake-trace-secret" }] }] } as UiState;
	const safe = renderTraceExportHtml(privateState, trace);
	expect(safe).not.toContain("fake-trace-secret");
	expect(safe).toContain("[REDACTED]");
	const original = renderTraceExportHtml(privateState, trace, undefined, true);
	expect(original).toContain("fake-trace-secret");
	expect(original).toContain("credentials have not been redacted");
	expect(privateState.messages[0].content[0]).toMatchObject({ text: "password=fake-trace-secret\nRepeated: fake-trace-secret" });
});

it("counts failed tool calls per tool name in the compact diagnostic export", () => {
	const tools: UiTraceSnapshot["runs"][number]["tools"] = [
		{ toolCallId: "tool-1", toolName: "embedded_browser", startMs: 1, endMs: 2, status: "failed", isError: true },
		{ toolCallId: "tool-2", toolName: "embedded_browser", startMs: 2, endMs: 3, status: "failed", isError: true },
		{ toolCallId: "tool-3", toolName: "bash", startMs: 3, endMs: 4, status: "failed", isError: true },
		{ toolCallId: "tool-4", toolName: "edit", startMs: 4, endMs: 5, status: "failed", isError: true, failureCategory: "exact_match" },
		{ toolCallId: "tool-5", toolName: "bash", startMs: 5, endMs: 6, status: "measured" },
		{ toolCallId: "tool-6", toolName: "embedded_browser", startMs: 6, endMs: 7, status: "stale_snapshot" },
	];
	const [run] = summarizeTrace({ ...trace, runs: [{ ...trace.runs[0], tools }] }).runs;
	expect(run.toolFailures).toEqual({ embedded_browser: 2, bash: 1, edit: 1 });
	expect(run.editFailures).toEqual({ exact_match: 1 });
});

it("keeps queued request outcomes and candidates in the compact diagnostic export", () => {
	const request: UiTraceSnapshot["hostRequests"][number] = {
		hostRequestId: "queued", conversationId: "conversation", acceptedMs: 10,
		terminal: "unknown", mappingStatus: "ambiguous", reason: "prompt_consumption_not_observed",
		candidates: [{ hostRequestId: "queued", acceptedMs: 10, terminal: "unknown" }],
		metrics: { queue_wait_ms: { value: null, status: "ambiguous" } },
	};
	expect(summarizeTrace({ ...trace, hostRequests: [request] }).hostRequests[0]).toMatchObject(request);
});
