import type { UiTraceMetric, UiTraceRun } from "./protocol.js";

export function formatTraceMs(value: number | null | undefined): string {
	if (value === null || value === undefined || !Number.isFinite(value)) return "—";
	if (Math.abs(value) < 1) return `${(value * 1000).toFixed(0)}µs`;
	if (Math.abs(value) < 1000) return `${value.toFixed(Math.abs(value) < 10 ? 2 : 1)}ms`;
	return `${(value / 1000).toFixed(2)}s`;
}

export function traceMetric(metric: UiTraceMetric | undefined): { text: string; status: string } {
	if (!metric) return { text: "—", status: "unmeasured" };
	return { text: metric.status === "measured" ? formatTraceMs(metric.value) : metric.status, status: metric.status };
}

export function traceShare(run: UiTraceRun, key: string) {
	const total = run.aggregates.agent_active_wall_ms;
	const part = run.aggregates[key];
	if (total?.status !== "measured" || !total.value || part?.status !== "measured" || part.value == null) return "";
	return ((100 * part.value) / total.value).toFixed(1) + "%";
}
