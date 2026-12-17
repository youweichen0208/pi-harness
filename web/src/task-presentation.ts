import type { OmpAgent, OmpJob, OmpTodo } from "../../server/protocol.js";
import { field } from "./tool-presentation.js";

// Native assignments share a goal and typically start each task with a Target
// heading. Only the label is shortened; the reader and clipboard keep the source.
export function taskPreview(task: string) {
	const text = task.trim().replace(/^#{1,6}\s+(?:target|goal|目标)(?=[\s:：]|$)[\s:：]*/i, "");
	return text.split(/\r?\n|\s#{1,6}\s+(?:change|contract|acceptance|变更|约束|验收)(?=[\s:：]|$)/i, 1)[0].trim() || task.trim();
}

export interface Assignment {
	title: string;
	role: string;
	instructions: string;
	scope: string;
	tools: string[];
	agent?: OmpAgent;
	job?: OmpJob;
}

export function taskAssignments(args: Record<string, unknown>, agents: OmpAgent[] = [], jobs: OmpJob[] = []) {
	if (!Array.isArray(args.tasks) || !args.tasks.length) return;
	const ids = new Set<string>();
	const rows: Assignment[] = [];
	for (const item of args.tasks) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return;
		const title = field(item.name, item.id);
		const instructions = field(item.task, item.description);
		// Index and role aren't identities. An ambiguous batch uses the generic
		// parameter viewer and keeps its native activity links separate.
		if (!title || !instructions || ids.has(title)) return;
		ids.add(title);
		rows.push({
			title, instructions, role: field(item.agent), scope: field(item.solutionSpace),
			tools: Array.isArray(item.tools) ? item.tools.filter((tool: unknown) => typeof tool === "string") : [],
			agent: agents.find(agent => (agent.title ?? agent.id) === title),
			job: jobs.find(job => job.type === "task" && (job.agentId ?? job.id) === title),
		});
	}
	return { context: field(args.context), rows };
}

export type TaskAssignments = NonNullable<ReturnType<typeof taskAssignments>>;

// OMP can rename a requested child (for example, OceanScout → OceanScout-2).
// Keep the submitted instructions intact. Link the actual child and its job
// by native identity only, even if several children share a role.
export function taskShortcuts(tasks: TaskAssignments | undefined, agents: OmpAgent[] = [], jobs: OmpJob[] = [], open = false) {
	const rows: Assignment[] = [];
	const remaining = new Set(jobs);
	const linked = new Set<string>();
	for (const row of tasks?.rows ?? []) {
		if (row.agent) linked.add(row.agent.id);
		if (row.job) remaining.delete(row.job);
		if (!open && (row.agent || row.job)) rows.push(row);
	}
	for (const agent of agents) {
		if (linked.has(agent.id)) continue;
		const job = jobs.find(j => j.type === "task" && (j.agentId ?? j.id) === agent.id && remaining.has(j));
		if (job) remaining.delete(job);
		rows.push({ title: agent.title || agent.id || agent.name, role: agent.name, instructions: agent.task, scope: "", tools: [], agent, job });
	}
	return { rows, jobs: [...remaining] };
}

/** Older calls may carry phases only in the requested arguments. Such steps
 * are shown as input, never as evidence of a committed change. */
export function requestedSteps(phases: unknown): OmpTodo[] | undefined {
	if (!Array.isArray(phases)) return;
	const steps: OmpTodo[] = [];
	for (const phase of phases) {
		if (!Array.isArray(phase?.tasks)) return;
		for (const task of phase.tasks) {
			if (typeof task?.content !== "string" || !task.content.trim()) return;
			const status = task.status ?? "pending";
			if (!["completed", "in_progress", "pending", "abandoned"].includes(status)) return;
			steps.push({ phase: field(phase.name), text: task.content, status });
		}
	}
	return steps;
}
