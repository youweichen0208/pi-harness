import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { PiJob, PiTodo } from "../../protocol.js";

export const todoEntry = "harness:todos";
export const jobEntry = "harness:job";
export const isJobId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const statuses = new Set<PiTodo["status"]>(["pending", "in_progress", "completed", "abandoned"]);
export interface SanitizedPhase {
	name: string;
	tasks: { content: string; status: PiTodo["status"] }[];
}
export function normalizePhases(phases: unknown): { phases: SanitizedPhase[]; todos: PiTodo[] } {
	const clean: SanitizedPhase[] = [];
	const todos: PiTodo[] = [];
	let size = 0;
	if (!Array.isArray(phases) || phases.length > 128) throw Error("Invalid todo phases");
	for (const phase of phases) {
		if (typeof phase?.name !== "string" || !phase.name.trim() || phase.name.length > 240 ||
			!Array.isArray(phase.tasks) || !phase.tasks.length) throw Error("Invalid todo phase");
		const phaseName = phase.name.trim();
		const cleanTasks: SanitizedPhase["tasks"] = [];
		for (const task of phase.tasks) {
			if (!statuses.has(task?.status) || typeof task.content !== "string" || !task.content.trim() ||
				task.content.length > 2000 || todos.length >= 500 || (size += phase.name.length + task.content.length) > 64000) throw Error("Invalid todo item");
			const content = task.content.trim();
			const status = task.status as PiTodo["status"];
			cleanTasks.push({ content, status });
			todos.push({ phase: phaseName, text: content, status });
		}
		clean.push({ name: phaseName, tasks: cleanTasks });
	}
	return { phases: clean, todos };
}
export function todoList(phases: unknown): PiTodo[] {
	return normalizePhases(phases).todos;
}

export function jobIndex(value: unknown): PiJob | undefined {
	if (!value || typeof value !== "object") return;
	const { id, label, type, status, exitCode, durationMs, truncated } = value as PiJob;
	if (!isJobId(id) || type !== "bash_task" || typeof label !== "string" ||
		!["running", "completed", "failed", "cancelled", "interrupted"].includes(status)) return;
	return { id, type, label: label.slice(0, 240), status, exitCode: Number.isSafeInteger(exitCode) ? exitCode : undefined,
		durationMs: Number.isSafeInteger(durationMs) ? durationMs : undefined, truncated: truncated === true };
}

export function savedTasks(branch: readonly SessionEntry[]) {
	let todos: PiTodo[] = [];
	const jobs = new Map<string, PiJob>();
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
