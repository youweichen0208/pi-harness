import { createContext } from "react";
import type { BackgroundCommand, UiMessage } from "../../server/protocol.js";

interface ToolEvidence {
	background?: BackgroundCommand;
	result?: UiMessage;
	status?: { running?: boolean; isError: boolean };
	streaming: boolean;
	abandoned?: boolean;
	liveOutput?: string;
}

export const FullChatTools = createContext<boolean | undefined>(undefined);

export function chatToolState(view: ToolEvidence) {
	switch (view.background?.state) {
		case "background": return "background";
		case "foreground": return "running";
		case "done": return "success";
		case "stopped": return "cancelled";
		case "interrupted": return "interrupted";
		case "timed_out":
		case "failed": return "failed";
	}
	if (view.result) return view.result.isError ? "failed" : "success";
	if (view.status?.running) return "running";
	if (view.status) return view.status.isError ? "failed" : "finished";
	if (view.abandoned) return view.liveOutput ? "interrupted" : "skipped";
	if (view.streaming && view.liveOutput) return "running";
	return view.streaming ? "queued" : "unknown";
}

export type ChatToolState = ReturnType<typeof chatToolState>;
export function groupToolState(states: readonly ChatToolState[]): ChatToolState {
	const priority = ["failed", "interrupted", "background", "running", "cancelled", "queued", "unknown", "finished", "skipped", "success"] as const;
	return priority.find(state => states.includes(state)) ?? "unknown";
}

export const toolStateLabel = {
	background: "backgroundRunning", running: "toolActiveLabel", success: "executionCompleted",
	cancelled: "toolCancelledLabel", interrupted: "toolInterruptedLabel", failed: "toolFailedLabel",
	finished: "toolFinishedLabel", skipped: "toolSkippedLabel", queued: "toolPendingLabel", unknown: "toolUnknownLabel",
} as const;

export function showToolOutcome(state: ChatToolState) {
	return state === "failed" || state === "interrupted" || state === "cancelled" || state === "skipped" || state === "unknown";
}

export function autoOpenTool(state: ChatToolState) {
	return state === "running" || state === "background" || state === "failed" || state === "interrupted";
}
