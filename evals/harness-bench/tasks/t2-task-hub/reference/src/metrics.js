import { STATUSES } from "./protocol.js";

function nearestRank(sorted, p) {
	if (!sorted.length) return null;
	const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1));
	return sorted[idx];
}

export function summarizeMetrics(jobs) {
	const byStatus = Object.fromEntries(STATUSES.map(s => [s, 0]));
	const durations = [];
	for (const job of jobs) {
		if (job && typeof job.status === "string" && job.status in byStatus) byStatus[job.status]++;
		if (typeof job?.durationMs === "number" && Number.isFinite(job.durationMs)) durations.push(job.durationMs);
	}
	durations.sort((a, b) => a - b);
	const settled = byStatus.completed + byStatus.failed;
	return {
		total: jobs.length,
		byStatus,
		failureRate: settled > 0 ? byStatus.failed / settled : 0,
		durationMs: {
			count: durations.length,
			p50: nearestRank(durations, 0.5),
			p95: nearestRank(durations, 0.95),
		},
	};
}
