import type { UiTraceRun } from "../../server/protocol.js";
export { formatTraceMs, traceMetric, traceShare } from "../../server/trace-format.js";

export function traceRunsFilter(runs: UiTraceRun[], query: string): UiTraceRun[] {
	const normalized = query.trim().toLowerCase();
	if (!normalized) return runs;
	return runs.filter(run => [run.status, run.runId, run.purpose, ...run.requests.flatMap(request => [request.provider, request.api, request.model, request.status]), ...run.tools.flatMap(tool => [tool.toolName, tool.status])].some(value => value?.toLowerCase().includes(normalized)));
}

/** Input spans are sorted by start and belong to one host category. */
export function mergeHostIntervals(group: readonly { start: number; end: number }[], lo: number, hi: number) {
	const merged: { start: number; end: number }[] = [];
	for (const span of group) {
		const start = Math.max(lo, span.start);
		const end = Math.min(hi, span.end);
		if (end < start) continue;
		const last = merged.at(-1);
		if (last && start <= last.end) last.end = Math.max(last.end, end);
		else merged.push({ start, end });
	}
	return merged;
}
