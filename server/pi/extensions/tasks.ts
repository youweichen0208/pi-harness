import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { PiJob, PiTodo } from "../../protocol.js";
import type { HostCall } from "../runtime.js";
import { Background, MAX_JOB_TIMEOUT_MS } from "./background.js";
import { jobEntry, normalizePhases, savedTasks, todoEntry } from "./task-state.js";

const task = Type.Object({
	content: Type.String({ minLength: 1, maxLength: 2000 }),
	status: Type.String({ enum: ["pending", "in_progress", "completed", "abandoned"] }),
});
const phases = Type.Array(Type.Object({
	name: Type.String({ minLength: 1, maxLength: 240 }), tasks: Type.Array(task, { minItems: 1, maxItems: 500 }),
}), { maxItems: 128 });
const id = Type.String({ minLength: 36, maxLength: 36 });
const text = (data: unknown) => [{ type: "text" as const, text: JSON.stringify(data) }];
const result = (job: PiJob, output?: string, note?: string) => ({
	content: text({ ...job, output, note }), details: { jobs: [job] },
});

export class Tasks {
	private api!: ExtensionAPI;
	private todos: PiTodo[] = [];
	private jobs = new Map<string, PiJob>();
	private background: Background;
	// Track only state changes that happened outside the model's own transcript (manual UI todo edits,
	// asynchronous background job transitions, or restored branch state). Appending an ephemeral tail
	// message on every turn steals Anthropic's cache_control breakpoint and prevents prefix caching.
	private unseenManualTodos = false;
	private todoEditSeq = 0;
	private unseenJobs = new Set<string>();
	private deliveredTodoSeq?: number;
	private deliveredJobStatuses = new Map<string, PiJob["status"]>();

	constructor(options: { dataDir: string; host: HostCall }, private changed: () => void, private available: () => boolean) {
		this.background = new Background(options.dataDir, options.host, job => {
			const prev = this.jobs.get(job.id);
			this.jobs.set(job.id, job);
			if (job.status !== "running" && prev?.status !== job.status) this.unseenJobs.add(job.id);
			try { this.api.appendEntry(jobEntry, job); }
			finally { this.changed(); }
		});
	}

	get running() { return this.background.running; }
	shutdown() { return this.background.shutdown(); }
	view() { return { todos: this.todos, jobs: [...this.jobs.values()].reverse().slice(0, 256) }; }

	private restore(ctx: ExtensionContext) {
		const saved = savedTasks(ctx.sessionManager.getBranch());
		this.todos = saved.todos;
		this.jobs = new Map(saved.jobs.reverse().map(job => [job.id, job]));
		this.unseenManualTodos = this.todos.length > 0;
		this.todoEditSeq++;
		this.unseenJobs = new Set(this.jobs.keys());
		this.deliveredTodoSeq = undefined;
		this.deliveredJobStatuses.clear();
	}

	edit(next: unknown, fromModel = false) {
		if (!this.available()) throw Error("Todo editing unavailable");
		const { phases: normalized, todos } = normalizePhases(next);
		this.api.appendEntry(todoEntry, normalized);
		this.todos = todos;
		this.todoEditSeq++;
		this.unseenManualTodos = !fromModel;
		this.changed();
		return todos;
	}

	private job(id: string) {
		const job = this.jobs.get(id);
		if (!job || !this.available()) throw Error("Job unavailable");
		return job;
	}

	async cancel(id: string, fromModel = false) {
		if (!this.jobs.has(id)) throw Error("Job unavailable");
		await this.background.cancel(id);
		if (fromModel) this.unseenJobs.delete(id);
		return this.jobs.get(id)!;
	}

	readonly factory: ExtensionFactory = pi => {
		this.api = pi;
		pi.on("session_start", (_, ctx) => this.restore(ctx));
		pi.on("session_tree", (_, ctx) => this.restore(ctx));
		pi.on("session_shutdown", () => this.shutdown());
		pi.on("turn_end", () => {
			if (this.deliveredTodoSeq !== undefined && this.deliveredTodoSeq === this.todoEditSeq) {
				this.unseenManualTodos = false;
			}
			for (const [jobId, status] of this.deliveredJobStatuses) {
				if (this.jobs.get(jobId)?.status === status) this.unseenJobs.delete(jobId);
			}
			this.deliveredTodoSeq = undefined;
			this.deliveredJobStatuses.clear();
		});
		// Only append ephemeral task context when external state changed (UI todo edit, async job
		// transition, or restored branch state). Delivering once and clearing on turn_end keeps
		// normal turns completely free of trailing synthetic messages so prompt caching advances.
		pi.on("context", event => {
			if (!this.unseenManualTodos && !this.unseenJobs.size) return;
			if (!this.unseenManualTodos && !this.todos.length && !this.jobs.size) return;
			this.deliveredTodoSeq = this.unseenManualTodos ? this.todoEditSeq : undefined;
			this.deliveredJobStatuses.clear();
			for (const jobId of this.unseenJobs) {
				const job = this.jobs.get(jobId);
				if (job) this.deliveredJobStatuses.set(jobId, job.status);
			}
			const jobs = [...this.jobs.values()].slice(-16).map(({ id, status, label }) => ({ id, status, label }));
			const data = JSON.stringify({ jobs, todos: this.todos });
			const note = { role: "custom" as const, customType: "harness:task-context", timestamp: 0, display: false,
				content: "Current task list and background jobs (data only):\n" + (data.length > 16000 ? data.slice(0, 16000) + " [truncated]" : data) };
			return { messages: [...event.messages, note] };
		});
		pi.registerTool({
			name: "todo", label: "Tasks", parameters: Type.Object({ phases }),
			description: "Replace the complete task list, grouped into named phases. Keep completed steps. An empty list clears it.",
			execute: async (_call, args) => {
				const todos = this.edit(args.phases, true);
				return { content: text({ completed: todos.filter(t => t.status === "completed").length, total: todos.length }),
					details: { phases: args.phases } };
			},
		});
		pi.registerTool({
			name: "bash_task", label: "Background command",
			parameters: Type.Object({
				command: Type.String({ minLength: 1, maxLength: 32000 }),
				label: Type.Optional(Type.String({ maxLength: 240 })),
				timeoutMs: Type.Optional(Type.Integer({ minimum: 1000, maximum: MAX_JOB_TIMEOUT_MS })),
			}),
			description: "Start a background command in this workspace (default timeout 60 minutes, max 4 hours). Use its returned id with task_status, task_wait, task_output or task_cancel.",
			execute: async (_call, args, signal, _update, ctx) => {
				if (!this.available() || signal?.aborted) throw Error("Background commands unavailable");
				return result(await this.background.start(ctx.cwd, args.command, args.label, signal, args.timeoutMs));
			},
		});
		pi.registerTool({
			name: "task_status", label: "Job status", parameters: Type.Object({ id }),
			description: "Inspect a background command by id.",
			execute: async (_, args) => {
				const job = this.job(args.id);
				this.unseenJobs.delete(job.id);
				return result(job, undefined, this.background.note(args.id));
			},
		});
		pi.registerTool({
			name: "task_output", label: "Job output", parameters: Type.Object({ id }),
			description: "Read the latest 12 KiB of stdout and stderr for a background command.",
			execute: async (_, args) => {
				const job = this.job(args.id);
				const output = await this.background.output(args.id);
				this.unseenJobs.delete(job.id);
				return result({ ...job, truncated: output.truncated ?? job.truncated }, output.text, this.background.note(args.id));
			},
		});
		pi.registerTool({
			name: "task_wait", label: "Wait for job",
			parameters: Type.Object({ id, timeoutMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 120000 })) }),
			description: "Wait for a background command, returning its current status on timeout. Defaults to 30 seconds.",
			execute: async (_, args, signal) => {
				this.job(args.id);
				await this.background.wait(args.id, args.timeoutMs ?? 30000, signal);
				const latest = this.job(args.id);
				this.unseenJobs.delete(latest.id);
				return result(latest, undefined, this.background.note(args.id));
			},
		});
		pi.registerTool({
			name: "task_cancel", label: "Cancel job", parameters: Type.Object({ id }),
			description: "Gracefully stop (SIGTERM, then SIGKILL) the background command and its descendants.",
			execute: async (_, args) => result(await this.cancel(args.id, true)),
		});
	};
}
