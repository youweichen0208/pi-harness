import type { UiMessage } from "../../server/protocol.js";
import { chatToolState } from "./chat-tool-state.js";

type ToolView = Parameters<typeof chatToolState>[0] & { status?: { durationMs?: number; startReceivedAt?: number } };

export function emptyToolResult(result?: UiMessage) {
	if (!result || result.isError) return false;
	if (result.content.some(part => part.type !== "text" || part.truncated)) return false;
	const text = result.content.map(part => part.type === "text" ? part.text : "").join("").trim();
	if (result.toolOutputUrl) return result.toolName === "tool_search" && text === "No matching tools found.";
	return !text || /^(?:No matching tools found|No matches found|No files found matching pattern)\.?$/i.test(text);
}

export function traceDuration(view: ToolView) {
	if (view.background?.endedAt !== undefined) return Math.max(0, view.background.endedAt - view.background.startedAt);
	return view.result?.durationMs ?? view.status?.durationMs;
}

export const SLOW_TRACE_MS = 30_000;

export function durationText(ms: number) {
	return ms < 1000 ? `${Math.round(ms)}ms` : `${Number((ms / 1000).toFixed(1))}s`;
}

export function summarizeTrace(views: ToolView[]) {
	const durations = views.map(traceDuration);
	const starts = views.flatMap(view => {
		const state = chatToolState(view);
		if (state !== "running" && state !== "background") return [];
		const start = view.background?.startedAt ?? view.status?.startReceivedAt;
		return start === undefined ? [] : [start];
	});
	return {
		count: views.length,
		...(starts.length ? { activeSince: Math.min(...starts) } : {}),
		failed: views.filter(view => ["failed", "interrupted"].includes(chatToolState(view))).length,
		empty: views.filter(view => emptyToolResult(view.result)).length,
		durationMs: durations.every(ms => ms !== undefined) ? durations.reduce<number>((sum, ms) => sum + (ms ?? 0), 0) : undefined,
	};
}

/** Calls whose individual cards can share a disclosure without losing a specialized group. */
export function cardStage(name: string, skill?: unknown) {
	if (skill) return "traceSkill";
	if (["find", "grep", "tool_search"].includes(name)) return "traceSearchStage";
	if (["bash", "bash_task", "read", "edit", "write", "engineering_todo", "codemode", "embedded_browser", "acp_delegate"].includes(name)) return undefined;
	return "traceOther";
}
