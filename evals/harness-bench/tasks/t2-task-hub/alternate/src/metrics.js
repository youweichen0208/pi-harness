import { STATUSES } from "./protocol.js";
export function summarizeMetrics(jobs) {
	const byStatus = Object.fromEntries(STATUSES.map(s => [s,jobs.filter(j=>j.status===s).length]));
	const all = jobs.map(job=>job.durationMs).filter(Number.isFinite).sort((a,b)=>a-b);
	const pick = q => all[Math.ceil(q*all.length)-1] ?? null;
	const failureRate = byStatus.failed / (byStatus.failed+byStatus.completed) || 0;
	return { total:jobs.length, byStatus, failureRate, durationMs:{ count: all.length, p50:pick(.5), p95:pick(.95) } };
}
