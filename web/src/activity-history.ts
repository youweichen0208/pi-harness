import type { OmpAgent, OmpJob, UiMessage } from "../../server/protocol.js";

interface HistoryJob extends OmpJob {
	source: string;
	delivery?: string;
}

/** Native job IDs are local to a runtime. Each launch owns its subsequent
 * delivery, even when a restored session allocates the same ID again. */
export function activityHistory(messages: readonly UiMessage[], streaming = true) {
	const latest = new Map<string, HistoryJob>();
	const byResult = new Map<string, HistoryJob[]>();
	const jobs: HistoryJob[] = [];
	const agents = new Map<string, OmpAgent>();
	const agentOwners = new Map<string, string>();
	const current = messages.findLastIndex(m => m.role === "user");
	for (const [index, message] of messages.entries()) {
		if (!message.jobs?.length) continue;
		const delivery = message.customType === "async-result";
		const batch: HistoryJob[] = [];
		for (const job of message.jobs) {
			const start = delivery && latest.get(job.id);
			if (start) {
				Object.assign(start, job, { delivery: message.id });
				continue;
			}
			// A saved launch without a terminal event cannot be revived by a
			// new turn. A later native delivery still replaces this fallback.
			const record = { ...job, status: jobState(job, streaming && index > current), source: message.id, ...(delivery && { delivery: message.id }) };
			latest.set(job.id, record);
			jobs.push(record);
			batch.push(record);
		}
		if (!delivery) byResult.set(message.id, batch);
	}
	for (const [index, message] of messages.entries()) {
		if (!message.agents?.length) continue;
		const saved = agentSnapshots(message.agents, byResult.get(message.id), streaming && index > current);
		for (const agent of saved) {
			agents.set(agent.id, agent);
			if (message.role === "toolResult") agentOwners.set(agent.id, message.id);
		}
	}
	return { byResult, agentOwners, jobs: jobs.reverse(), agents: [...agents.values()].reverse() };
}

export function agentSnapshots(agents: OmpAgent[], jobs: OmpJob[] | undefined, streaming: boolean) {
	return agents.map(agent => {
		const job = jobs?.find(j => j.type === "task" && (j.agentId ?? j.id) === agent.id);
		if (job) return { ...agent, status: jobState(job, streaming), durationMs: job.durationMs ?? agent.durationMs };
		if (!streaming && ["pending", "queued", "started", "running"].includes(agent.status)) return { ...agent, status: "interrupted" };
		return agent;
	});
}

/** Native agent objects retain their identity for live-only controls. */
export function visibleAgents(roster: OmpAgent[], saved: OmpAgent[], streaming: boolean) {
	const agents = streaming ? roster : agentSnapshots(roster, undefined, false);
	const visible = new Map(agents.map(agent => [agent.id, agent]));
	for (const agent of saved) {
		const existing = visible.get(agent.id);
		if (!existing || existing.status === "interrupted") visible.set(agent.id, agent);
	}
	return [...visible.values()];
}

export function jobKey(source: string, id: string) {
	return source + ":" + id;
}

export function jobState(job: OmpJob, streaming: boolean) {
	return job.status === "running" && !streaming ? "interrupted" : job.status;
}

export const jobLabels = {
	running: "backgroundRunning", failed: "toolFailedLabel", completed: "executionCompleted",
	cancelled: "toolCancelledLabel", interrupted: "toolInterruptedLabel",
} as const;
