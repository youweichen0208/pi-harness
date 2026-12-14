import type { ThinkingStatus, UiContentBlock, UiMessage } from "../protocol.js";
import { milliseconds, projectAsyncDelivery, projectToolResult } from "./tool-presentation.js";
import { isRecord } from "./framing.js";
import { parseUserAttachments, visibleUserPrompt } from "../user-attachments.js";
import { skillUserDraft } from "./native-messages.js";
import { nativeAudio } from "./message-audio.js";
import { parseDelegateNotification } from "../delegate-notification.js";

export interface OmpModel {
	provider: string;
	id: string;
	name: string;
	contextWindow: number | null;
	maxTokens: number | null;
	reasoning: boolean;
	vision: boolean;
	audio?: boolean;
}
/** Explicit projection: provider credentials, headers and arbitrary SDK metadata stay in the worker. */
export function projectModel(value: unknown): OmpModel | undefined {
	if (!isRecord(value) || typeof value.provider !== "string" || typeof value.id !== "string") return;
	const capacity = (limit: unknown): limit is number | null => limit === null || typeof limit === "number" && Number.isFinite(limit) && limit > 0;
	if (!capacity(value.contextWindow) || !capacity(value.maxTokens)) return;
	const input = Array.isArray(value.input) ? value.input : [];
	return { provider: value.provider, id: value.id, name: typeof value.name === "string" ? value.name : value.id,
		contextWindow: value.contextWindow, maxTokens: value.maxTokens, reasoning: value.reasoning === true,
		vision: input.includes("image"), ...(input.includes("audio") && { audio: true }) };
}

/** Derive read-only toolbar thinking status from OMP native state without inventing unsupported modes. */
export function projectThinkingStatus(data: Record<string, unknown>, model?: { reasoning?: boolean } | null): ThinkingStatus | null {
	const configured = typeof data.configuredThinkingLevel === "string" ? data.configuredThinkingLevel : undefined;
	const effective = typeof data.thinkingLevel === "string" ? data.thinkingLevel : undefined;
	const levels = Array.isArray(data.thinkingLevels) ? data.thinkingLevels.filter((v): v is string => typeof v === "string") : [];
	if (configured === "auto") {
		return { mode: "auto", ...(effective && effective !== "auto" && effective !== "off" ? { level: effective } : {}) };
	}
	const nonOff = levels.filter(l => l !== "off");
	if (nonOff.length === 1 && (!effective || effective === nonOff[0])) return { mode: "single", level: nonOff[0] };
	// On leaving Persistent, OMP can omit both fields on a model without
	// a default. Keep the selector usable when off is an actual option.
	const level = effective ?? configured ?? (levels.includes("off") ? "off" : undefined);
	if (!level) return null;
	if (level === "off" && !model?.reasoning && !nonOff.length) return null;
	return { mode: "level", level };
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
		// OMP marks user-directed prose returned on the provider's thinking channel with narration=true.
		if (value.narration === true) return { type: "text", ...bounded(value.thinking, full ? Infinity : undefined) };
		const text = bounded(value.thinking, full ? Infinity : undefined);
		if (milliseconds(value.duration)) durationMs = value.duration;
		return {
			type: "thinking",
			thinking: text.text,
			displaySummary: text.text,
			...(value.ended === true ? { ended: true } : {}),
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
	return value.type === "audio" ? nativeAudio(value) : imageBlock(value);
}

const KNOWN_VISIBLE_CUSTOM_TYPES = new Set(["file", "acp-delegate", "goal-review", "goal-wizard"]);

/** A UI copy only; native transcript (including thinking signatures) is never rewritten. */
/** Whether the existing transcript renderer can display a native message. */
export function hasProjectedMessage(value: unknown): boolean {
	if (!isRecord(value)) return false;
	if ((value.role === "compactionSummary" || value.role === "branchSummary") && typeof value.summary === "string") return true;
	const role = String(value.role);
	if (role === "custom") {
		if (skillUserDraft(value) !== undefined) return true;
		if (value.display === false && !KNOWN_VISIBLE_CUSTOM_TYPES.has(String(value.customType ?? ""))) return false;
		return true;
	}
	if (role === "hookMessage") return value.display !== false;
	if (role === "fileMention") return Array.isArray(value.files) && value.files.length > 0;
	return ["user", "assistant", "toolResult", "bashExecution", "pythonExecution"].includes(role)
		&& !(role === "assistant" && value.stopReason === "aborted" && Array.isArray(value.content) && value.content.length === 0);
}

export interface ProjectedMessageResult {
	message: UiMessage;
	/** Maps OMP native AssistantMessage.content index → projected UiMessage.content index. */
	indexMap: Map<number, number>;
	/** Native content indices that carry ThinkingContent.narration === true. */
	narrationIndices: Set<number>;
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
	if (!isRecord(value) || !hasProjectedMessage(value)) return;
	const skillDraft = skillUserDraft(value);
	const notificationText = value.role === "user" ? (typeof value.content === "string" ? value.content : Array.isArray(value.content)
		? value.content.flatMap(part => isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n") : "") : undefined;
	const delegate = notificationText !== undefined && parseDelegateNotification(notificationText);
	const rawRole = String(value.role);
	const role = delegate || rawRole === "hookMessage" || rawRole === "fileMention" ? "custom" : skillDraft !== undefined ? "user" : rawRole;
	const idPrefix: Record<string, string> = { user: "u", assistant: "a", custom: "c", toolResult: "t", bashExecution: "b", pythonExecution: "p" };
	let content: UiContentBlock[] = [];
	if (rawRole === "bashExecution" || rawRole === "pythonExecution") {
		const isPython = rawRole === "pythonExecution";
		const command = bounded(String(isPython ? value.code ?? "" : value.command ?? ""), full ? Infinity : 16_000).text;
		const outputText = typeof value.output === "string" ? value.output : "";
		const boundedOutput = bounded(outputText, full ? Infinity : 100_000);
		content = [{
			type: "bash",
			language: isPython ? "python" : "bash",
			command,
			output: boundedOutput.text,
			...(typeof value.exitCode === "number" ? { exitCode: value.exitCode } : {}),
			...(value.cancelled === true ? { cancelled: true } : {}),
			...(!isPython && value.excludeFromContext === true ? { excludeFromContext: true } : {}),
			...(value.truncated === true || boundedOutput.truncated ? { truncated: true } : {}),
		}];
		if (Array.isArray(value.images)) {
			for (const img of value.images) {
				const projectedImg = imageBlock(img);
				if (projectedImg) content.push(projectedImg);
			}
		}
	} else if (rawRole === "fileMention" && Array.isArray(value.files)) {
		const items = value.files.filter(isRecord);
		const lines = items.map(f => {
			const path = typeof f.path === "string" ? f.path : "file";
			if (f.skippedReason === "tooLarge" || f.skippedReason === "binary") return `- \`${path}\` (${f.skippedReason})`;
			const count = typeof f.lineCount === "number" ? ` (${f.lineCount} lines)` : "";
			return `- \`${path}\`${count}`;
		});
		if (lines.length) content.push({ type: "text", ...bounded(lines.join("\n"), full ? Infinity : undefined) });
		for (const item of items) {
			const img = imageBlock(item.image);
			if (img) content.push(img);
		}
	} else {
		// OMP emits this transient cancellation event but does not persist it.
		// The session interruption state carries the stop; retain all partial content.
		const sourceContent = skillDraft === undefined ? value.content : [{ type: "text", text: skillDraft },
			...(Array.isArray(value.content) ? value.content.filter(part => isRecord(part) && (part.type === "image" || part.type === "audio")) : [])];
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
		const raw = skillDraft ?? (typeof value.content === "string" ? value.content : Array.isArray(value.content)
			? value.content.flatMap(part => isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n") : "");
		const parsed = parseUserAttachments(raw);
		const question = visibleUserPrompt(parsed.text);
		if (question !== raw) out.questionText = question;
		if (entryId && parsed.attachments.length) out.userAttachments = parsed.attachments.map((attachment, i) => ({ path: attachment.path, mode: attachment.mode,
			preview: attachment.preview.slice(0, 12000), nativeRef: { entryId, index: i } }));
	}
	if (milliseconds(value.timestamp)) out.timestamp = value.timestamp;
	if (milliseconds(value.completedAt) && value.completedAt >= (out.timestamp ?? 0)) out.completedAt = value.completedAt;
	if (milliseconds(value.duration)) out.durationMs = value.duration;
	for (const key of ["model", "provider", "stopReason", "errorMessage", "toolCallId", "toolName", "customType"] as const) if (typeof value[key] === "string") out[key] = value[key].slice(0, 200_000);
	if (delegate) out.customType = "acp-delegate";
	if (rawRole === "fileMention") out.customType = "file-mention";
	if (rawRole === "hookMessage" && !out.customType) out.customType = "hook";
	if (typeof value.isError === "boolean") out.isError = value.isError;
	if (isRecord(value.usage)) {
		const number = (key: string) => typeof value.usage === "object" && value.usage !== null && typeof (value.usage as Record<string, unknown>)[key] === "number" ? (value.usage as Record<string, number>)[key] : 0;
		out.usage = { input: number("input"), output: number("output"), cacheRead: number("cacheRead"), cacheWrite: number("cacheWrite") };
	}
	// Keep the timestamp and position in the result's UI ID too. A later
	// provider request may reuse the same toolCallId in this conversation.
	if (role === "toolResult" && out.toolCallId && isRecord(value.details)) projectToolResult(out, value.details);
	if (role === "custom") projectAsyncDelivery(out, value.details);
	return { message: out, indexMap, narrationIndices };
}

export function projectMessage(value: unknown, index: number, entryId?: string, durations?: Readonly<Record<string, number>>): UiMessage | undefined {
	return projectMessageWithMap(value, index, entryId, durations)?.message;
}
