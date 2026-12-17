import type { OmpAgent, OmpJob, UiMessage } from "../../server/protocol.js";

interface HistoryJob extends OmpJob {
	source: string;
	delivery?: string;
	report?: string;
}

export function jobTitle(job: OmpJob) {
	return job.type === "task" ? job.agentId || job.id : job.label || job.id;
}

function childOutcome(status: string): OmpJob["status"] | undefined {
	switch (status) {
		case "completed": case "complete": return "completed";
		case "failed": case "error": return "failed";
		case "aborted": case "cancelled": return "cancelled";
		case "interrupted": return "interrupted";
	}
}

// Older snapshots omit the structured wait jobs. Accept only OMP's
// single-result header with the same ID in both places, never the output.
function legacyWait(message: UiMessage): OmpJob[] | undefined {
	const block = message.content[0];
	if (message.isError || block?.type !== "text" || typeof block.text !== "string") return;
	const header = block.text.slice(0, 1024).split("\n", 7);
	if (header[0] !== "## Completed (1)" || header[1] !== "" || !header[3]?.startsWith("Label: ")
		|| !header[4]?.startsWith("Delivery: ") || header[5] !== "```") return;
	const id = /^### (\S+) \[task\] — completed$/.exec(header[2])?.[1];
	const tag = header[6];
	if (!id || !tag?.startsWith('<task-result id="' + id + '" ') || !tag.endsWith(">") || !tag.includes(' status="completed"')) return;
	const duration = / duration="(?:(\d+)h)?(?:(\d+)m)?(\d+)s"/.exec(tag);
	const seconds = duration && (Number(duration[1] ?? 0) * 3600 + Number(duration[2] ?? 0) * 60 + Number(duration[3]));
	return [{ id, type: "task", status: "completed", ...(seconds !== null && Number.isSafeInteger(seconds * 1000) && { durationMs: seconds * 1000 }) }];
}

/** Native job IDs are local to a runtime. Each launch owns its subsequent
 * delivery, even when a restored session allocates the same ID again. */
export function activityHistory(messages: readonly UiMessage[], streaming = true, roster: readonly OmpAgent[] = [], background: readonly OmpJob[] = []) {
	const latest = new Map<string, HistoryJob>();
	const byResult = new Map<string, HistoryJob[]>();
	const jobs: HistoryJob[] = [];
	const agents = new Map<string, OmpAgent>();
	const agentOwners = new Map<string, string>();
	const current = messages.findLastIndex(m => m.role === "user");
	const launches = new Map<string, number>();
	for (const message of messages) {
		const report = message.role === "toolResult" && ["wait", "task_status", "task_output", "task_wait", "task_cancel"].includes(message.toolName ?? "");
		const entries = message.jobs ?? (report ? legacyWait(message) : undefined);
		if (!entries?.length) continue;
		const delivery = message.customType === "async-result";
		const batch: HistoryJob[] = [];
		for (const job of entries) {
			const start = latest.get(job.id);
			if (report) {
				// A poll describes an existing launch. It must never start a job
				// or replace a terminal result with an older running snapshot.
				if (start && !start.delivery && start.status === "running" && job.type === start.type && job.status !== "running") {
					Object.assign(start, job, { report: message.id });
				}
				continue;
			}
			if (delivery && start) {
				Object.assign(start, job, { delivery: message.id });
				continue;
			}
			if (!delivery && job.type === "task") {
				const child = job.agentId ?? job.id;
				launches.set(child, (launches.get(child) ?? 0) + 1);
			}
			const record = { ...job, source: message.id, ...(delivery && { delivery: message.id }) };
			latest.set(job.id, record);
			jobs.push(record);
			batch.push(record);
		}
		if (!delivery) byResult.set(message.id, batch);
	}
	// A background command can outlive the turn that created it or be
	// compacted out of the chat. Keep one row per registered launch.
	for (const job of background.slice().reverse()) {
		const prior = latest.get(job.id);
		if (prior) Object.assign(prior, job);
		else jobs.push({ ...job, source: "" });
	}
	const children = new Map(roster.map(agent => [agent.id, agent]));
	for (const [index, message] of messages.entries()) {
		const batch = byResult.get(message.id);
		const active = streaming && index > current;
		for (const job of batch ?? []) {
			if (job.status !== "running") continue;
			// Older servers only have the child roster. A name alone cannot
			// identify an invocation when the same child was launched twice.
			if (job.type === "task") {
				const id = job.agentId ?? job.id;
				const local = message.agents?.find(agent => agent.id === id);
				const child = children.get(id);
				const matches = child?.parentToolCallId ? child.parentToolCallId === message.toolCallId : local && launches.get(id) === 1;
				const agent = local && childOutcome(local.status) ? local : matches ? child : undefined;
				const outcome = agent && childOutcome(agent.status);
				if (outcome) {
					job.status = outcome;
					if (agent.durationMs !== undefined) job.durationMs = agent.durationMs;
				}
			}
			job.status = jobState(job, active);
		}
		if (!message.agents?.length) continue;
		const saved = agentSnapshots(message.agents, batch, active);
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
	return job.status === "running" && !streaming && !(job.type === "bash_task" && job.outputUrl) ? "interrupted" : job.status;
}

export const jobLabels = {
	running: "backgroundRunning", failed: "toolFailedLabel", completed: "executionCompleted",
	cancelled: "toolCancelledLabel", interrupted: "toolInterruptedLabel",
} as const;
