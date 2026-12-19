import type { ImageContent } from "@earendil-works/pi-ai";
import type { CacheWarmingMode, SlashCommandInfo, ServerMessage, UiMessage, UiState } from "../protocol.js";
import type { EntryType, HostRequest } from "./identity.js";
import type { FileFingerprint } from "./session-file.js";

export interface Selection { provider: string; modelId: string; thinkingLevel?: string }
export interface WorkerBoot {
	assistant?: import("./assistant.js").AssistantBoot;
	hostTools?: import("./host-tools.js").HostTool[];
	id: string;
	runtimeId: string;
	entry: EntryType;
	cwd: string;
	dataDir: string;
	agentDir: string;
	dir: string;
	file?: string;
	expected?: FileFingerprint;
	model?: Selection;
}
export interface WorkerState extends Pick<UiState, "plan" | "isStreaming" | "stats" | "model" | "thinkingLevel" | "availableThinkingLevels" |
	"runSettings" | "tools" | "queue" | "activeTools" | "streamingMessage"> {
	tasks: ReturnType<import("./extensions/tasks.js").Tasks["view"]>;
	children: ReturnType<import("./extensions/subagents.js").Subagents["view"]>;
	sessionId: string;
	file: string;
	stamp?: FileFingerprint;
	idle: boolean;
	conflict: boolean;
	bashRunning: boolean;
	isRetrying: boolean;
	isCompacting: boolean;
	commands?: SlashCommandInfo[];
	messages?: UiMessage[];
	name?: string;
}
export type WorkerAction =
	| { kind: "start"; boot: WorkerBoot }
	| { kind: "state" | "refresh" | "prepareTui" | "systemPrompt" | "cycleModel" | "cycleThinking" | "close" | "abort" | "clearQueue" | "reload" | "checkFile" }
	| { kind: "prompt"; text: string; images?: ImageContent[]; mode?: "steer" | "followUp" }
	| { kind: "todos"; phases: unknown }
	| { kind: "job_cancel"; id: string }
	| { kind: "remote_tool"; active: boolean }
	| { kind: "child"; action: "steer" | "cancel"; id?: string; text?: string }
	| { kind: "bash"; command: string; excludeFromContext: boolean }
	| { kind: "plan"; generation: string; action: import("../protocol.js").PiInteraction | { kind: "bump"; reviewId: string; revision: number }; key?: string; nextRuntimeId?: string }
	| { kind: "name"; name: string }
	| { kind: "model"; model: Selection }
	| { kind: "thinking"; level: string }
	| { kind: "settings"; autoRetry?: boolean; autoCompaction?: boolean; cacheWarming?: CacheWarmingMode;
		steeringMode?: "all" | "one-at-a-time"; followUpMode?: "all" | "one-at-a-time" }
	| { kind: "compact"; instructions?: string }
	| { kind: "navigate"; target: string; summarize?: boolean; instructions?: string }
	| { kind: "label"; target: string; label?: string }
	| { kind: "fork"; target?: string; position?: "at" | "before"; id: string }
	| { kind: "export"; format: "html" | "jsonl"; outputPath: string }
	| { kind: "dialog"; id: string; response?: unknown }
	| { kind: "request_payload"; localSeq: number }
	| { kind: "monitor_config"; capturePayloadPreview: boolean };
export interface ReloadResult {
	resources: { extensions: string[]; skills: string[]; prompts: string[] };
	errors: { path: string; message: string }[];
	warnings?: { path: string; message: string }[];
}

export type PiEvent =
	| { type: "ui"; frame: import("./extension-ui.js").UiFrame }
	| { type: "agent_settled" }
	| { type: "auto_retry_start"; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
	| { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
	| { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" }
	| { type: "compaction_end"; reason: "manual" | "threshold" | "overflow"; aborted: boolean; willRetry: boolean; errorMessage?: string }
	| { type: "summarization_retry_scheduled"; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
	| { type: "summarization_retry_attempt_start"; source: "branchSummary" | "compaction"; reason?: "manual" | "threshold" | "overflow" }
	| { type: "summarization_retry_finished" }
	| { type: "state"; state: WorkerState }
	| { type: "delta"; messageId: string; delta: { type: string; contentIndex: number; delta: string } }
	| { type: "error"; message: string }
	| { type: "notice"; level?: "info" | "warning" | "error"; message: string }
	| { type: "external_change"; busy: boolean }
	| Extract<ServerMessage, { type: "tool_status" }>
	| { type: "tool_delta"; toolCallId: string; toolName: string; delta: string; replace: boolean }
	| { type: "request_telemetry"; record: import("./request-collector.js").TelemetryDraft };
export type Reply =
	| { ok: true; result?: unknown }
	| { ok: false; error: string };

export type ToChild = { type: "action"; id: number; action: WorkerAction } | ({ type: "reply"; id: number } & Reply);
export type ToHost = HostRequest | { type: "event"; event: PiEvent } | { type: "crash"; message: string } | ({ type: "result"; id: number } & Reply);

export function describeError(error: unknown) {
	return (error instanceof Error ? error.message : String(error)).slice(0, 4096)
		.replace(/(authorization|api[ _-]?key|access[ _-]?token|refresh[ _-]?token)(["'\s:=]+)(?:bearer\s+)?[^"'\s,}]+/gi, "$1$2[redacted]")
		.replace(/\b(?:sk-|g[hpo]s?_)[a-zA-Z0-9_-]{12,}/g, "[redacted]");
}
