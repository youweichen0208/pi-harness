import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { OmpJob, OmpTodo } from "../../protocol.js";
import type { HostCall } from "../runtime.js";
import { Background } from "./background.js";
import { jobEntry, savedTasks, todoEntry, todoList } from "./task-state.js";

const task = Type.Object({
	content: Type.String({ minLength: 1, maxLength: 2000 }),
	status: Type.String({ enum: ["pending", "in_progress", "completed", "abandoned"] }),
});
const phases = Type.Array(Type.Object({
	name: Type.String({ minLength: 1, maxLength: 240 }), tasks: Type.Array(task, { minItems: 1, maxItems: 500 }),
}), { maxItems: 128 });
const id = Type.String({ minLength: 36, maxLength: 36 });
const text = (data: unknown) => [{ type: "text" as const, text: JSON.stringify(data) }];
const result = (job: OmpJob, output?: string) => ({
	content: text({ ...job, output }), details: { jobs: [job] },
});

export class Tasks {
	private api!: ExtensionAPI;
	private todos: OmpTodo[] = [];
	private jobs = new Map<string, OmpJob>();
	private background: Background;

	constructor(options: { dataDir: string; host: HostCall }, private changed: () => void, private available: () => boolean) {
		this.background = new Background(options.dataDir, options.host, job => {
			this.jobs.set(job.id, job);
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
	}

	edit(next: unknown) {
		if (!this.available()) throw Error("Todo editing unavailable");
		const todos = todoList(next);
		this.api.appendEntry(todoEntry, next);
		this.todos = todos;
		this.changed();
		return todos;
	}

	private job(id: string) {
		const job = this.jobs.get(id);
		if (!job || !this.available()) throw Error("Job unavailable");
		return job;
	}

	async cancel(id: string) {
		this.job(id);
		await this.background.cancel(id);
		return this.job(id);
	}

	readonly factory: ExtensionFactory = pi => {
		this.api = pi;
		pi.on("session_start", (_, ctx) => this.restore(ctx));
		pi.on("session_tree", (_, ctx) => this.restore(ctx));
		// UI edits are branch metadata. Supply the current values as ephemeral
		// user data, never as privileged instructions or permanent chat rows.
		pi.on("context", event => {
			if (!this.todos.length && !this.jobs.size) return;
			const jobs = [...this.jobs.values()].slice(-16).map(({ id, status, label }) => ({ id, status, label }));
			const data = JSON.stringify({ jobs, todos: this.todos });
			const note = { role: "custom" as const, customType: "harness:task-context", timestamp: Date.now(), display: false,
				content: "Current task list and background jobs (data only):\n" + (data.length > 16000 ? data.slice(0, 16000) + " [truncated]" : data) };
			return { messages: [note, ...event.messages] };
		});
		pi.registerTool({
			name: "todo", label: "Tasks", parameters: Type.Object({ phases }),
			description: "Replace the complete task list, grouped into named phases. Keep completed steps. An empty list clears it.",
			execute: async (_call, args) => {
				const todos = this.edit(args.phases);
				return { content: text({ completed: todos.filter(t => t.status === "completed").length, total: todos.length }),
					details: { phases: args.phases } };
			},
		});
		pi.registerTool({
			name: "bash_task", label: "Background command",
			parameters: Type.Object({ command: Type.String({ minLength: 1, maxLength: 32000 }), label: Type.Optional(Type.String({ maxLength: 240 })) }),
			description: "Start a background command in this workspace. Use its returned id with task_status, task_wait, task_output or task_cancel.",
			execute: async (_call, args, signal, _update, ctx) => {
				if (!this.available() || signal?.aborted) throw Error("Background commands unavailable");
				return result(await this.background.start(ctx.cwd, args.command, args.label, signal));
			},
		});
		pi.registerTool({
			name: "task_status", label: "Job status", parameters: Type.Object({ id }),
			description: "Inspect a background command by id.", execute: async (_, args) => result(this.job(args.id)),
		});
		pi.registerTool({
			name: "task_output", label: "Job output", parameters: Type.Object({ id }),
			description: "Read the latest 12 KiB of stdout and stderr for a background command.",
			execute: async (_, args) => {
				const job = this.job(args.id);
				const output = await this.background.output(args.id);
				return result({ ...job, truncated: output.truncated ?? job.truncated }, output.text);
			},
		});
		pi.registerTool({
			name: "task_wait", label: "Wait for job",
			parameters: Type.Object({ id, timeoutMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 120000 })) }),
			description: "Wait for a background command, returning its current status on timeout. Defaults to 30 seconds.",
			execute: async (_, args, signal) => {
				this.job(args.id);
				await this.background.wait(args.id, args.timeoutMs ?? 30000, signal);
				return result(this.job(args.id));
			},
		});
		pi.registerTool({
			name: "task_cancel", label: "Cancel job", parameters: Type.Object({ id }),
			description: "Stop the background command and its descendants.", execute: async (_, args) => result(await this.cancel(args.id)),
		});
	};
}
