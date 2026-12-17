import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { OmpJob, OmpTodo } from "../../protocol.js";

export const todoEntry = "harness:todos";
export const jobEntry = "harness:job";
export const isJobId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const statuses = new Set(["pending", "in_progress", "completed", "abandoned"]);
export function todoList(phases: unknown): OmpTodo[] {
	const todos: OmpTodo[] = [];
	let size = 0;
	if (!Array.isArray(phases) || phases.length > 128) throw Error("Invalid todo phases");
	for (const phase of phases) {
		if (typeof phase?.name !== "string" || !phase.name.trim() || phase.name.length > 240 ||
			!Array.isArray(phase.tasks) || !phase.tasks.length) throw Error("Invalid todo phase");
		for (const task of phase.tasks) {
			if (!statuses.has(task?.status) || typeof task.content !== "string" || !task.content.trim() ||
				task.content.length > 2000 || todos.length >= 500 || (size += phase.name.length + task.content.length) > 64000) throw Error("Invalid todo item");
			todos.push({ phase: phase.name.trim(), text: task.content.trim(), status: task.status });
		}
	}
	return todos;
}

export function jobIndex(value: unknown): OmpJob | undefined {
	if (!value || typeof value !== "object") return;
	const { id, label, type, status, exitCode, durationMs, truncated } = value as OmpJob;
	if (!isJobId(id) || type !== "bash_task" || typeof label !== "string" ||
		!["running", "completed", "failed", "cancelled", "interrupted"].includes(status)) return;
	return { id, type, label: label.slice(0, 240), status, exitCode: Number.isSafeInteger(exitCode) ? exitCode : undefined,
		durationMs: Number.isSafeInteger(durationMs) ? durationMs : undefined, truncated: truncated === true };
}

export function savedTasks(branch: readonly SessionEntry[]) {
	let todos: OmpTodo[] = [];
	const jobs = new Map<string, OmpJob>();
	for (const entry of branch) {
		if (entry.type !== "custom") continue;
		if (entry.customType === todoEntry) {
			try { todos = todoList(entry.data); } catch { /* Ignore malformed external entries. */ }
		} else if (entry.customType === jobEntry) {
			const job = jobIndex(entry.data);
			if (job) jobs.set(job.id, job.status === "running" ? { ...job, status: "interrupted" } : job);
		}
	}
	return { todos, jobs: [...jobs.values()].reverse() };
}
