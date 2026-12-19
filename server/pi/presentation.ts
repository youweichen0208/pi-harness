import { parseSkillBlock, type SessionEntry, type SessionManager } from "@earendil-works/pi-coding-agent";
import type { UiContentBlock, UiMessage, UiMessageDiagnostic } from "../protocol.js";
import { parseDelegateNotification } from "../delegate-notification.js";
import { parseUserAttachments, visibleUserPrompt } from "../user-attachments.js";
import { describeError } from "./ipc.js";
import { projectToolResult } from "./tool-presentation.js";

/** Collapse Pi's expanded `<skill name="..." location="...">` user block back
 *  to its authored `/skill:<name> <args>` draft while leaving literal XML alone. */
export function projectSkillInvocation(text: string): string {
	const skill = parseSkillBlock(text);
	if (!skill || !skill.content.startsWith("References are relative to ")) return text;
	return skill.userMessage ? `/skill:${skill.name} ${skill.userMessage}` : `/skill:${skill.name}`;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

const milliseconds = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

export interface PiModel {
	provider: string;
	id: string;
	name: string;
	contextWindow: number | null;
	maxTokens: number | null;
	reasoning: boolean;
	vision: boolean;
}
/** Explicit projection: provider credentials, headers and arbitrary SDK metadata stay in the worker. */
export function projectModel(value: unknown): PiModel | undefined {
	if (!isRecord(value) || typeof value.provider !== "string" || typeof value.id !== "string") return;
	const capacity = (limit: unknown): limit is number | null => limit === null || typeof limit === "number" && Number.isFinite(limit) && limit > 0;
	if (!capacity(value.contextWindow) || !capacity(value.maxTokens)) return;
	const input = Array.isArray(value.input) ? value.input : [];
	return { provider: value.provider, id: value.id, name: typeof value.name === "string" ? value.name : value.id,
		contextWindow: value.contextWindow, maxTokens: value.maxTokens, reasoning: value.reasoning === true,
		vision: input.includes("image") };
}

function bounded(text: string, cap = 200_000) {
	return text.length <= cap ? { text } : { text: text.slice(0, cap) + "\n… [truncated]", truncated: true };
}

// Only expose display arguments. Transport- and provider-only values may be
// nested in MCP arguments. A partially generated object is not safe to echo
// until its keys can be checked.
const privateField = /^(?:.*(?:password|passwd|secret|credential|authorization|cookie|signature|privatekey|apikey|accesstoken|authtoken|refreshtoken|sessiontoken)|token|headers|env|providermetadata|encryptedcontent)$/i;
export function displayArguments(value: unknown) {
	return JSON.stringify(value, (key, arg) => privateField.test(key.replace(/[-_]/g, "")) ? undefined : arg);
}

function argumentPreview(value: Record<string, unknown>) {
	if (typeof value.partialJson === "string" && value.partialJson) {
		try { return displayArguments(JSON.parse(value.partialJson)); }
		catch {
			// Streaming command/path previews are intentionally limited to
			// safe, completed fields. Avoid interpreting a nested object as a call.
			const head = /^\s*\{\s*"(path|command|pattern|query|file_path|description|intent)"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(value.partialJson);
			if (head) try { return JSON.stringify({ [head[1]]: JSON.parse(head[2]) }); } catch { /* incomplete escape */ }
			return;
		}
	}
	return displayArguments(value.arguments);
}

/** Cutting a serialized call mid-string loses even a short path or command
 * when the browser parses it. Preserve complete targets and bound only
 * the input preview. Work on the already filtered arguments. */
function argumentBlock(text: string, full: boolean) {
	const cap = 20_000;
	if (full || text.length <= cap) return { text, truncated: undefined };
	const args: unknown = JSON.parse(text);
	if (isRecord(args)) {
		const preview: Record<string, string> = {};
		for (const name of ["path", "file_path", "description", "command", "code", "script", "content"]) {
			const value = args[name];
			if (typeof value !== "string") continue;
			const remaining = cap - JSON.stringify({ ...preview, [name]: "" }).length;
			if (remaining < 1) break;
			let part = value.slice(0, remaining);
			// Account for escaped newlines, quotes and other JSON escapes.
			while (JSON.stringify(part).length - 2 > remaining) part = part.slice(0, Math.floor(part.length / 2));
			if (part !== value && (name === "path" || name === "file_path")) continue;
			preview[name] = part;
		}
		if (Object.keys(preview).length) return { text: JSON.stringify(preview), truncated: true };
	}
	return bounded(text, cap);
}

function imageBlock(value: unknown): UiContentBlock | undefined {
	if (!isRecord(value)) return;
	if (value.type === "image" && typeof value.data === "string" && typeof value.mimeType === "string" && /^image\/(png|jpeg|webp|gif)$/.test(value.mimeType) && value.data.length <= 8 * 1024 * 1024) {
		return { type: "image", mimeType: value.mimeType, dataUrl: `data:${value.mimeType};base64,${value.data}` };
	}
}

function block(value: unknown, durationMs?: number, full = false): UiContentBlock | undefined {
	if (!isRecord(value)) return;
	if (value.type === "text" && typeof value.text === "string") return { type: "text", ...bounded(value.text, full ? Infinity : undefined) };
	if (value.type === "thinking" && typeof value.thinking === "string") {
		if (value.redacted === true) return { type: "thinking", thinking: "", redacted: true };
		const text = bounded(value.thinking, full ? Infinity : undefined);
		if (milliseconds(value.duration)) durationMs = value.duration;
		return {
			type: "thinking",
			thinking: text.text,
			displaySummary: text.text,
			...(value.ended === true || durationMs !== undefined ? { ended: true } : {}),
			...(text.truncated ? { truncated: true } : {}),
			...(typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0 ? { durationMs } : {}),
		};
	}
	if (value.type === "redactedThinking") {
		return { type: "thinking", thinking: "", displaySummary: "", redacted: true };
	}
	if (value.type === "toolCall" && typeof value.id === "string" && typeof value.name === "string") {
		const rawArgs = argumentPreview(value);
		const args = rawArgs === undefined ? undefined : argumentBlock(rawArgs, full);
		return { type: "toolCall", id: value.id, name: value.name, argumentsText: args?.text, argumentsTruncated: args?.truncated,
			...(typeof value.intent === "string" && { intent: value.intent.slice(0, 500) }),
			...(typeof value.partialJson === "string" && { generating: true }) };
	}
	if (value.type === "anthropicServerTool" && isRecord(value.block)) {
		const raw = value.block;
		const name = typeof raw.name === "string" ? raw.name : typeof raw.type === "string" ? raw.type : "server_tool";
		const preview = isRecord(raw.input) ? bounded(displayArguments(raw.input), 4_000).text : undefined;
		return { type: "serverTool", name, preview };
	}
	return imageBlock(value);
}

export interface ProjectedMessageResult {
	message: UiMessage;
	/** Maps Pi native AssistantMessage.content index → projected UiMessage.content index. */
	indexMap: Map<number, number>;
	/** Native content indices that carry ThinkingContent.narration === true. */
	narrationIndices: Set<number>;
}

function projectDiagnostics(raw: unknown): UiMessageDiagnostic[] | undefined {
	if (!Array.isArray(raw) || !raw.length) return;
	const out: UiMessageDiagnostic[] = [];
	for (const item of raw.slice(0, 32)) {
		if (!isRecord(item) || typeof item.type !== "string" || !item.type) continue;
		let message = "";
		if (isRecord(item.error) && typeof item.error.message === "string" && item.error.message.trim()) {
			message = item.error.message.trim();
		} else if (isRecord(item.details) && Array.isArray(item.details.transformations)) {
			const dropped = item.details.transformations.filter(t => isRecord(t) && t.type === "drop");
			if (dropped.length) {
				const reasons = [...new Set(dropped.flatMap(t => typeof t.reason === "string" && t.reason ? [t.reason] : []))];
				message = `${dropped.length} reasoning block(s) dropped${reasons.length ? ` (${reasons.join(", ")})` : ""}`;
			}
		} else if (isRecord(item.details) && typeof item.details.message === "string" && item.details.message.trim()) {
			message = item.details.message.trim();
		}
		const text = describeError(message || item.type).slice(0, 1000);
		out.push({
			type: item.type.slice(0, 128),
			message: text,
			...(milliseconds(item.timestamp) ? { timestamp: item.timestamp } : {}),
		});
	}
	return out.length ? out : undefined;
}

export function projectMessageWithMap(value: unknown, index: number, entryId?: string, durations?: Readonly<Record<string, number>>, full = false): ProjectedMessageResult | undefined {
	const indexMap = new Map<number, number>();
	const narrationIndices = new Set<number>();
	if (isRecord(value) && (value.role === "compactionSummary" || value.role === "branchSummary") && typeof value.summary === "string") {
		return {
			message: { id: `${value.role === "compactionSummary" ? "cs" : "bs"}-${value.timestamp}-${index}`, role: value.role, ...(entryId ? { entryId } : {}),
				content: [{ type: "text", ...bounded(value.summary, full ? Infinity : undefined) }], ...(typeof value.timestamp === "number" ? { timestamp: value.timestamp } : {}) },
			indexMap,
			narrationIndices,
		};
	}
	if (!isRecord(value) || typeof value.role !== "string") return;
	const role = value.role;
	if (!["user", "assistant", "toolResult", "custom", "bashExecution"].includes(role) ||
		(role === "custom" && !value.display) ||
		(role === "assistant" && value.stopReason === "aborted" && Array.isArray(value.content) && !value.content.length)) return;
	const idPrefix: Record<string, string> = { user: "u", assistant: "a", custom: "c", toolResult: "t", bashExecution: "b" };
	let content: UiContentBlock[] = [];
	if (role === "bashExecution") {
		const command = bounded(String(value.command ?? ""), full ? Infinity : 16_000).text;
		const outputText = typeof value.output === "string" ? value.output : "";
		const boundedOutput = bounded(outputText, full ? Infinity : 100_000);
		content = [{
			type: "bash",
			language: "bash",
			command,
			output: boundedOutput.text,
			...(typeof value.exitCode === "number" ? { exitCode: value.exitCode } : {}),
			...(value.cancelled === true ? { cancelled: true } : {}),
			...(value.excludeFromContext === true ? { excludeFromContext: true } : {}),
			...(value.truncated === true || boundedOutput.truncated ? { truncated: true } : {}),
			...(typeof value.fullOutputError === "string" && value.fullOutputError.trim() ? { fullOutputError: describeError(value.fullOutputError).slice(0, 1000) } : {}),
		}];
		if (Array.isArray(value.images)) {
			for (const img of value.images) {
				const projectedImg = imageBlock(img);
				if (projectedImg) content.push(projectedImg);
			}
		}
	} else {
		const sourceContent = value.content;
		// The user block is also the source of edit and regenerate. Display
		// previews must never become the input of a new native turn.
		const preserveText = full || role === "user";
		if (typeof sourceContent === "string") {
			content = [{ type: "text", ...bounded(sourceContent, preserveText ? Infinity : undefined) }];
			indexMap.set(0, 0);
		} else if (Array.isArray(sourceContent)) {
			sourceContent.forEach((b, nativeIndex) => {
				if (isRecord(b) && b.type === "thinking" && b.narration === true) narrationIndices.add(nativeIndex);
				const projected = block(b, durations?.[nativeIndex], preserveText);
				if (projected) {
					indexMap.set(nativeIndex, content.length);
					content.push(projected);
				}
			});
		}
	}
	const out: UiMessage = { id: `${idPrefix[role] ?? "m"}-${value.timestamp}-${index}`, role, content };
	if (entryId) out.entryId = entryId;
	if (role === "user") {
		// Parse the complete native body, never its bounded UI preview.
		const raw = (typeof value.content === "string" ? value.content : Array.isArray(value.content)
			? value.content.flatMap(part => isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n") : "");
		if (parseDelegateNotification(raw)) {
			// ACP extensions send a user message to Pi. Only change its rendering.
			out.role = "custom";
			out.customType = "acp-delegate";
		}
		const parsed = parseUserAttachments(raw);
		const question = projectSkillInvocation(visibleUserPrompt(parsed.text));
		if (question !== raw) out.questionText = question;
		if (entryId && parsed.attachments.length) out.userAttachments = parsed.attachments.map((attachment, i) => ({ path: attachment.path, mode: attachment.mode,
			preview: attachment.preview.slice(0, 12000), nativeRef: { entryId, index: i } }));
	}
	if (milliseconds(value.timestamp)) out.timestamp = value.timestamp;
	if (milliseconds(value.completedAt) && value.completedAt >= (out.timestamp ?? 0)) out.completedAt = value.completedAt;
	if (milliseconds(value.duration)) out.durationMs = value.duration;
	for (const key of ["model", "provider", "stopReason", "errorMessage", "toolCallId", "toolName", "customType"] as const) if (typeof value[key] === "string") out[key] = value[key].slice(0, 200_000);
	if (role === "assistant") {
		const diagnostics = projectDiagnostics(value.diagnostics);
		if (diagnostics) out.diagnostics = diagnostics;
	}
	if (typeof value.isError === "boolean") out.isError = value.isError;
	if (isRecord(value.usage)) {
		const number = (key: string) => typeof value.usage === "object" && value.usage !== null && typeof (value.usage as Record<string, unknown>)[key] === "number" ? (value.usage as Record<string, number>)[key] : 0;
		out.usage = { input: number("input"), output: number("output"), cacheRead: number("cacheRead"), cacheWrite: number("cacheWrite") };
	}
	// Keep the timestamp and position in the result's UI ID too. A later
	// provider request may reuse the same toolCallId in this conversation.
	if (role === "toolResult" && out.toolCallId && isRecord(value.details)) projectToolResult(out, value.details);
	return { message: out, indexMap, narrationIndices };
}

export function projectMessage(value: unknown, index: number, entryId?: string, durations?: Readonly<Record<string, number>>): UiMessage | undefined {
	return projectMessageWithMap(value, index, entryId, durations)?.message;
}

export function entryMessage(entry: SessionEntry): unknown {
	if (entry.type === "message") return entry.message;
	const timestamp = Date.parse(entry.timestamp);
	if (entry.type === "branch_summary" || entry.type === "compaction") {
		return { role: entry.type === "compaction" ? "compactionSummary" : "branchSummary", summary: entry.summary, timestamp };
	}
	if (entry.type === "custom_message") return { ...entry, role: "custom", timestamp };
}

/** Preserve the branch before compaction for reading. Only the SDK builds
 * the provider context. Never reconstruct it from these display messages. */
export function transcript(manager: SessionManager, durations?: ReadonlyMap<number, Record<number, number>>) {
	const branch = manager.getBranch();
	const messages: UiMessage[] = [];
	let level: string | undefined;
	for (const entry of branch) {
		if (entry.type === "thinking_level_change") level = entry.thinkingLevel;
		const source = entryMessage(entry);
		const message = projectMessage(source, messages.length, entry.id, isRecord(source) && typeof source.timestamp === "number" ? durations?.get(source.timestamp) : undefined);
		if (!message) continue;
		const label = manager.getLabel(entry.id);
		if (label) message.label = label;
		if (level && message.role === "assistant") message.thinkingLevel = level;
		if (entry.type === "compaction") {
			for (const previous of messages) {
				if (previous.entryId === entry.firstKeptEntryId) break;
				previous.archived = true;
			}
		}
		messages.push(message);
	}
	return messages;
}
