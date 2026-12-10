import { owningAssistant, todoProjection } from "./engineering-todo.js";
import { acquireRemoteExecution, registerRemoteContext } from "./remote-context.js";
import { startRemoteExecution, type RemoteExecutionResult } from "./remote-execution.js";
import { commandPolicy } from "./node-command-policy.js";
import { taskDeadline, enforceTaskDeadline } from "./task-deadline.js";
import { waitForTask } from "./task-wait.js";
import { StringDecoder } from "node:string_decoder";
import { Type } from "typebox";
import { createBashToolDefinition, createLocalBashOperations, type ExtensionFactory, type SessionManager, type SettingsManager } from "@earendil-works/pi-coding-agent";
import { getDocumentSettings } from "./document-extension-settings.js";
import type { BackgroundCommand } from "./protocol.js";

const registry = new WeakMap<SessionManager, Map<string, Task>>();
const recordType = "pi-harness:background-command";
interface Task {
	view: BackgroundCommand;
	request?: string;
	detach(): void;
	stop(): void;
	pending: boolean;
	suppressDelivery?: boolean;
	restored?: boolean;
	marker?: string;
	finished?: Promise<unknown>;
}
const currentRequest = (session: SessionManager) => todoProjection(session).request;
type CommandRecords = Map<string, { marker: string; view: BackgroundCommand }>;
const commandBranches = new WeakMap<SessionManager, { leaf: unknown; records: CommandRecords }>();
function branchRecords(session: SessionManager): CommandRecords {
	const id = session.getLeafId();
	const leaf = id ? session.getEntry(id) : undefined;
	const cached = commandBranches.get(session);
	if (cached && cached.leaf === leaf) return cached.records;
	const records: CommandRecords = new Map();
	const branch = session.getBranch();
	for (const entry of branch) {
		if (entry.type !== "custom" || entry.customType !== recordType) continue;
		const view = entry.data as BackgroundCommand;
		if (!view?.id) continue;
		records.set(view.id, { marker: records.get(view.id)?.marker ?? entry.id, view });
	}
	// Older receipts carry only a call ID. Recover a label and jump target
	// only if exactly one matching native call precedes the detach marker.
	const legacy = new Set([...records.values()].filter(r => !r.view.command).map(r => r.view.id));
	if (legacy.size) {
		const sources = new Map<string, { command: string; assistantEntryId: string } | null>();
		for (const entry of branch) {
			if (entry.type === "message" && entry.message.role === "assistant") {
				for (const call of entry.message.content) {
					if (call.type !== "toolCall" || !legacy.has(call.id)) continue;
					const record = records.get(call.id)!;
					if (call.name !== (record.view.nodeId ? "remote_exec" : "bash") || typeof call.arguments.command !== "string") continue;
					sources.set(call.id, sources.has(call.id) ? null : { command: call.arguments.command.slice(0, 512), assistantEntryId: entry.id });
				}
			} else if (entry.type === "custom" && entry.customType === recordType) {
				const id = (entry.data as BackgroundCommand)?.id;
				const source = sources.get(id);
				const record = records.get(id);
				if (record?.marker === entry.id && source) record.view = { ...record.view, ...source };
			}
		}
	}
	commandBranches.set(session, { leaf, records });
	return records;
}
export function commandViews(session: SessionManager) {
	const live = registry.get(session);
	const records = branchRecords(session);
	const views = Array.from(records.values(), ({ marker, view }) => {
		const task = live?.get(view.id);
		if (task?.marker === marker && !task.restored) return { ...task.view };
		return { ...view, state: view.state === "foreground" || view.state === "background" ? "interrupted" as const : view.state };
	});
	for (const task of live?.values() ?? []) {
		if (task.view.state !== "foreground") continue;
		if (task.request === currentRequest(session) || session.getBranch().some(entry => entry.id === task.view.assistantEntryId)) views.push({ ...task.view });
	}
	return views;
}
export function hasRunningCommand(session: SessionManager) {
	for (const task of registry.get(session)?.values() ?? []) {
		if (task.pending || task.view.state === "foreground" || task.view.state === "background") return true;
	}
	return false;
}
export function controlCommand(session: SessionManager, id: string, action: "detach" | "stop") {
	const task = registry.get(session)?.get(id);
	if (action === "detach") task?.detach();
	if (action === "stop") task?.stop();
}
export function stopRequestCommands(session: SessionManager) {
	const request = currentRequest(session);
	for (const task of registry.get(session)?.values() ?? []) if (task.request === request) task.stop();
}
// Keep tool guidance and running-task receipts on the same continuation contract.
const backgroundContinuation = [
	"Yield on Background Tasks (Background Task Continuation): When a background task returns a task ID with `willNotify: true`:",
	"Continue only with useful work that does not depend on the background result.",
	"If no independent work remains, briefly explain what is pending and end the current response.",
	"The background task continues running independently. Its completion notification will trigger continuation automatically.",
	"Do not use sleep commands, idle loops, repeated status checks, or other tool calls solely to keep the current turn alive while waiting.",
	"Ending the current response does not mean the overall task is complete.",
	"Resume dependent work when the completion notification arrives.",
	"Sleep commands remain valid for legitimate execution requirements, such as retry backoff, timed tests, or service initialization.",
].join(" ");
const backgroundNote = `Running in the background. Completion will be delivered automatically on this conversation branch; do not poll. Silence alone does not indicate a hung command. ${backgroundContinuation}`;
/** Probe batching and Windows path semantics describe the local shell only. */
const localBashGuidelines = (platform: NodeJS.Platform) => [
	"Batch independent probes: when several probes read the same file or data, combine them into one script and print every slice in a single command; issue tool calls that do not depend on each other in parallel instead of one per request.",
	...(platform === "win32" ? [
		"On Windows this shell is Git Bash/MSYS: /tmp and other MSYS paths are not visible to native Windows programs (python, cmd, powershell). Use workspace-relative paths, or cygpath -w when handing a path to a native program.",
		"Windows reserved device names (NUL, CON, AUX, PRN, COM1-9, LPT1-9) cannot be created or removed through ordinary paths: git ignores them and ordinary delete commands fail. Check for them before stash/clean/delete, and remove them with a \\\\?\\ prefixed path.",
	] : []),
];
const backgroundPromptGuidelines = [
	"When asked to wait, monitor, or be notified on completion or failure, run a command that stays alive until that event and set background: true immediately. A one-shot status query is not monitoring.",
	"For GitHub Actions, use gh run watch <id> --exit-status rather than a one-time gh run view.",
	"Promise automatic completion notification only after receiving a background task ID and willNotify: true. Giving the user a command to run does not start an agent-managed monitor.",
	backgroundContinuation,
];
/** Local shells add probe batching and Windows path guidance; remote nodes keep the background rules only. */
export function bashPromptGuidelines(native: { promptGuidelines?: string[] } | undefined, isRemote: boolean, platform: NodeJS.Platform = process.platform): string[] {
	return [...(isRemote ? [] : [...(native?.promptGuidelines ?? []), ...localBashGuidelines(platform)]), ...backgroundPromptGuidelines];
}
function taskReport(task: Task, cursor?: number) {
	const v = task.view;
	const willNotify = v.state === "background" && !task.suppressDelivery;
	return {
		...v,
		output: v.output.slice(Math.max(0, (cursor ?? 0) - v.cursor + v.output.length)),
		elapsedMs: Math.max(0, (v.endedAt ?? Date.now()) - v.startedAt),
		lastOutputAtMs: v.lastOutputAtMs ?? null,
		...(cursor === undefined ? {} : { unchanged: cursor === v.cursor }),
		willNotify,
		...(willNotify ? { note: backgroundNote } : {}),
	};
}
const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: undefined });

export function backgroundBash(session: SessionManager, settings: SettingsManager, changed: () => void, trace: (view: BackgroundCommand) => void, remote?: { clientId: string; conversationId: () => string | undefined }): ExtensionFactory {
	return pi => {
		const tasks = new Map<string, Task>();
		const revokeRemote = remote ? registerRemoteContext(session, remote.clientId, remote.conversationId) : undefined;
		let closed = false;
		let notify: ReturnType<typeof setTimeout> | undefined;
		pi.on("session_start", () => {
			registry.set(session, tasks);
			for (const { marker, view } of branchRecords(session).values()) {
				tasks.set(view.id, { restored: true, marker, request: view.originatingUserEntryId, view: { ...view, state: ["foreground", "background"].includes(view.state) ? "interrupted" : view.state }, pending: false, detach() {}, stop() {} });
			}
		});
		pi.on("session_shutdown", async () => {
			closed = true;
			revokeRemote?.();
			clearTimeout(notify);
			for (const task of tasks.values()) task.stop();
			await Promise.allSettled([...tasks.values()].map(task => task.finished));
			if (registry.get(session) === tasks) registry.delete(session);
		});
		if (!getDocumentSettings().backgroundEnabled) return;
		pi.on("session_tree", () => {
			for (const task of tasks.values()) {
				task.suppressDelivery = true;
				task.pending = false;
			}
		});
		const takeResults = () => {
			if (![...tasks.values()].some(t => t.pending)) return;
			const branch = new Set(session.getBranch().map(entry => entry.id));
			const ready = [...tasks.values()].filter(task => task.pending && task.marker && branch.has(task.marker));
			if (!ready.length) return;
			for (const task of ready) task.pending = false;
			return { type: "custom_message" as const, customType: "background-results", content: JSON.stringify(ready.map(task => ({
				...task.view, originatingUserEntryId: task.request,
			}))), details: { todoCommands: ready.map(({ view }) => ({ id: view.id, requestId: view.originatingUserEntryId, taskId: view.engineeringTaskId })) }, display: false };
		};
		const deliver = (event: { outcome: string }, ctx: { hasPendingMessages(): boolean }) => {
			if (event.outcome === "aborted" || ctx.hasPendingMessages()) return;
			const message = takeResults();
			if (message) return { entries: [message], continue: true };
		};
		pi.on("turn_end", deliver);
		pi.on("agent_before_settle", deliver);
		const scheduleIdleDelivery = (ctx: { isIdle(): boolean }) => {
			if (notify || closed) return;
			notify = setTimeout(() => {
				notify = undefined;
				if (!ctx.isIdle() || closed) return;
				const message = takeResults();
				if (message) pi.sendMessage(message, { triggerTurn: true });
			}, 25);
		};
		pi.on("agent_settled", (event, ctx) => {
			if (event.aborted) stopRequestCommands(session);
			else if ([...tasks.values()].some(task => task.pending)) scheduleIdleDelivery(ctx);
		});
		const options = { shellPath: settings.getShellPath(), commandPrefix: settings.getShellCommandPrefix() };
		const native = createBashToolDefinition(session.getCwd(), options);
		for (const isRemote of remote ? [false, true] : [false]) pi.registerTool({
			...native,
			name: isRemote ? "remote_exec" : "bash",
			label: isRemote ? "Remote execution" : native.label,
			description: `${isRemote ? "Execute on the user's associated saved SSH node, using an independent shell with explicit absolute cwd (default: node directory). No shell state is retained between commands. Write or unknown commands require user confirmation. Requires POSIX Python 3 on the node." : native.description} Include a short description of the command's purpose in the user's language. Set background: true for long-running commands to return a task ID immediately; background completion is delivered automatically. Commands still running after 30 seconds move to the background automatically. Tasks expire after the user-configured lifetime (default two hours); timeout can only shorten it.`,
			promptGuidelines: bashPromptGuidelines(native, isRemote),
			// Inherit the native Bash loadout, including configurations that omit Bash.
			defaultActive: isRemote,
			parameters: Type.Object({ ...native.parameters.properties,
				description: Type.Optional(Type.String({ description: "Briefly describe the purpose of this command in the user's language for the chat transcript." })),
				cwd: Type.Optional(Type.String({ description: "Remote absolute working directory; defaults to the associated node directory." })), background: Type.Optional(Type.Boolean({ description: "Run in the background and return a task ID immediately. Completion is delivered automatically; do not poll." })) }),
			async execute(id, args, signal, update, ctx) {
				const nested = id.includes("/");
				const { request, current, assistant } = todoProjection(session);
				const assistantEntryId = owningAssistant(assistant, id);
				const lease = isRemote ? await acquireRemoteExecution(session) : undefined;
				if (lease && !commandPolicy(args.command).readOnly && !await ctx.ui.confirm("远程执行确认 / Confirm remote execution", args.command, { signal })) throw new Error("Remote command denied");
				lease?.assertCurrent();
				const controller = new AbortController();
				const abort = () => controller.abort();
				if (signal?.aborted) abort();
				else signal?.addEventListener("abort", abort, { once: true });
				const startedAt = Date.now();
				const deadlineAt = taskDeadline(startedAt, getDocumentSettings().backgroundMaxSeconds, args.timeout);
				const view: BackgroundCommand = { id, command: args.command.slice(0, 512), description: args.description?.trim().slice(0, 512), originatingUserEntryId: assistantEntryId ? request : undefined, engineeringTaskId: assistantEntryId ? current?.taskId : undefined, assistantEntryId, state: "foreground", startedAt, deadlineAt, output: "", cursor: 0, ...(lease ? { nodeId: lease.nodeId, cwd: args.cwd ?? lease.cwd } : {}) };
				let timedOut = false;
				let remoteResult: RemoteExecutionResult | undefined;
				const clearDeadline = enforceTaskDeadline(isRemote ? undefined : deadlineAt, () => { timedOut = true; controller.abort(); });
				let release!: () => void;
				const detached = new Promise<void>(resolve => { release = resolve; });
				const task: Task = {
					view, request, pending: false,
					detach() {
						if (view.state !== "foreground" || controller.signal.aborted) return;
						view.state = "background";
						view.detachedAt = Date.now();
						signal?.removeEventListener("abort", abort);
						task.marker = session.appendCustomEntry(recordType, { ...view });
						trace(view);
						release();
						changed();
					},
					stop() { task.pending = false; controller.abort(); },
				};
				tasks.set(id, task);
				changed();
				const timer = nested ? undefined : setTimeout(task.detach, 30_000);
				const decoder = new StringDecoder("utf8");
				const ops = createLocalBashOperations(options);
				const tool = createBashToolDefinition(ctx.cwd, { ...options, operations: {
					exec: (cmd, cwd, opts) => ops.exec(cmd, cwd, { ...opts, onData(chunk) {
						if (chunk.length) view.lastOutputAtMs = Date.now();
						const text = decoder.write(chunk);
						view.output = (view.output + text).slice(-51200);
						view.cursor += text.length;
						opts.onData(chunk);
					} }),
				} });
				const finish = (failed: boolean, error?: string) => {
					clearTimeout(timer);
					clearDeadline();
					signal?.removeEventListener("abort", abort);
					const detached = view.state === "background";
					view.endedAt = Date.now();
					view.state = remoteResult?.state ?? (timedOut ? "timed_out" : controller.signal.aborted ? "stopped" : failed ? "failed" : "done");
					if (!detached) tasks.delete(id);
					else {
						if (timedOut) view.error = "Task deadline exceeded";
						else if (error && !closed) view.error = error.slice(-1024);
						trace(view);
						const onBranch = session.getBranch().some(entry => entry.id === task.marker);
						if (onBranch) session.appendCustomEntry(recordType, { ...view });
						task.pending = onBranch && !closed && (timedOut || !controller.signal.aborted) && !task.suppressDelivery;
						if (task.pending) scheduleIdleDelivery(ctx);
					}
					if (!closed) changed();
					task.finished = undefined;
				};
				const executeLocal = () => tool.execute(id, { command: args.command, timeout: args.timeout }, controller.signal, result => {
					view.fullOutputError = result.details?.fullOutputError?.slice(0, 4096);
					view.fullOutputPath = view.fullOutputError ? undefined : result.details?.fullOutputPath;
					if (view.state === "foreground") update?.(result);
					else changed();
				}, ctx);
				const executeRemote = async () => {
					const execution = await startRemoteExecution(lease!, args.cwd ?? lease!.cwd, args.command, deadlineAt === undefined ? undefined : Math.max(0.001, (deadlineAt - Date.now()) / 1000), (output, cursor) => { view.output = output; view.cursor = cursor; view.lastOutputAtMs = Date.now(); changed(); }, controller.signal);
					remoteResult = await execution.finished;
					view.output = remoteResult.output; view.cursor = remoteResult.cursor; view.error = remoteResult.error;
					timedOut = remoteResult.state === "timed_out";
					return { content: [{ type: "text" as const, text: JSON.stringify(remoteResult) }], details: undefined, structuredContent: remoteResult.exitCode === undefined ? undefined : { exit_code: remoteResult.exitCode }, isError: remoteResult.state !== "done" };
				};
				const execution = (isRemote ? executeRemote() : executeLocal()).then(result => {
					view.exitCode = (result.structuredContent as { exit_code?: number })?.exit_code;
					view.fullOutputError = result.details?.fullOutputError?.slice(0, 4096);
					view.fullOutputPath = view.fullOutputError ? undefined : result.details?.fullOutputPath;
					finish(!!result.isError);
					return result;
				}, error => { finish(true, String(error)); throw error; });
				task.finished = execution.then(() => undefined, () => undefined);
				if (args.background && !nested) task.detach();
				return Promise.race([execution, detached.then(() => reply(taskReport(task)))]);
			},
		});
		for (const taskName of remote ? ["bash_task", "remote_task"] : ["bash_task"]) pi.registerTool({
			name: taskName, label: "Background commands", description: "Background commands report completion automatically. After a willNotify receipt, yield when independent work is exhausted. Never loop on list, read or wait for completion. Read only when intermediate output is needed; pass the previous cursor for changes. Stop only when cancellation is intended. wait waits for an existing task for up to 30 seconds and returns incremental output; prefer automatic notification and yielding.",
			parameters: Type.Object({ action: Type.Union([Type.Literal("list"), Type.Literal("read"), Type.Literal("wait"), Type.Literal("stop")]), id: Type.Optional(Type.String()), cursor: Type.Optional(Type.Integer({minimum: 0})), seconds: Type.Optional(Type.Number({ minimum: 0, maximum: 30, description: "Wait at most 30 seconds for this existing task; default 30." })) }),
			async execute(_id, args, signal) {
				if (args.action === "list") return reply([...tasks.values()].filter(({view}) => taskName !== "remote_task" || view.nodeId).map(({view}) => ({ id: view.id, state: view.state, nodeId: view.nodeId, deadlineAt: view.deadlineAt })));
				const task = tasks.get(args.id ?? "");
				if (!task || (taskName === "remote_task" && !task.view.nodeId)) throw Error("Unknown command");
				if (args.action === "stop") {
					task.stop();
					await task.finished;
				}
				if (args.action === "wait") await waitForTask(task.finished, args.seconds, signal);
				// An explicit read of the completed result already delivers it to the model.
				if (task.view.endedAt !== undefined) task.pending = false;
				return reply(taskReport(task, args.cursor));
			},
		});
	};
}
