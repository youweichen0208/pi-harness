import { identifySkillRead } from "./skill-read.js";
import { codemodeDetails } from "./codemode-presentation.js";
import { parseDelegateNotification } from "./delegate-notification.js";
import { visibleUserPrompt } from "./user-attachments.js";
import { createHash } from "node:crypto";
/**
 * Serializes pi SDK AgentMessage[] into the browser-friendly UiMessage[] shape
 * defined in protocol.ts. Keeps payloads bounded (tool outputs and text blocks
 * are truncated with a marker) so snapshots stay cheap to stream.
 */
import { stripAnsi } from "./ansi.js";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { UiContentBlock, UiToolCallBlock, UiMessage, UiSummaryFiles } from "./protocol.js";

/** AgentMessage is not re-exported from the package root; derive it from AgentSession. */
export type AgentMessage = AgentSession["messages"][number];

export interface SkillReadContext { cwd: string; skills: readonly { name: string; filePath: string }[] }
const identify = (name: string, args: unknown, context?: SkillReadContext) => context ? identifySkillRead(name, args, context.cwd, context.skills) : undefined;

const TEXT_CAP = 200_000;
const TOOL_OUTPUT_CAP = 100_000;
const ARGS_CAP = 20_000;

function truncate(
	s: string,
	cap: number,
): { text: string; truncated: boolean } {
	if (s.length <= cap) return { text: s, truncated: false };
	return { text: `${s.slice(0, cap)}\n\n… [truncated]`, truncated: true };
}

/** Send a bounded, replaceable draft of the command without the cumulative assistant message. */
export function serializeCommandPreview(call: { id: string; name: string; arguments: Record<string, unknown> }, complete: boolean): UiToolCallBlock {
	const { id, name, arguments: args } = call;
	const block: UiToolCallBlock = { type: "toolCall", id, name };
	if (!args) return block;
	if (complete) {
		const { text, truncated } = truncate(JSON.stringify(args), ARGS_CAP);
		return { ...block, argumentsText: text, argumentsTruncated: truncated };
	}
	if (name === "bash" && typeof args.command === "string") {
		return { ...block, argumentsText: JSON.stringify({ command: args.command.slice(0, 512) }), argumentsTruncated: args.command.length > 512 };
	}
	return block;
}

/** write / edit 参数预览的最小发送间隔。预览是累计值（不是增量），按时间
 *  合并中间 token 即可，不必每 token 重发一整份参数。 */
export const CHANGE_PREVIEW_INTERVAL_MS = 60;

/** toolcall_start / toolcall_end 必须发（前者建卡、后者给最终参数）；只有
 *  中间的 toolcall_delta 按间隔节流，跳过的不影响客户端（下一份是累计值）。 */
export function changePreviewDue(last: number | undefined, type: string, now: number, interval = CHANGE_PREVIEW_INTERVAL_MS): boolean {
	if (type !== "toolcall_delta") return true;
	return last === undefined || now - last >= interval;
}

/** Arrays are bounded too: thousands of tiny edits overflow the cap on
 *  structure alone, and a bare block would blank a card that has content. */
const PREVIEW_MAX_ITEMS = 128;

/** Shrink string content to a total budget while keeping the value valid JSON.
 *  Cutting the serialized text instead would make JSON.parse fail on the
 *  client and blank the card mid-stream. */
function boundStrings(value: unknown, budget: { left: number }): { value: unknown; truncated: boolean } {
	if (typeof value === "string") {
		if (value.length <= budget.left) { budget.left -= value.length; return { value, truncated: false }; }
		const cut = value.slice(0, Math.max(0, budget.left));
		budget.left = 0;
		return { value: cut, truncated: true };
	}
	if (Array.isArray(value)) {
		let truncated = value.length > PREVIEW_MAX_ITEMS;
		const items = value.slice(0, PREVIEW_MAX_ITEMS).map((item) => { const bound = boundStrings(item, budget); truncated ||= bound.truncated; return bound.value; });
		return { value: items, truncated };
	}
	if (value && typeof value === "object") {
		let truncated = false;
		// fromEntries uses CreateDataProperty, so a literal "__proto__" key stays data.
		// Keep the file identity and replacement visible when a large oldText exhausts the budget.
		const priority = (key: string) => key === "path" || key === "file_path" ? 0 : key === "newText" ? 1 : 2;
		const entries = Object.entries(value).sort(([a], [b]) => priority(a) - priority(b)).map(([key, item]) => { const bound = boundStrings(item, budget); truncated ||= bound.truncated; return [key, bound.value] as const; });
		return { value: Object.fromEntries(entries), truncated };
	}
	return { value, truncated: false };
}

/** Bounded, always-parseable preview of a write / edit call's arguments.
 *
 *  The SDK streams tool-call arguments as a PARTIAL object, so the card can
 *  show the code while the model is still writing it. Unlike the snapshot
 *  path (truncate() appends a marker and breaks JSON), this keeps the text
 *  parseable: over-budget string fields are trimmed and flagged instead. */
export function serializeChangePreview(call: { id: string; name: string; arguments?: unknown }): UiToolCallBlock {
	const block: UiToolCallBlock = { type: "toolCall", id: call.id, name: call.name };
	const args = call.arguments;
	if (!args || typeof args !== "object" || Array.isArray(args)) return block;
	// Structural overhead (keys, many small edits) can exceed the cap on its
	// own: retry with less string content, then none, before giving up.
	for (const left of [ARGS_CAP, Math.floor(ARGS_CAP / 4), 0]) {
		const { value, truncated } = boundStrings(args, { left });
		let text: string;
		try { text = JSON.stringify(value); } catch { return block; }
		if (typeof text !== "string" || text.length > ARGS_CAP) continue;
		return { ...block, argumentsText: text, ...(truncated ? { argumentsTruncated: true } : {}) };
	}
	return block;
}

/** Display-only bounds: a long session can list hundreds of files. */
const SUMMARY_FILE_CAP = 200;
const SUMMARY_PATH_CAP = 512;
/** Anchored at the end on purpose: mid-text mentions belong to the summary prose. */
const SUMMARY_FILE_BLOCK = /\n?\s*<(read-files|modified-files)>\n?([\s\S]*?)\n?\s*<\/\1>\s*$/;

/**
 * The SDK appends `<read-files>` / `<modified-files>` blocks to compaction and
 * branch summary text (formatFileOperations in compaction/utils.js) so the model
 * can see which files a summary covers. Markdown has no such elements, so the
 * raw tags reached the transcript verbatim. Split them off here: the stripped
 * text is display-only, and the model keeps the untouched summary.
 */
export function splitSummaryFiles(summary: string): { text: string; files?: UiSummaryFiles } {
	const read: string[] = [];
	const modified: string[] = [];
	let text = summary;
	for (let guard = 0; guard < 8; guard++) {
		const match = SUMMARY_FILE_BLOCK.exec(text);
		if (!match) break;
		const paths = match[2].split("\n").map((line) => line.trim()).filter(Boolean);
		(match[1] === "read-files" ? read : modified).unshift(...paths);
		text = text.slice(0, match.index);
	}
	if (read.length === 0 && modified.length === 0) return { text: summary };
	const bound = (paths: string[]) => paths.slice(0, SUMMARY_FILE_CAP).map((path) => path.length > SUMMARY_PATH_CAP ? path.slice(0, SUMMARY_PATH_CAP) : path);
	return { text: text.trimEnd(), files: { read: bound(read), modified: bound(modified) } };
}

/** Only documented native result fields cross the wire. */
export function toolExitCode(result: unknown, isError = false): number | undefined {
	if (!result || typeof result !== "object") return undefined;
	const r = result as { structuredContent?: { exit_code?: unknown }; details?: { exitCode?: unknown }; content?: { type: string; text?: string }[] };
	for (const value of [r.structuredContent?.exit_code, r.details?.exitCode]) {
		if (typeof value === "number" && Number.isSafeInteger(value)) return value;
	}
	if (!isError) return undefined;
	const text = Array.isArray(r.content) ? r.content.filter(c => c?.type === "text" && typeof c.text === "string").map(c => c.text).join("\n") : "";
	const match = text.match(/exited with code (-?\d+)/);
	return match && Number.isSafeInteger(Number(match[1])) ? Number(match[1]) : undefined;
}

export function nativeToolDetails(name: string, result: unknown): Record<string, unknown> | undefined {
	if (!result || typeof result !== "object") return undefined;
	const r = result as { details?: Record<string, unknown>; structuredContent?: Record<string, unknown>; isError?: boolean };
	const d = r.details;
	const out: Record<string, unknown> = {};
	if (name === "remote_command") {
		for (const key of ["terminalId", "commandId"]) if (typeof d?.[key] === "string" && d[key].length <= 256) out[key] = d[key];
		for (const key of ["lines", "durationMs"]) if (typeof d?.[key] === "number" && Number.isFinite(d[key]) && d[key] >= 0) out[key] = d[key];
	}
	if (name === "edit") {
		if (typeof d?.diff === "string") { const bounded = truncate(d.diff, TOOL_OUTPUT_CAP); out.diff = bounded.text; out.diffTruncated = bounded.truncated; }
		if (typeof d?.firstChangedLine === "number" && Number.isSafeInteger(d.firstChangedLine) && d.firstChangedLine > 0) out.firstChangedLine = d.firstChangedLine;
	}
	const path = d?.fullOutputPath ?? (["bash", "powershell"].includes(name) ? r.structuredContent?.full_output_path : undefined);
	const outputError = d?.fullOutputError ?? r.structuredContent?.full_output_error;
	if (typeof outputError === "string") out.fullOutputError = outputError.slice(0, 4096);
	else if (typeof path === "string" && path.length <= 4096) out.fullOutputPath = path;
	if (name === "bash") {
		out.exitCode = toolExitCode(result, r.isError);
		if (d?.truncation && typeof d.truncation === "object") {
			const source = d.truncation as Record<string, unknown>;
			const truncation: Record<string, unknown> = {};
			for (const key of ["truncated", "lastLinePartial"]) if (typeof source[key] === "boolean") truncation[key] = source[key];
			for (const key of ["totalLines", "totalBytes", "outputLines", "outputBytes"]) if (typeof source[key] === "number" && Number.isSafeInteger(source[key]) && source[key] >= 0) truncation[key] = source[key];
			if (source.truncatedBy === "lines" || source.truncatedBy === "bytes") truncation.truncatedBy = source.truncatedBy;
			out.truncation = truncation;
		}
	}
	return Object.keys(out).length ? out : undefined;
}

function serializeUserContent(
	content: Extract<AgentMessage, { content: unknown }>["content"],
): UiContentBlock[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	// `custom` entries can omit content entirely (host bookkeeping). Treat it as
	// an empty list instead of throwing out of the whole snapshot.
	if (!Array.isArray(content)) return [];
	return content.map((b) => {
		if (b.type === "image") {
			const img = b as unknown as {
				data?: string;
				mimeType?: string;
				source?: {
					type?: string;
					data?: string;
					mediaType?: string;
					url?: string;
				};
			};
			// Canonical ImageContent shape is { type, data, mimeType }; tolerate the
			// legacy { source } wrapper too.
			if (typeof img.data === "string" && img.data.length > 0) {
				return {
					type: "image",
					dataUrl: `data:${img.mimeType ?? "image/png"};base64,${img.data}`,
					mimeType: img.mimeType,
				};
			}
			const src = img.source;
			if (src?.type === "base64" && src.data) {
				return {
					type: "image",
					dataUrl: `data:${src.mediaType ?? "image/png"};base64,${src.data}`,
					mimeType: src.mediaType,
				};
			}
			return { type: "image", dataUrl: src?.url };
		}
		return { type: "text", text: String((b as { text?: unknown }).text ?? "") };
	});
}

export function streamsThoughtSummaries(api: string | undefined): boolean {
	return api === "google-generative-ai" || api === "google-vertex";
}

function responseSummary(signature?: string): string | undefined {
	if (!signature?.startsWith("{")) return;
	try {
		const item = JSON.parse(signature);
		if (item?.type === "reasoning" && Array.isArray(item.summary)) {
			return item.summary.filter((part: { type?: string; text?: string } | null) =>
				part?.type === "summary_text" && typeof part.text === "string"
			).map((part: { text: string }) => part.text).join("\n\n") || undefined;
		}
	} catch { /* Opaque signatures contain no displayable summary. */ }
}

function serializeAssistantContent(
	content: Extract<AgentMessage, { role: "assistant" }>["content"],
	api: string,
	timestamp: number,
	context?: SkillReadContext,
): UiContentBlock[] {
	return content.map((b, index) => {
		if (b.type === "text") {
			const { text, truncated } = truncate(b.text, TEXT_CAP);
			return { type: "text", text, truncated };
		}
		if (b.type === "thinking") {
			let displaySummary: string | undefined;
			if (!b.redacted) {
				if (streamsThoughtSummaries(api)) displaySummary = b.thinking;
				else if (["openai-responses", "azure-openai-responses", "openai-codex-responses"].includes(api)) displaySummary = responseSummary(b.thinkingSignature);
			}
			return { type: "thinking", segmentId: `stream-${timestamp}:${index}`, thinking: b.thinking, ...(displaySummary && { displaySummary }) };
		}
		if (b.type === "toolCall") {
			if (b.arguments === undefined) {
				return { type: "toolCall", id: b.id, name: b.name };
			}
			const { text, truncated } = truncate(
				JSON.stringify(b.arguments),
				ARGS_CAP,
			);
			return {
				type: "toolCall",
				id: b.id,
				name: b.name,
				skill: identify(b.name, b.arguments, context),
				argumentsText: text,
				argumentsTruncated: truncated,
			};
		}
		return { type: "unknown", ...(b as unknown as Record<string, unknown>) };
	});
}

export function serializeMessage(
	m: AgentMessage,
	seq: number,
	context?: SkillReadContext,
): UiMessage | null {
	switch (m.role) {
		case "user": {
			const content = serializeUserContent(m.content);
			const rawText = content.map(block => block.type === "text" ? block.text : "").filter(Boolean).join("\n");
			const questionText = visibleUserPrompt(rawText);
			const notification = content.every(block => block.type === "text")
				? parseDelegateNotification(content.map(block => block.type === "text" ? block.text : "").join("\n")) : undefined;
			return {
				id: `u-${m.timestamp}-${seq}`,
				role: notification ? "custom" : "user",
				...(notification ? { customType: "acp-delegate", details: notification } : {}),
				content,
				...(questionText !== rawText ? { questionText } : {}),
				timestamp: m.timestamp,
			};
		}

		case "assistant":
			return {
				id: `a-${m.timestamp}-${seq}`,
				role: "assistant",
				content: serializeAssistantContent(m.content, m.api, m.timestamp, context),
				timestamp: m.timestamp,
				model: m.model,
				provider: m.provider,
				stopReason: m.stopReason,
				thinkingLevel: m.thinkingLevel,
				usage: m.usage ? { input: m.usage.input, output: m.usage.output, cacheRead: m.usage.cacheRead, cacheWrite: m.usage.cacheWrite } : undefined,
				errorMessage: m.errorMessage,
			};

		case "toolResult": {
			// Display layer: strip escapes BEFORE truncating so escape sequences
			// never consume the cap. The raw message stays untouched (downloads).
			const raw = stripAnsi(m.content
				.map((c) => (c.type === "text" ? c.text : ""))
				.join("\n"));
			const { text, truncated } = truncate(raw, TOOL_OUTPUT_CAP);
			let nestedComplete = m.nestedCalls?.complete === true && m.nestedCalls.calls.length <= 256;
			const nestedCalls = m.nestedCalls?.calls.slice(0, 256).map(call => {
				const args = call.arguments ? truncate(JSON.stringify(call.arguments), ARGS_CAP) : undefined;
				if (args?.truncated) nestedComplete = false;
				return { skill: identify(call.name, call.arguments, context), id: call.id, name: call.name, status: call.status, durationMs: call.durationMs,
					error: call.error?.slice(0, 500), argumentsBytes: call.argumentsBytes,
					argumentsText: args?.text };
			});
			return {
				id: `t-${m.toolCallId}`,
				role: "toolResult",
				content: [{ type: "text", text, truncated }, ...serializeUserContent(m.content.filter(block => block.type === "image"))],
				...(nestedCalls ? { nestedCalls: { complete: nestedComplete, calls: nestedCalls } } : {}),
				toolCallId: m.toolCallId,
				toolName: m.toolName,
				details: nativeToolDetails(m.toolName, m),
				...(m.toolName === "codemode" ? { codemode: codemodeDetails(m.details) } : {}),
				isError: m.isError,
				...(typeof m.durationMs === "number" && Number.isFinite(m.durationMs) ? { durationMs: m.durationMs } : {}),
				timestamp: m.timestamp,
			};
		}

		case "bashExecution": {
			const { text, truncated } = truncate(m.output, TOOL_OUTPUT_CAP);
			return {
				id: `b-${m.timestamp}-${seq}`,
				role: "bashExecution",
				content: [
					{
						type: "bash",
						command: m.command,
						...(m.fullOutputError ? { fullOutputError: m.fullOutputError.slice(0, 4096) } : {}),
						output: text,
						exitCode: m.exitCode,
						cancelled: m.cancelled,
						truncated,
					},
				],
				timestamp: m.timestamp,
			};
		}

		case "custom": {
			// Third-party extension messages with display:false are UI-hidden
			// (they still go into LLM context — the SDK handles that).
			if ((m as { display?: boolean }).display === false) {
				return null;
			}
			const content = serializeUserContent(m.content);
			// 宿主自己的后台命令记录（`pi-harness:background-command`）只更新任务
			// 状态；结果由 background-results 的 custom_message 投递，行本身是
			// 那条 bash 调用。当成聊天条目渲染会多出一个没有正文的空块
			// （2026-11 geocheck 用户截图：正文与命令组之间两处空白框）。
			if ((m as { customType?: unknown }).customType === "pi-harness:background-command" || content.length === 0) {
				return null;
			}
			const recovery = m.customType === "pi-harness:run-continuation" ? m.details as { reason?: unknown; attempt?: unknown; limit?: unknown } | undefined : undefined;
			const autoRecovery: UiMessage["autoRecovery"] = recovery && (recovery.reason === "length" || recovery.reason === "repetition" || recovery.reason === "no-text") && typeof recovery.attempt === "number" && typeof recovery.limit === "number"
				? { reason: recovery.reason, attempt: recovery.attempt, limit: recovery.limit } : undefined;
			return {
				id: `c-${m.timestamp}-${seq}`,
				role: "custom",
				content,
				customType: m.customType,
				...(autoRecovery ? { origin: "auto-recovery" as const, autoRecovery } : {}),
				details: (m as { details?: unknown }).details,
				timestamp: m.timestamp,
			};
		}

		case "branchSummary": {
			const { text: summary, files } = splitSummaryFiles(m.summary);
			const { text, truncated } = truncate(summary, TEXT_CAP);
			return {
				id: `bs-${m.timestamp}-${seq}`,
				role: "branchSummary",
				content: [{ type: "text", text, truncated }],
				...(files ? { summaryFiles: files } : {}),
				timestamp: m.timestamp,
			};
		}

		case "compactionSummary": {
			const { text: summary, files } = splitSummaryFiles(m.summary);
			const { text, truncated } = truncate(summary, TEXT_CAP);
			return {
				id: `cs-${m.timestamp}-${seq}`,
				role: "compactionSummary",
				content: [{ type: "text", text, truncated }],
				...(files ? { summaryFiles: files } : {}),
				timestamp: m.timestamp,
			};
		}

		// Unknown entry kinds carry context for the model, not a chat row. Returning
		// a message with no blocks made the UI reserve space for a row it could not
		// fill, which read as a blank box in the transcript (geocheck screenshot).
		default:
			return null;
	}
}

/**
 * Serialize the in-progress assistant message (agent.state.streamingMessage).
 *
 * Unlike persisted messages, the id must be STABLE across snapshots: the SDK
 * replaces the partial object on every stream event, so a seq-based id would
 * remount the React component (and collapse open thinking/tool blocks) every
 * 60ms. The timestamp is fixed at message creation, so `stream-<ts>` stays
 * constant for the whole stream.
 */
export function serializeStreamingMessage(m: AgentMessage, context?: SkillReadContext): UiMessage | null {
	const msg = serializeMessage(m, 0, context);
	if (!msg) return null;
	return { ...msg, id: `stream-${m.timestamp ?? 0}` };
}

/** Stable discriminator for messages sharing a role and millisecond timestamp. */
const fingerprints = new WeakMap<AgentMessage, string>();
export function contentFingerprint(message: AgentMessage): string {
	const cached = fingerprints.get(message);
	if (cached) return cached;
	// Persisted messages are immutable. Hash all blocks once, including image
	// bytes, thinking, tool arguments and custom metadata; a prefix/length is
	// not an identity. Streaming messages never use this cache.
	const fingerprint = createHash("sha256").update(JSON.stringify(message)).digest("hex");
	fingerprints.set(message, fingerprint);
	return fingerprint;
}
