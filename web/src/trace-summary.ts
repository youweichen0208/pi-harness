import type { UiTraceSnapshot } from "../../server/protocol.js";

/** Compact, content-free diagnostic export. Missing usage stays unknown. */
export function summarizeTrace(trace: UiTraceSnapshot) {
	return {
		schemaVersion: 2, format: "trace_summary", sessionId: trace.sessionId,
		coverage: trace.coverage, persistence: trace.persistence, privacy: trace.privacy,
		processObservation: trace.processObservation,
		hostRequests: trace.hostRequests.map(request => ({
			hostRequestId: request.hostRequestId, conversationId: request.conversationId, runId: request.runId,
			acceptedMs: request.acceptedMs, consumedMs: request.consumedMs, settledMs: request.settledMs,
			disposition: request.disposition, terminal: request.terminal, mappingStatus: request.mappingStatus,
			reason: request.reason, candidates: request.candidates, metrics: request.metrics,
		})),
		runs: trace.runs.map(run => ({
			runId: run.runId, purpose: run.purpose, conversationId: run.conversationId, sessionId: run.sessionId, status: run.status, startedAt: run.startedAt,
			agentStartMs: run.agentStartMs, agentSettledMs: run.agentSettledMs,
			aggregates: run.aggregates, hostStats: run.hostStats,
			requestCount: run.requests.length, toolCount: run.tools.length,
			compactions: run.compactions,
			editFailures: run.tools.filter(tool => tool.toolName === "edit" && tool.isError).reduce<Record<string, number>>((counts, tool) => {
				const category = tool.failureCategory ?? "unknown";
				counts[category] = (counts[category] ?? 0) + 1; return counts;
			}, {}),
			toolFailures: run.tools.filter(tool => tool.isError).reduce<Record<string, number>>((counts, tool) => {
				counts[tool.toolName] = (counts[tool.toolName] ?? 0) + 1; return counts;
			}, {}),
			usage: run.requests.map(request => ({ requestId: request.requestId, purpose: request.purpose, observationSource: request.observationSource, usage: request.usage, contextTokens: request.contextTokens, contextTokenSource: request.contextTokenSource })),
		})),
	};
}
