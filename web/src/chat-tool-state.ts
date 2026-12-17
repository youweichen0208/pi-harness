import type { OmpAgent, OmpJob, UiMessage, UiToolDetails, ServerMessage } from "../../server/protocol.js";

export interface ToolView {
	result?: UiMessage;
	nestedCalls?: UiMessage["nestedCalls"];
	status?: Partial<Extract<ServerMessage, { type: "tool_status" }>> & { startReceivedAt?: number };
	jobs?: OmpJob[];
	agents?: OmpAgent[];
	streaming: boolean;
	generating?: boolean;
	retried?: boolean;
	abandoned?: boolean;
	liveOutput?: string;
	lastOutputAt?: number;
	connected?: boolean;
}

export function chatToolState(view: ToolView) {
	const { result, status, jobs = result?.jobs, streaming } = view;
	const details = result?.details as UiToolDetails | undefined;
	if (details?.skipped) return "skipped";
	if (details?.timedOut) return "failed";
	if (details?.cancelled) return "cancelled";
	const files = details?.perFileResults;
	if (files?.some(file => file.unchanged || file.isError) && files.some(file => !file.unchanged && !file.isError)) return "partial";
	if (result?.isError || details?.isError || files?.some(item => item.isError)) return "failed";
	if (details?.unchanged || files?.some(file => file.unchanged)) return "unchanged";
	if (jobs?.some(job => job.type === "bash_task" && job.outputUrl && job.status === "running")) return "background";
	if (jobs?.some(job => job.status === "running")) return streaming ? "background" : "interrupted";
	if (jobs?.some(job => job.status === "failed" || job.exitCode)) return "failed";
	if (jobs?.some(job => job.status === "cancelled")) return "cancelled";
	if (jobs?.some(job => job.status === "interrupted")) return "interrupted";
	const exitCode = details?.exitCode ?? status?.exitCode;
	if (result) return exitCode ? "failed" : "success";
	if (view.abandoned) return view.liveOutput || status?.running ? "interrupted" : "skipped";
	if (status?.running) return streaming ? "running" : "interrupted";
	if (status) return status.isError || exitCode ? "failed" : streaming ? "finished" : "unknown";
	if (view.liveOutput) return streaming ? "running" : "interrupted";
	if (view.generating && streaming) return "generating";
	return streaming ? "queued" : "unknown";
}

export type ChatToolState = ReturnType<typeof chatToolState>;

export const toolStateLabel = {
	background: "backgroundRunning", running: "toolActiveLabel", success: "executionCompleted",
	cancelled: "toolCancelledLabel", interrupted: "toolInterruptedLabel", failed: "toolFailedLabel",
	finished: "toolFinishedLabel", skipped: "toolSkippedLabel", queued: "toolPendingLabel", unknown: "toolUnknownLabel",
	generating: "toolGenerating", partial: "toolPartialLabel", unchanged: "toolUnchangedLabel",
} as const;

export function activeTool(state: ChatToolState) {
	return state === "running" || state === "background" || state === "queued" || state === "generating" || state === "finished";
}

export function showToolOutcome(state: ChatToolState) {
	return state === "partial" || state === "unchanged" || state === "failed" || state === "interrupted" || state === "cancelled" || state === "skipped" || state === "unknown";
}
