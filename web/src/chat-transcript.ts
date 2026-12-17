import { activityHistory } from "./activity-history.js";
import { hasAssistantText, hasThought, isEmptyReply } from "./assistant-content.js";
import type { OmpAgent, OmpJob, OmpTodo, UiContentBlock, UiMessage, UiThinkingBlock, UiToolCallBlock } from "../../server/protocol.js";
import { matchToolResults, toolKey, type ToolMatch } from "./tool-results.js";
import { retriedEditIds } from "./edit-write-presentation.js";
import { hasFileOutcome } from "./task-outputs.js";
import { chatToolState, showToolOutcome, type ToolView } from "./chat-tool-state.js";

export const KNOWLEDGE_TOOLS = new Set(["knowledge_sources", "source_list", "source_search", "source_read", "knowledge_investigate", "knowledge_write", "source_report"]);

export interface Action {
	key: string;
	/** Manual disclosure follows a call across live and saved message IDs. */
	disclosureId?: string;
	/** The message and block stay stable when OMP repairs a provisional call ID. */
	disclosureSlot?: string;
	/** One-based position among calls sharing a provider ID in this turn. */
	occurrence?: number;
	source: UiMessage;
	index: number;
	block: UiThinkingBlock | UiToolCallBlock;
	result?: UiMessage;
	jobs?: OmpJob[];
	retried?: boolean;
	live?: boolean;
}
export interface Work {
	kind: "work";
	key: string;
	owner: string;
	/** React position following a separating block. The first call can change
	 * as an earlier assistant message arrives with a full snapshot. */
	slot: string;
	actions: Action[];
	failedTool?: string;
}
export type TranscriptPart = Work | { kind: "body"; block: UiContentBlock; index: number };

interface Turn {
	user?: UiMessage;
	lastWork?: string;
	lastReply?: UiMessage;
	todos?: OmpTodo[];
}
interface Transcript {
	/** Every native block belongs to exactly one visible row. */
	parts: Map<string, TranscriptPart[]>;
	/** Fully absorbed assistant messages, including leading-only tool calls. */
	owners: Map<string, string>;
	/** A mixed message can donate a leading action without donating its prose. */
	toolOwners: Map<string, string>;
	callOccurrences: Map<string, number>;
	turns: Map<string, Turn>;
	results: Map<string, ToolMatch>;
	retried: Set<string>;
	jobs: Map<string, OmpJob[]>;
	agentOwners: Map<string, string>;
	current: Turn;
	tail?: Work;
	anchor?: string;
}

export function interrupted(message: UiMessage) {
	return !!message.errorMessage || ["aborted", "error", "length"].includes(message.stopReason ?? "");
}

function boundary(action: Action) {
	const block = action.block;
	if (block.type !== "toolCall") return;
	// Keep questions, independent agents/jobs and failures visible even when
	// a subsequent operation succeeds.
	if (["ask", "question", "ask_user", "task", "acp_delegate"].includes(block.name) || action.jobs?.length) return "isolate";
	if (!action.result) return;
	const state = chatToolState({ result: action.result, streaming: false });
	if (state === "failed") return "failure";
	if (showToolOutcome(state)) return "isolate";
}

function knowledge(action: Action) {
	return action.block.type === "toolCall" && KNOWLEDGE_TOOLS.has(action.block.name);
}

function append(state: Transcript, message: UiMessage, live = false) {
	if (message.role === "user") {
		state.current = { user: message };
		state.callOccurrences.clear();
	}
	state.turns.set(message.id, state.current);
	if (message.todos) state.current.todos = message.todos;
	if (message.role === "toolResult") return;
	if (message.role !== "assistant") { state.tail = undefined; state.anchor = message.id; return; }

	const stopped = interrupted(message);
	const previousModel = state.tail?.actions.at(-1)?.source.model;
	if (stopped || message.siblings || message.label || previousModel && message.model && previousModel !== message.model) {
		state.tail = undefined;
		state.anchor = message.id;
	}
	const parts: TranscriptPart[] = [];
	let donor: string | undefined;
	for (const [index, block] of message.content.entries()) {
		if (block.type === "text" && !block.truncated && !hasAssistantText(block.text)) continue;
		if (block.type !== "thinking" && block.type !== "toolCall") {
			state.tail = undefined;
			state.anchor = message.id + ":" + index;
			parts.push({ kind: "body", block, index });
			continue;
		}
		const item = block as Action["block"];
		if (item.type === "thinking" && !live && !hasThought(item)) continue;
		// Siblings may temporarily share a provider ID. Only the paired
		// declaration can claim the native result and its search target.
		const callKey = item.type === "toolCall" && item.id ? toolKey(message.id, item.id) : undefined;
		const match = callKey ? state.results.get(callKey) : undefined;
		const ownsCall = callKey && !state.toolOwners.has(callKey) && (!match || match.call === item);
		const key = ownsCall ? callKey : (item.type === "thinking" ? "thought:" : "call:") + message.id + ":" + index;
		const result = ownsCall ? match?.result : undefined;
		const action: Action = {
			key, source: message, index, block: item, result, live,
			retried: state.retried.has(key),
			jobs: result && state.jobs.get(result.id),
		};
		if (item.type === "toolCall") {
			// Results and search use the saved source. ID-only live events
			// belong to the last declaration, including during a stream.
			action.occurrence = (state.callOccurrences.get(item.id) ?? 0) + 1;
			state.callOccurrences.set(item.id, action.occurrence);
			// Keep both identities scoped. A different call occupying the same
			// position in a new message must not inherit the old choice.
			if (state.current.user && item.id) action.disclosureId = JSON.stringify([state.current.user.id, item.name, item.id, action.occurrence]);
			action.disclosureSlot = JSON.stringify([state.current.user?.id, message.id, index, item.name]);
		}
		const separate = boundary(action);
		// Keep a retry series visible as one failed group. OMP sometimes
		// interleaves goal status reads and thoughts with completion retries.
		const failedTool = separate === "failure" && item.type === "toolCall" ? item.name : undefined;
		const previousFailure = state.tail?.failedTool;
		const retry = previousFailure && (failedTool === previousFailure ||
			!separate && previousFailure === "goal" && (item.type === "thinking" || item.name === "goal"));
		if (!state.tail || !retry && (separate || previousFailure) || knowledge(state.tail.actions[0]) !== knowledge(action)) {
			const slot = state.anchor ? "work-after:" + state.anchor : "work-start:" + action.key;
			state.tail = { kind: "work", key: action.key, slot, owner: message.id, actions: [], failedTool };
			parts.push(state.tail);
		}
		const work = state.tail;
		work.actions.push(action);
		state.anchor = action.disclosureSlot ?? action.key;
		state.current.lastWork = work.key;
		if (item.type === "toolCall") state.toolOwners.set(key, work.owner);
		if (work.owner !== message.id) donor = work.owner;
		// A native proposal belongs to preparation. Approval can resume OMP
		// without another user message, including in a fresh execution context.
		if (separate === "isolate" || item.type === "toolCall" && item.name === "propose") state.tail = undefined;
	}
	if (stopped) state.tail = undefined;
	if (!parts.length && donor) state.owners.set(message.id, donor);
	if (parts.length || donor || !isEmptyReply(message)) state.current.lastReply = message;
	state.parts.set(message.id, parts);
}

export function buildTranscript(messages: readonly UiMessage[], barriers = new Set<number>(), roster?: readonly OmpAgent[], jobs?: readonly OmpJob[]): Transcript {
	const results = matchToolResults(messages);
	const { byResult, agentOwners } = activityHistory(messages, true, roster, jobs);
	const state: Transcript = {
		parts: new Map(), owners: new Map(), toolOwners: new Map(), turns: new Map(), callOccurrences: new Map(),
		results, retried: retriedEditIds(results), jobs: byResult, agentOwners, current: {},
	};
	for (const [index, message] of messages.entries()) {
		if (barriers.has(index)) { state.tail = undefined; state.anchor = undefined; }
		append(state, message);
		if (message.archived && !messages[index + 1]?.archived) state.tail = undefined;
	}
	return state;
}

/** Append only to a copy of the final open group. Do not transform or clone
 * earlier content (including large tool output) on each text delta. */
export function streamTranscript(history: Transcript, message?: UiMessage | null): Transcript {
	if (!message || history.parts.has(message.id)) return history;
	const next: Transcript = {
		...history, current: { ...history.current }, parts: new Map(history.parts), owners: new Map(history.owners),
		toolOwners: new Map(history.toolOwners), turns: new Map(history.turns),
		callOccurrences: message.content.some(block => block.type === "toolCall") || message.role === "user"
			? new Map(history.callOccurrences) : history.callOccurrences,
	};
	const last = history.tail;
	if (last) {
		const tail = { ...last, actions: last.actions.slice() };
		next.tail = tail;
		next.parts.set(last.owner, history.parts.get(last.owner)!.map(part => part === last ? tail : part));
	}
	append(next, message, true);
	return next;
}

export function actionInterval(action: Action, status?: ToolView["status"]) {
	const { source, result, block } = action;
	if (block.type === "thinking") {
		// A completion timestamp covers a whole model message. It cannot
		// locate a thought between two paragraphs.
		if (source.content.some(b => b.type !== "thinking" && b.type !== "toolCall")) return;
		const end = source.completedAt;
		const start = source.timestamp;
		if (start !== undefined && end !== undefined && end >= start) return { start, end };
		return;
	}
	// OMP creates a toolResult at completion (including out-of-order
	// completion in a parallel batch). Its timestamp alone gives no start.
	const end = status?.completedAt ?? result?.completedAt ?? result?.timestamp;
	if (end === undefined) return;
	const duration = result?.durationMs ?? status?.durationMs;
	const start = status?.startedAt ?? (duration !== undefined ? end - duration : undefined);
	if (start !== undefined && start >= 0 && end >= start) return { start, end };
}

export function latestCall(action: Action, occurrences?: ReadonlyMap<string, number>) {
	return action.block.type === "toolCall" && (!occurrences || action.occurrence === occurrences.get(action.block.id));
}

export function workDuration(actions: readonly Action[], statuses?: ReadonlyMap<string, ToolView["status"]>, occurrences?: ReadonlyMap<string, number>) {
	let start = Infinity, end = -Infinity;
	for (const action of actions) {
		const status = action.block.type === "toolCall" && latestCall(action, occurrences) ? statuses?.get(action.block.id) : undefined;
		const span = actionInterval(action, status);
		if (!span) return;
		start = Math.min(start, span.start);
		end = Math.max(end, span.end);
	}
	return end > start ? end - start : undefined;
}

export function actionSummary(actions: readonly Action[]) {
	const labels = new Set<string>();
	for (const { block, result } of actions) {
		if (block.type === "thinking") continue;
		const name = block.name;
		if (hasFileOutcome(block, result)) labels.add("edited files");
		else if (!result) labels.add("tool calls");
		else if (block.skill) labels.add("used skills");
		else if (["read", "grep", "ast_grep", "find", "glob", "ls"].includes(name)) labels.add("explored files");
		else if (["bash", "bash_task", "python", "eval", "remote_command", "remote_exec"].includes(name)) labels.add("ran commands");
		else if (name === "todo" || name === "todo_write") labels.add("updated tasks");
		else if (name === "goal") labels.add("updated goal");
		else if (name === "task") labels.add("delegated tasks");
		else if (name === "propose") labels.add("proposed plan");
		else if (name === "lsp" || name === "diagnostics") labels.add("inspected code");
		else if (name === "embedded_browser") labels.add("used browser");
		else if (name === "desktop_window") labels.add("used desktop");
		else if (KNOWLEDGE_TOOLS.has(name)) labels.add("explored sources");
		else labels.add("used tools");
	}
	const text = [...labels].join(", ") || "thinking";
	return text[0].toUpperCase() + text.slice(1);
}
