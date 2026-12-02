import { monitorEventLoopDelay } from "node:perf_hooks";

let histogram: ReturnType<typeof monitorEventLoopDelay> | undefined;
let startedAt: string | undefined;
/** One histogram per process, shared across clients and sessions. */
export function startEventLoopObservation(): void {
	if (histogram) return;
	histogram = monitorEventLoopDelay({ resolution: 20 });
	startedAt = new Date().toISOString();
	histogram.enable();
}
export function eventLoopObservation() {
	const sampled = histogram && histogram.count > 0 ? histogram : undefined;
	return {
		scope: "process" as const,
		processId: process.pid,
		startedAt,
		resolutionMs: 20,
		samples: histogram?.count ?? 0,
		p99Ms: sampled ? sampled.percentile(99) / 1e6 : null,
		maxMs: sampled ? sampled.max / 1e6 : null,
		meanMs: sampled ? sampled.mean / 1e6 : null,
	};
}
