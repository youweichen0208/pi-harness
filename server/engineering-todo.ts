import { createHash, randomUUID } from "node:crypto";
import { type ExtensionFactory, type SessionEntry, type SessionManager } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import type { EngineeringTodo } from "./protocol.js";
import { effectiveUserText } from "./consumed-request.js";
import { LOOP_GUARD_SKIPPED_TOOLS, toolLoopGuardEnabled } from "./tool-loop-guard.js";

const recordType = "pi-harness:engineering-todo";
const hintType = "pi-harness:engineering-todo-context";

interface TodoRecord {
	request: string;
	callId: string;
	argumentsHash: string;
	bind?: string;
	version?: EngineeringTodo;
}

function project(branch: SessionEntry[]) {
	const lists = new Map<string, EngineeringTodo>();
	const bindings = new Map<string, string>();
	const receipts = new Map<string, TodoRecord>();
	const deliveries = new Map<string, string>();
	const edits = new Map(branch.flatMap(e => e.type === "context_edit" ? [[e.targetId, e.replacement] as const] : []));
	let request: string | undefined;
	let assistant: Extract<SessionEntry, { type: "message" }> | undefined;
	let recent: string | undefined;
	let foreignDelivery = false;
	for (const entry of branch) {
		if (entry.type === "message" && entry.message.role === "user") {
			if (effectiveUserText(entry, edits) === undefined) continue;
			request = entry.id;
			assistant = undefined;
			deliveries.clear();
			foreignDelivery = false;
		} else if (entry.type === "message" && entry.message.role === "assistant" && edits.get(entry.id) !== null) {
			assistant = entry;
		} else if (entry.type === "custom_message" && entry.customType === "background-results") {
			const details = entry.details as { todoCommands?: { id: string; requestId?: string; taskId?: string }[] } | undefined;
			const bound = request ? bindings.get(request) : undefined;
			foreignDelivery = !details?.todoCommands?.length || details.todoCommands.some(command => command.requestId !== request || command.taskId !== bound);
			for (const command of details?.todoCommands ?? []) {
				if (command.taskId) deliveries.set(command.id, command.taskId);
				else deliveries.delete(command.id);
			}
		} else if (entry.type === "custom" && entry.customType === "pi-harness:handoff-todo") {
			const imported = entry.data as { list: EngineeringTodo };
			lists.set(imported.list.taskId, imported.list);
			recent = imported.list.taskId;
		} else if (entry.type === "custom" && entry.customType === recordType) {
			const record = entry.data as TodoRecord | undefined;
			if (!record?.request || !record.callId) continue;
			if (record.version) lists.set(record.version.taskId, record.version);
			if (record.bind) { bindings.set(record.request, record.bind); recent = record.bind; }
			receipts.set(record.request + "\0" + record.callId, record);
		}
	}
	const currentId = request && bindings.get(request);
	return { lists, receipts, deliveries, foreignDelivery, request, assistant, current: (currentId && lists.get(currentId)) || null, resumable: recent ? lists.get(recent) : undefined };
}

const cache = new WeakMap<SessionManager, { leaf?: SessionEntry; projection: ReturnType<typeof project> }>();
export function todoProjection(manager: SessionManager) {
	const id = manager.getLeafId();
	const leaf = id ? manager.getEntry(id) : undefined;
	const cached = cache.get(manager);
	if (cached && cached.leaf === leaf) return cached.projection;
	const projection = project(manager.getBranch());
	cache.set(manager, { leaf, projection });
	return projection;
}

export function owningAssistant(entry: ReturnType<typeof project>["assistant"], callId: string) {
	if (entry?.message.role === "assistant" && entry.message.content.some(b =>
		b.type === "toolCall" && (b.id === callId || callId.startsWith(b.id + "/")))) return entry.id;
}

const title = Type.String({ minLength: 1, maxLength: 512 });
const parameters = Type.Object({
	action: Type.Union([Type.Literal("create"), Type.Literal("get"), Type.Literal("resume"), Type.Literal("append"), Type.Literal("update")]),
	taskId: Type.Optional(Type.String()),
	revision: Type.Optional(Type.Integer({ minimum: 1 })),
	items: Type.Optional(Type.Array(title, { minItems: 1, maxItems: 100 })),
	itemId: Type.Optional(Type.String()),
	title: Type.Optional(title),
	status: Type.Optional(Type.Union([Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("completed"), Type.Literal("cancelled")])),
	evidence: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
	commandId: Type.Optional(Type.String({ description: "Delivered background command ID for an update to its original list." })),
}, { additionalProperties: false });

type TodoArgs = Static<typeof parameters>;

function newItems(titles: string[] | undefined): EngineeringTodo["items"] {
	if (!titles?.length || titles.some(title => !title.trim())) throw Error("Provide nonempty item titles");
	return titles.map(title => ({ id: randomUUID(), title: title.trim(), status: "pending" }));
}

function changeItem(list: EngineeringTodo, args: TodoArgs): EngineeringTodo {
	const index = list.items.findIndex(item => item.id === args.itemId);
	const title = args.title?.trim();
	const evidence = args.evidence?.trim();
	if (index < 0 || !(title || args.status || evidence)) throw Error("Provide an existing itemId and a change");
	const item = list.items[index];
	if (item.status === "completed" && (args.status === "pending" || args.status === "in_progress") && !evidence) {
		throw Error("Reopening completed work requires a reason in evidence");
	}
	const items = [...list.items];
	items[index] = { ...item, ...(title && { title }), ...(evidence && { evidence }), ...(args.status && { status: args.status }) };
	return { ...list, revision: list.revision + 1, items };
}

export function engineeringTodoExtension(manager: SessionManager, changed: () => void): ExtensionFactory {
	return pi => {
		pi.on("context", (event) => {
			const { current, resumable, foreignDelivery } = todoProjection(manager);
			const list = current || resumable;
			const messages = event.messages.filter(m => !(m.role === "custom" && m.customType === hintType));
			const lastUser = messages.findLastIndex(m => m.role === "user");
			const content: string[] = [];
			// Recover list identity at request entry or after compaction, away from tool turns.
			if (list && (lastUser === messages.length - 1 || !messages.slice(lastUser + 1).some(m => m.role === "assistant"))) {
				content.push((current ? "Current engineering Todo" : "No current Todo. Prior list available for explicit resumption") +
					` (${list.taskId}, revision ${list.revision}; ${list.items.filter(item => item.status === "completed").length}/${list.items.length} completed).`);
			}
			if (foreignDelivery) content.push("The background result belongs to an earlier request. Verify its output and use its commandId and original taskId for any Todo update.");
			// The entry hint never repeats during tool turns, so a long run can finish with a
			// list that never moved and never showed which item is in flight. Count the tool
			// turns since the model last touched the bound list and remind at most every third
			// one, while items remain open. Text-only turns and finished lists are never nagged.
			if (current) {
				let silent = 0;
				for (let i = messages.length - 1; i > lastUser; i--) {
					const message = messages[i];
					if (message.role !== "assistant") continue;
					let calls = 0;
					let touched = false;
					for (const block of message.content) {
						if (block.type !== "toolCall") continue;
						calls++;
						if (block.name === "engineering_todo") touched = true;
					}
					if (!calls) continue;
					if (touched) break;
					silent++;
				}
				const open = current.items.filter(item => item.status === "pending" || item.status === "in_progress").length;
				if (open && silent >= 3 && silent % 3 === 0) {
					content.push(`Engineering Todo ${current.taskId} is still at revision ${current.revision} with ${open} unfinished item(s). Keep it current with update at that revision: mark the item you are working on in_progress and the verified ones completed.`);
				}
			}
			// Inspect the current turn only. Tool results may legitimately change between calls.
			// The tool-loop guard hints in the tool result for every other tool; this nudge stays
			// for the tools that guard skips, so one pattern never produces two hints.
			const signatures: string[] = [];
			let repeatedTool = "";
			for (let i = messages.length - 1; i > lastUser && signatures.length < 3; i--) {
				const message = messages[i];
				if (message.role === "toolResult") continue;
				if (message.role !== "assistant") break;
				for (const block of [...message.content].reverse()) {
					if (block.type === "toolCall") {
						signatures.push(JSON.stringify([block.name, block.arguments]));
						repeatedTool = block.name;
					}
					if (signatures.length === 3) break;
				}
			}
			if (signatures.length === 3 && signatures.every(value => value === signatures[0]) && (!toolLoopGuardEnabled() || LOOP_GUARD_SKIPPED_TOOLS.has(repeatedTool))) {
				content.push("Three consecutive identical tool calls. Use the available results to advance the work, change the approach, or yield for a pending notification.");
			}
			if (content.length) return { messages: [...messages, { role: "custom", customType: hintType, content: content.join(" "), display: false, timestamp: 0 }] };
		});
		pi.registerTool({
			name: "engineering_todo", label: "Engineering Todo",
			description: "Manage user-acceptable deliverables on this branch. For plan-only requests, create pending future implementation outcomes and leave them pending when delivering the plan. create(items) binds a new list. get(taskId optional) reads the current or resumable list. resume(taskId,revision) binds an existing list. append(taskId,revision,items) and update(taskId,revision,itemId,title/status/evidence) change content only. Verify completion; give evidence when reopening. For a late background result use its commandId and original taskId.",
			parameters,
			async execute(callId, args, signal) {
				const { request, assistant, lists, current, resumable, receipts, deliveries, foreignDelivery } = todoProjection(manager);
				const reply = (value: unknown, isError = false) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {}, isError });
				const list = args.taskId ? lists.get(args.taskId) : current || resumable;
				if (args.action === "get") return reply(list ?? null);
				if (!request || !owningAssistant(assistant, callId) || signal?.aborted) throw Error("No active tool call for this branch request");
				const previous = receipts.get(request + "\0" + callId);
				const argumentsHash = createHash("sha256").update(JSON.stringify(args, Object.keys(args).sort())).digest("hex");
				if (previous) {
					if (previous.argumentsHash !== argumentsHash) throw Error("Tool call ID was already used with different arguments");
					return reply(previous.version ?? lists.get(previous.bind!));
				}
				const record: TodoRecord = { request, callId, argumentsHash };
				const binding = args.action === "create" || args.action === "resume";
				const delivered = args.taskId && args.commandId && deliveries.get(args.commandId) === args.taskId;
				if (foreignDelivery && (binding || !delivered)) {
					throw Error("Late result is not bound to this operation. Supply its commandId and original taskId for a content update.");
				}
				if (args.action === "create") {
					record.bind = randomUUID();
					record.version = { taskId: record.bind, revision: 1, items: newItems(args.items) };
				} else {
					if (!args.taskId || !list) throw Error("Unknown taskId on this branch");
					if (!binding && current?.taskId !== args.taskId && !delivered) throw Error("Task is not bound to this request or its delivered command");
					if (args.commandId && !delivered) throw Error("Command belongs to a different task");
					if (args.revision !== list.revision) return reply({ error: "Revision conflict", current: list }, true);
					if (args.action === "resume") record.bind = list.taskId;
					if (args.action === "update") record.version = changeItem(list, args);
					if (args.action === "append") record.version = { ...list, revision: list.revision + 1, items: [...list.items, ...newItems(args.items)] };
				}
				manager.appendCustomEntry(recordType, record);
				changed();
				return reply(record.version ?? list);
			},
		});
	};
}
