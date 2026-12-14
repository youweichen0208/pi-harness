import type { ServerMessage, UiMessage, UiState } from "../../server/protocol.js";

export interface LiveToolOutput {
	toolName: string;
	/** Browser receipt time; cleared on reconnect. Never inferred from rendered text. */
	lastOutputAt?: number;
	text: string;
}

type OutputUpdate = Pick<Extract<ServerMessage, { type: "tool_delta" }>, "delta" | "replace">;

const MAX_LIVE_OUTPUT = 200_000;

export function mergeLiveToolOutput(previous: string, update: OutputUpdate): string {
	const text = update.replace ? update.delta : previous + update.delta;
	return text.length > MAX_LIVE_OUTPUT
		? `…[前 ${text.length - MAX_LIVE_OUTPUT} 字符已省略]…\n${text.slice(-MAX_LIVE_OUTPUT)}`
		: text;
}

const MAX_LIVE_LINE = 300;

/** Last non-empty line of (partial) tool output — the running command's progress ticker. */
export function latestOutputLine(text: string): string {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i].trim();
		if (line) return line.length > MAX_LIVE_LINE ? `…${line.slice(-MAX_LIVE_LINE)}` : line;
	}
	return "";
}

/** Unknown receipt times stay unknown across reloads and reconnects. */
export function outputSilenceSeconds(lastOutputAt: number | undefined, now: number): number | undefined {
	if (lastOutputAt === undefined) return undefined;
	const seconds = Math.max(0, Math.floor((now - lastOutputAt) / 1000));
	return seconds >= 30 ? seconds : undefined;
}

export function observeToolOutput(previous: LiveToolOutput | undefined, update: OutputUpdate & { toolName: string; receivedAt?: number }): LiveToolOutput {
	const text = mergeLiveToolOutput(previous?.text ?? "", update);
	const newOutput = update.delta.length > 0 && (!update.replace || text !== previous?.text);
	return {
		toolName: update.toolName,
		text,
		lastOutputAt: newOutput ? update.receivedAt : previous?.lastOutputAt,
	};
}

export function forgetOutputTimes(outputs: Map<string, LiveToolOutput>): Map<string, LiveToolOutput> {
	return new Map([...outputs].map(([id, output]) => [id, { ...output, lastOutputAt: undefined }]));
}

/** Live lifecycle evidence can arrive before its authoritative toolResult. */
export type ToolStatus = Omit<Extract<ServerMessage, { type: "tool_status" }>, "type"> & {
	startReceivedAt?: number;
};

type ToolSnapshot = Pick<UiState, "conversationId" | "sessionId" | "messages" | "streamingMessage" | "activeTools" | "isStreaming">;

interface Activity {
	state: ToolSnapshot | null;
	liveOutputs: Map<string, LiveToolOutput>;
	toolStatuses: Map<string, ToolStatus>;
}

/** A result closes the preceding declaration only. A later assistant
 * message can start a new batch with exactly the same provider IDs. */
function turnCalls(state: ToolSnapshot, start: number) {
	const calls = new Map<string, { occurrence: number; name: string; source: string }>();
	const landed = new Set<string>();
	function collect(message: UiMessage) {
		if (message.role === "toolResult" && message.toolCallId) {
			const call = calls.get(message.toolCallId);
			if (!call || !message.toolName || call.name === message.toolName) landed.add(message.toolCallId);
		}
		if (message.role === "bashExecution") landed.add(`bash-${message.id}`);
		if (message.role === "assistant") for (const block of message.content) {
			if (block.type !== "toolCall" || typeof block.id !== "string" || typeof block.name !== "string") continue;
			const occurrence = (calls.get(block.id)?.occurrence ?? 0) + 1;
			calls.set(block.id, { occurrence, name: block.name, source: message.id });
			landed.delete(block.id);
		}
	}
	for (let i = start + 1; i < state.messages.length; i++) collect(state.messages[i]);
	if (state.streamingMessage) collect(state.streamingMessage);
	return { calls, landed };
}

/** ID-only events have no meaning outside their native session, user turn
 * and invocation. Reconnects can also supply in-flight tools in a snapshot. */
export function currentToolActivity(previous: Activity, state: ToolSnapshot) {
	const before = previous.state;
	const start = state.messages.findLastIndex(m => m.role === "user");
	const prevStart = before?.messages.findLastIndex(m => m.role === "user") ?? -1;
	const sameTurn = before && before.conversationId === state.conversationId && before.sessionId === state.sessionId &&
		before.messages[prevStart]?.id === state.messages[start]?.id;
	const live = sameTurn ? previous.liveOutputs : new Map<string, LiveToolOutput>();
	const statuses = sameTurn ? previous.toolStatuses : new Map<string, ToolStatus>();
	if (!live.size && !statuses.size && !state.activeTools?.length) return { liveOutputs: live, toolStatuses: statuses };
	const { calls, landed } = turnCalls(state, start);
	const prior = sameTurn && (live.size || statuses.size) ? turnCalls(before, prevStart).calls : undefined;
	function replaced(id: string) {
		const old = prior?.get(id);
		if (!old) return false;
		const next = calls.get(id);
		return !next || old.occurrence !== next.occurrence || old.name !== next.name ||
			(old.source !== next.source && old.source !== before?.streamingMessage?.id);
	}
	const kept = new Map([...statuses].filter(([id, status]) => {
		if (status.conversationId && status.conversationId !== state.conversationId || replaced(id)) return false;
		if (status.parentToolCallId && (landed.has(status.parentToolCallId) || replaced(status.parentToolCallId))) return false;
		if (status.durationMs !== undefined) return calls.has(id) || !!status.parentToolCallId && state.isStreaming && calls.has(status.parentToolCallId);
		return state.isStreaming && !landed.has(id) && (!status.running || !state.activeTools || state.activeTools.some(tool => tool.toolCallId === id));
	}));
	if (state.isStreaming) for (const tool of state.activeTools ?? []) {
		if (!kept.has(tool.toolCallId) && !landed.has(tool.toolCallId)) kept.set(tool.toolCallId, {
			...tool, startReceivedAt: tool.startedAt, conversationId: state.conversationId, running: true, isError: false,
		});
	}
	const remaining = live.size ? new Map([...live].filter(([id]) => !landed.has(id) && !replaced(id))) : live;
	return {
		liveOutputs: remaining.size === live.size ? live : remaining,
		toolStatuses: kept.size === statuses.size && [...kept].every(([id, value]) => statuses.get(id) === value) ? statuses : kept,
	};
}
