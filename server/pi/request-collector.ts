import { createHash } from "node:crypto";
import { getPromptCacheTtlMs, type Api, type Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ExtensionFactory, ToolInfo } from "@earendil-works/pi-coding-agent";
import type {
	RequestActor,
	RequestAttempt,
	RequestCacheBreakpoint,
	RequestMessageSkeleton,
	RequestRecord,
	RequestSdkDiagnostic,
	RequestSyntheticMessage,
	RequestToolCallSummary,
	RequestToolSchemaSummary,
} from "../protocol.js";
import { describeError } from "./ipc.js";

/** Wire payload emitted from Worker -> Host via IPC. Host overwrites seq & identity fields. */
export type TelemetryDraft = Omit<RequestRecord, "seq">;

export interface RequestCollectorOptions {
	emit(record: TelemetryDraft): void;
	isPlanMode?: () => boolean;
	isAbortedByGate?: () => boolean;
	getAllTools?: () => ToolInfo[];
	capturePayloadPreview?: boolean;
	now?: () => number;
}

export interface SubagentActorMeta {
	agentId: string;
	agentName: string;
	role?: string;
	worktree?: boolean;
	parentToolCallId?: string;
}

const MAX_TOOL_LIST = 128;
const MAX_MESSAGE_HASHES = 256;
const MAX_SKELETON_HEAD = 8;
const MAX_SKELETON_TAIL = 32;
const MAX_BREAKPOINTS = 16;
const MAX_SYNTHETICS = 16;
const MAX_PREVIEW_RING = 15;
const MAX_PREVIEW_BYTES = 64 * 1024;
const MAX_SYSTEM_PREVIEW = 1000;
const WARM_IDLE_FINALIZE_MS = 1_500;

const SAFE_HEADER_ALLOWLIST = new Set([
	"x-request-id",
	"request-id",
	"anthropic-request-id",
	"cf-ray",
	"x-ratelimit-limit-requests",
	"x-ratelimit-remaining-requests",
	"x-ratelimit-reset-requests",
	"x-ratelimit-limit-tokens",
	"x-ratelimit-remaining-tokens",
	"x-ratelimit-reset-tokens",
	"anthropic-ratelimit-requests-limit",
	"anthropic-ratelimit-requests-remaining",
	"anthropic-ratelimit-requests-reset",
	"anthropic-ratelimit-tokens-limit",
	"anthropic-ratelimit-tokens-remaining",
	"anthropic-ratelimit-tokens-reset",
	"anthropic-ratelimit-input-tokens-limit",
	"anthropic-ratelimit-input-tokens-remaining",
	"anthropic-ratelimit-output-tokens-limit",
	"anthropic-ratelimit-output-tokens-remaining",
	"retry-after",
	"x-should-retry",
	"x-cache",
	"x-cache-status",
]);

function sha256(text: string, len = 16): string {
	return createHash("sha256").update(text).digest("hex").slice(0, len);
}

/** Redact bearer tokens, API keys, and credential assignments before storing any short text preview. */
export function redactSecrets(text: string): string {
	return text
		.replace(/(authorization|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|x-api-key)(["'\s:=]+)(?:bearer\s+)?[^"'\s,}\n]+/gi, "$1$2[redacted]")
		.replace(/\b(?:sk-ant-|sk-|pk-|g[hpo]s?_|xox[baprs]-|AKIA)[a-zA-Z0-9._-]{10,}/g, "[redacted]")
		.replace(/Bearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi, "Bearer [redacted]");
}

/** Pick strictly allowlisted operational headers; never collect auth/cookie/unknown headers. */
export function pickSafeHeaders(headers: Record<string, string> | undefined): Record<string, string> | undefined {
	if (!headers || typeof headers !== "object") return undefined;
	const out: Record<string, string> = {};
	let count = 0;
	for (const [k, v] of Object.entries(headers)) {
		const lower = k.toLowerCase();
		if (!SAFE_HEADER_ALLOWLIST.has(lower) || typeof v !== "string") continue;
		out[lower] = v.replace(/[\r\n]+/g, " ").trim().slice(0, 128);
		count++;
	}
	return count > 0 ? out : undefined;
}

/** Detect whether a raw provider SSE/stream event is the first content/thinking/tool-arg delta (true TTFT). */
export function isContentOrThinkingDelta(data: unknown, api?: string): boolean {
	if (!data || typeof data !== "object") return false;
	const d = data as Record<string, unknown>;
	const type = typeof d.type === "string" ? d.type : "";

	// Anthropic Messages API: ignore message_start, ping, content_block_start, message_delta, message_stop
	if (api === "anthropic-messages" || type === "content_block_delta" || type === "message_start" || type === "content_block_start" || type === "message_delta" || type === "message_stop" || type === "ping") {
		if (type !== "content_block_delta") return false;
		const delta = d.delta as Record<string, unknown> | undefined;
		if (!delta || typeof delta !== "object") return false;
		return delta.type === "text_delta" || delta.type === "thinking_delta" || delta.type === "input_json_delta";
	}

	// OpenAI Responses API
	if (type.startsWith("response.")) {
		return type === "response.output_text.delta"
			|| type === "response.reasoning_summary_text.delta"
			|| type === "response.reasoning_text.delta"
			|| type === "response.function_call_arguments.delta";
	}

	// OpenAI Chat Completions chunk
	if (Array.isArray(d.choices) && d.choices.length > 0) {
		const c0 = d.choices[0] as Record<string, unknown> | undefined;
		const delta = c0?.delta as Record<string, unknown> | undefined;
		if (!delta || typeof delta !== "object") return false;
		if (typeof delta.content === "string" && delta.content.length > 0) return true;
		if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) return true;
		if (typeof delta.reasoning === "string" && delta.reasoning.length > 0) return true;
		if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) return true;
		return false;
	}

	// Google / Gemini stream chunk
	if (Array.isArray(d.candidates) && d.candidates.length > 0) {
		const c0 = d.candidates[0] as Record<string, unknown> | undefined;
		const content = c0?.content as { parts?: unknown[] } | undefined;
		if (Array.isArray(content?.parts)) {
			return content.parts.some(p => {
				if (!p || typeof p !== "object") return false;
				const part = p as Record<string, unknown>;
				return (typeof part.text === "string" && part.text.length > 0) || !!part.functionCall;
			});
		}
		return false;
	}

	// Generic fallback for unknown provider stream format
	return typeof d.delta === "string" && d.delta.length > 0;
}

function classifyWireMode(api?: string, baseUrl?: string): RequestRecord["wireMode"] {
	if (!api) return "unknown";
	if (api === "anthropic-messages") {
		if (!baseUrl) return "thread-candidate";
		try {
			const host = new URL(baseUrl).hostname.toLowerCase();
			if (host === "api.anthropic.com") return "thread-candidate";
		} catch {
			/* custom or malformed URL treated as standard */
		}
		return "standard";
	}
	return "standard";
}

function currentCacheRetention(): string {
	const envVal = process.env.PI_CACHE_RETENTION;
	if (envVal === "long") return "long";
	if (envVal === "none") return "none";
	return "short";
}

function resolveToolSource(toolInfo?: ToolInfo): string | undefined {
	if (!toolInfo?.sourceInfo) return undefined;
	const p = toolInfo.sourceInfo.path;
	if (!p) return toolInfo.sourceInfo.source;
	if (p.startsWith("<inline:")) return p.slice(8, -1);
	const slash = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
	return (slash >= 0 ? p.slice(slash + 1) : p).slice(0, 64);
}

/** Fast, base64-safe hash & char-length measurement for a single provider message without copying megabytes of images. */
function measureAndHashMessage(
	msg: unknown,
	msgIndex: number,
	breakpoints: RequestCacheBreakpoint[],
): { hash8: string; chars: number; blocksCount: number; role: string; images: number; hasCacheControl: boolean } {
	if (!msg || typeof msg !== "object") {
		const s = String(msg ?? "");
		return { hash8: sha256(s, 8), chars: s.length, blocksCount: 1, role: "unknown", images: 0, hasCacheControl: false };
	}
	const m = msg as Record<string, unknown>;
	const role = typeof m.role === "string" ? m.role : typeof m.type === "string" ? m.type : "unknown";
	const hasher = createHash("sha256");
	hasher.update(role);
	hasher.update("\0");
	let chars = role.length + 12;
	let images = 0;
	let hasCacheControl = false;

	const content = m.content;
	if (typeof content === "string") {
		hasher.update(content);
		chars += content.length;
		return { hash8: hasher.digest("hex").slice(0, 8), chars, blocksCount: 1, role, images, hasCacheControl };
	}

	if (Array.isArray(content)) {
		for (const block of content) {
			if (!block || typeof block !== "object") {
				const s = String(block ?? "");
				hasher.update(s);
				chars += s.length;
				continue;
			}
			const b = block as Record<string, unknown>;
			const bType = typeof b.type === "string" ? b.type : "block";
			hasher.update(bType);
			hasher.update(":");

			const cc = b.cache_control as Record<string, unknown> | undefined;
			if (cc && typeof cc === "object") {
				hasCacheControl = true;
				if (breakpoints.length < MAX_BREAKPOINTS) {
					breakpoints.push({
						target: "message",
						messageIndex: msgIndex,
						blockType: bType,
						...(typeof cc.ttl === "string" ? { ttl: cc.ttl } : {}),
					});
				}
			}

			// Fast-path base64 image handling so we never copy/stringify multi-MB base64 strings
			if (bType === "image" && b.source && typeof b.source === "object") {
				const src = b.source as Record<string, unknown>;
				if (typeof src.data === "string") {
					images++;
					const len = src.data.length;
					chars += len;
					hasher.update(`img:${len}:${src.data.slice(0, 48)}:${src.data.slice(-48)}`);
					continue;
				}
			}
			if (bType === "image_url" && b.image_url && typeof b.image_url === "object") {
				const url = (b.image_url as Record<string, unknown>).url;
				if (typeof url === "string" && url.startsWith("data:")) {
					images++;
					chars += url.length;
					hasher.update(`imgurl:${url.length}:${url.slice(0, 48)}:${url.slice(-48)}`);
					continue;
				}
			}

			if (bType === "text" && typeof b.text === "string") {
				hasher.update(b.text);
				chars += b.text.length;
			} else if (bType === "thinking" && typeof b.thinking === "string") {
				hasher.update(b.thinking);
				chars += b.thinking.length;
			} else if (bType === "tool_use") {
				const id = typeof b.id === "string" ? b.id : "";
				const name = typeof b.name === "string" ? b.name : "";
				const inputStr = b.input !== undefined ? JSON.stringify(b.input) : "";
				hasher.update(id);
				hasher.update(":");
				hasher.update(name);
				hasher.update(":");
				hasher.update(inputStr);
				chars += id.length + name.length + inputStr.length + 24;
			} else if (bType === "tool_result") {
				const id = typeof b.tool_use_id === "string" ? b.tool_use_id : "";
				const err = b.is_error ? "1" : "0";
				hasher.update(id);
				hasher.update(":");
				hasher.update(err);
				hasher.update(":");
				if (typeof b.content === "string") {
					hasher.update(b.content);
					chars += b.content.length;
				} else if (Array.isArray(b.content)) {
					for (const sub of b.content) {
						if (sub && typeof sub === "object" && (sub as Record<string, unknown>).type === "image") {
							const src = (sub as Record<string, unknown>).source as Record<string, unknown> | undefined;
							if (typeof src?.data === "string") {
								images++;
								chars += src.data.length;
								hasher.update(`timg:${src.data.length}:${src.data.slice(0, 32)}`);
								continue;
							}
						}
						const s = JSON.stringify(sub);
						hasher.update(s);
						chars += s.length;
					}
				}
				chars += id.length + 24;
			} else {
				const s = JSON.stringify(b);
				hasher.update(s);
				chars += s.length;
			}
			hasher.update("\0");
		}
		return { hash8: hasher.digest("hex").slice(0, 8), chars, blocksCount: content.length, role, images, hasCacheControl };
	}

	// OpenAI tool_calls / Responses item
	const raw = JSON.stringify(m);
	hasher.update(raw);
	chars = raw.length;
	return { hash8: hasher.digest("hex").slice(0, 8), chars, blocksCount: 1, role, images, hasCacheControl };
}

export interface PayloadSkeleton {
	logicalRequestBytes: number;
	logicalMessageCount: number;
	logicalToolsCount: number;
	logicalToolSchemaChars: number;
	systemPromptChars: number;
	imageCount: number;
	systemHash?: string;
	toolsHash?: string;
	prefixHash?: string;
	messageHashes: string[];
	tools: RequestToolSchemaSummary[];
	cacheBreakpoints: RequestCacheBreakpoint[];
	messageSkeleton: RequestMessageSkeleton[];
	skeletonTruncated?: number;
	systemPreview?: string;
	maxTokens?: number;
	structureKnown: boolean;
}

/** Extract bounded hash-only structural telemetry from a provider request payload in ms-level time. */
export function extractPayloadSkeleton(
	payload: unknown,
	api?: string,
	toolSourceMap?: ReadonlyMap<string, string>,
	synthetics?: readonly RequestSyntheticMessage[],
): PayloadSkeleton {
	const structureKnown = api === "anthropic-messages";
	const breakpoints: RequestCacheBreakpoint[] = [];
	const tools: RequestToolSchemaSummary[] = [];
	const messageHashes: string[] = [];
	const fullSkeleton: RequestMessageSkeleton[] = [];

	if (!payload || typeof payload !== "object") {
		return {
			logicalRequestBytes: 0,
			logicalMessageCount: 0,
			logicalToolsCount: 0,
			logicalToolSchemaChars: 0,
			systemPromptChars: 0,
			imageCount: 0,
			messageHashes,
			tools,
			cacheBreakpoints: breakpoints,
			messageSkeleton: fullSkeleton,
			structureKnown,
		};
	}

	const p = payload as Record<string, unknown>;
	const maxTokens = typeof p.max_tokens === "number" ? p.max_tokens
		: typeof p.max_completion_tokens === "number" ? p.max_completion_tokens
			: typeof p.max_output_tokens === "number" ? p.max_output_tokens
				: undefined;

	// 1. System prompt
	let systemPromptChars = 0;
	let systemHash: string | undefined;
	let systemPreview: string | undefined;
	const sysHasher = createHash("sha256");
	let hasSystem = false;
	const sysTexts: string[] = [];

	if (typeof p.system === "string") {
		hasSystem = true;
		systemPromptChars = p.system.length;
		sysHasher.update(p.system);
		sysTexts.push(p.system.slice(0, MAX_SYSTEM_PREVIEW));
	} else if (Array.isArray(p.system)) {
		hasSystem = p.system.length > 0;
		for (const blk of p.system) {
			if (!blk || typeof blk !== "object") continue;
			const b = blk as Record<string, unknown>;
			if (b.cache_control && typeof b.cache_control === "object" && breakpoints.length < MAX_BREAKPOINTS) {
				const cc = b.cache_control as Record<string, unknown>;
				breakpoints.push({
					target: "system",
					blockType: typeof b.type === "string" ? b.type : "text",
					...(typeof cc.ttl === "string" ? { ttl: cc.ttl } : {}),
				});
			}
			if (typeof b.text === "string") {
				systemPromptChars += b.text.length;
				sysHasher.update(b.text);
				if (sysTexts.length < 3) sysTexts.push(b.text.slice(0, MAX_SYSTEM_PREVIEW));
			} else {
				const s = JSON.stringify(b);
				systemPromptChars += s.length;
				sysHasher.update(s);
			}
		}
	} else if (typeof p.instructions === "string") {
		hasSystem = true;
		systemPromptChars = p.instructions.length;
		sysHasher.update(p.instructions);
		sysTexts.push(p.instructions.slice(0, MAX_SYSTEM_PREVIEW));
	}

	// 2. Tools
	let logicalToolSchemaChars = 0;
	let logicalToolsCount = 0;
	let toolsHash: string | undefined;
	if (Array.isArray(p.tools) && p.tools.length > 0) {
		logicalToolsCount = p.tools.length;
		const toolHasher = createHash("sha256");
		for (const rawTool of p.tools) {
			if (!rawTool || typeof rawTool !== "object") continue;
			const t = rawTool as Record<string, unknown>;
			const fn = t.function && typeof t.function === "object" ? t.function as Record<string, unknown> : undefined;
			const name = typeof t.name === "string" ? t.name : typeof fn?.name === "string" ? fn.name : "unknown";
			const serialized = JSON.stringify(rawTool);
			logicalToolSchemaChars += serialized.length;
			toolHasher.update(serialized);
			toolHasher.update("\0");
			if (t.cache_control && typeof t.cache_control === "object" && breakpoints.length < MAX_BREAKPOINTS) {
				const cc = t.cache_control as Record<string, unknown>;
				breakpoints.push({
					target: "tools",
					blockType: name,
					...(typeof cc.ttl === "string" ? { ttl: cc.ttl } : {}),
				});
			}
			if (tools.length < MAX_TOOL_LIST) {
				const src = toolSourceMap?.get(name);
				tools.push({ name: name.slice(0, 100), schemaChars: serialized.length, ...(src ? { source: src } : {}) });
			}
		}
		toolsHash = toolHasher.digest("hex").slice(0, 16);
	}

	// 3. Messages
	const rawMessages = Array.isArray(p.messages) ? p.messages : Array.isArray(p.input) ? p.input : [];
	let imageCount = 0;
	let messagesBytes = 0;
	const syntheticByIndex = new Map<number, string>();
	if (synthetics) {
		for (const syn of synthetics) syntheticByIndex.set(syn.index, syn.customType);
	}

	for (let i = 0; i < rawMessages.length; i++) {
		const rawMsg = rawMessages[i];
		// OpenAI Chat Completions puts system/developer prompt inside messages[]
		if (!hasSystem && rawMsg && typeof rawMsg === "object") {
			const role = (rawMsg as Record<string, unknown>).role;
			if (role === "system" || role === "developer") {
				const content = (rawMsg as Record<string, unknown>).content;
				const text = typeof content === "string" ? content : JSON.stringify(content ?? "");
				systemPromptChars += text.length;
				sysHasher.update(text);
				if (sysTexts.length < 3) sysTexts.push(text.slice(0, MAX_SYSTEM_PREVIEW));
			}
		}

		const info = measureAndHashMessage(rawMsg, i, breakpoints);
		imageCount += info.images;
		messagesBytes += info.chars;
		messageHashes.push(info.hash8);
		fullSkeleton.push({
			index: i,
			role: info.role.slice(0, 24),
			chars: info.chars,
			blocksCount: info.blocksCount,
			hash8: info.hash8,
			...(info.hasCacheControl ? { cacheControl: true } : {}),
			...(syntheticByIndex.has(i) ? { syntheticType: syntheticByIndex.get(i) } : {}),
		});
	}

	if (hasSystem || systemPromptChars > 0) {
		systemHash = sysHasher.digest("hex").slice(0, 16);
		if (sysTexts.length) {
			systemPreview = redactSecrets(sysTexts.join("\n")).slice(0, MAX_SYSTEM_PREVIEW);
		}
	}

	// Compact messageHashes to <= MAX_MESSAGE_HASHES (keep first 64 + last 192)
	const boundedHashes = messageHashes.length <= MAX_MESSAGE_HASHES
		? messageHashes
		: [...messageHashes.slice(0, 64), ...messageHashes.slice(-(MAX_MESSAGE_HASHES - 64))];

	// Compact skeleton to head + tail (<= 40 rows) to strictly cap per-record disk footprint
	let messageSkeleton = fullSkeleton;
	let skeletonTruncated: number | undefined;
	const maxSkeleton = MAX_SKELETON_HEAD + MAX_SKELETON_TAIL;
	if (fullSkeleton.length > maxSkeleton) {
		skeletonTruncated = fullSkeleton.length - maxSkeleton;
		messageSkeleton = [
			...fullSkeleton.slice(0, MAX_SKELETON_HEAD),
			...fullSkeleton.slice(-MAX_SKELETON_TAIL),
		];
	}

	// Prefix hash over system + tools + all historical messages before the newest turn message
	const prefixHasher = createHash("sha256");
	prefixHasher.update(systemHash ?? "");
	prefixHasher.update("|");
	prefixHasher.update(toolsHash ?? "");
	const prefixCount = Math.max(0, messageHashes.length - 1);
	for (let i = 0; i < prefixCount; i++) {
		prefixHasher.update("|");
		prefixHasher.update(messageHashes[i]);
	}
	const prefixHash = prefixHasher.digest("hex").slice(0, 16);

	return {
		logicalRequestBytes: systemPromptChars + logicalToolSchemaChars + messagesBytes,
		logicalMessageCount: rawMessages.length,
		logicalToolsCount,
		logicalToolSchemaChars,
		systemPromptChars,
		imageCount,
		systemHash,
		toolsHash,
		prefixHash,
		messageHashes: boundedHashes,
		tools,
		cacheBreakpoints: breakpoints,
		messageSkeleton,
		...(skeletonTruncated ? { skeletonTruncated } : {}),
		...(systemPreview ? { systemPreview } : {}),
		...(maxTokens !== undefined ? { maxTokens } : {}),
		structureKnown,
	};
}

/** Build a redacted, base64-stripped, size-capped preview of a raw provider payload (memory-only, opt-in). */
export function buildRedactedPayloadPreview(payload: unknown): unknown {
	const seen = new WeakSet<object>();
	const sanitize = (val: unknown, depth: number): unknown => {
		if (depth > 8) return "[depth-limit]";
		if (typeof val === "string") {
			if (val.startsWith("data:image/") && val.length > 128) return `[base64-image:${val.length}B]`;
			const red = redactSecrets(val);
			return red.length > 2000 ? `${red.slice(0, 2000)}…[+${red.length - 2000} chars]` : red;
		}
		if (!val || typeof val !== "object") return val;
		if (seen.has(val)) return "[circular]";
		seen.add(val);
		if (Array.isArray(val)) {
			const slice = val.slice(0, 40).map(item => sanitize(item, depth + 1));
			if (val.length > 40) slice.push(`[+${val.length - 40} items omitted]`);
			return slice;
		}
		const obj = val as Record<string, unknown>;
		if (obj.type === "base64" && typeof obj.data === "string") {
			return { ...obj, data: `[base64:${obj.data.length}B]` };
		}
		const out: Record<string, unknown> = {};
		let keys = 0;
		for (const [k, v] of Object.entries(obj)) {
			if (++keys > 40) { out._truncated = true; break; }
			if (/^(authorization|api[_-]?key|x-api-key|cookie|set-cookie|token|secret)$/i.test(k)) {
				out[k] = "[redacted]";
			} else {
				out[k] = sanitize(v, depth + 1);
			}
		}
		return out;
	};
	const preview = sanitize(payload, 0);
	try {
		const raw = JSON.stringify(preview);
		if (raw.length > MAX_PREVIEW_BYTES) {
			return { _truncatedPreview: true, bytes: raw.length, snippet: raw.slice(0, MAX_PREVIEW_BYTES) };
		}
	} catch {
		return { _truncatedPreview: true };
	}
	return preview;
}

function rawUsageOf(usage: unknown): { input: number; output: number; cacheRead: number; cacheWrite: number } {
	if (!usage || typeof usage !== "object") return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	const u = usage as Record<string, unknown>;
	return {
		input: typeof u.input === "number" && Number.isFinite(u.input) ? Math.max(0, u.input) : 0,
		output: typeof u.output === "number" && Number.isFinite(u.output) ? Math.max(0, u.output) : 0,
		cacheRead: typeof u.cacheRead === "number" && Number.isFinite(u.cacheRead) ? Math.max(0, u.cacheRead) : 0,
		cacheWrite: typeof u.cacheWrite === "number" && Number.isFinite(u.cacheWrite) ? Math.max(0, u.cacheWrite) : 0,
	};
}

function costOf(usage: unknown): number {
	if (!usage || typeof usage !== "object") return 0;
	const total = (usage as { cost?: { total?: unknown } }).cost?.total;
	return typeof total === "number" && Number.isFinite(total) ? Math.max(0, total) : 0;
}

function extractDiagnostics(msg: Record<string, unknown>): RequestSdkDiagnostic[] | undefined {
	const raw = msg.diagnostics;
	if (!Array.isArray(raw) || !raw.length) return undefined;
	const out: RequestSdkDiagnostic[] = [];
	for (const item of raw.slice(0, 8)) {
		if (!item || typeof item !== "object") continue;
		const rec = item as Record<string, unknown>;
		const type = typeof rec.type === "string" ? rec.type : "diagnostic";
		const errMsg = rec.error && typeof rec.error === "object" && typeof (rec.error as Record<string, unknown>).message === "string"
			? (rec.error as Record<string, unknown>).message as string
			: typeof rec.message === "string" ? rec.message : JSON.stringify(rec.details ?? {}).slice(0, 200);
		out.push({ type: type.slice(0, 80), message: describeError(errMsg).slice(0, 400) });
	}
	return out.length ? out : undefined;
}

interface OpenRecord {
	draft: TelemetryDraft;
	firstDeltaAt?: number;
	toolStartAt: Map<string, number>;
	warmTimer?: NodeJS.Timeout;
	warmUsage: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

interface ActorSlot {
	open?: OpenRecord;
	lastClosed?: OpenRecord;
	pendingRetryOf?: OpenRecord;
	pendingSynthetics?: RequestSyntheticMessage[];
	pendingPrefixReset: boolean;
	inAgentTurn: boolean;
}

/**
 * Passive, zero-tool Worker telemetry collector for Pi SDK v1.10.0.
 * Captures provider payload skeletons, HTTP attempts, delta TTFT, and stream/tool results
 * per actor without ever mutating requests or throwing into the SDK loop.
 */
export class RequestCollector {
	private localSeq = 0;
	private slots = new Map<string, ActorSlot>();
	private warmOpen?: OpenRecord;
	private pendingCacheWarmUntil = 0;
	private previews = new Map<number, unknown>();
	private previewOrder: number[] = [];
	private capturePreview: boolean;
	private now: () => number;

	constructor(private options: RequestCollectorOptions) {
		this.capturePreview = !!options.capturePayloadPreview;
		this.now = options.now ?? (() => Date.now());
	}

	setCapturePayloadPreview(enabled: boolean) {
		this.capturePreview = enabled;
		if (!enabled) {
			this.previews.clear();
			this.previewOrder = [];
		}
	}

	getPayloadPreview(localSeq: number): unknown | undefined {
		return this.previews.get(localSeq);
	}

	/** Link an SDK-level auto_retry_start to the most recently failed record on this actor. */
	noteAutoRetry(actorKey = "parent") {
		const slot = this.slot(actorKey);
		if (!slot.open && slot.lastClosed) {
			slot.pendingRetryOf = slot.lastClosed;
		}
	}

	private slot(actorKey: string): ActorSlot {
		let s = this.slots.get(actorKey);
		if (!s) {
			s = { pendingPrefixReset: false, inAgentTurn: false };
			this.slots.set(actorKey, s);
		}
		return s;
	}

	private storePreview(localSeq: number, payload: unknown) {
		if (!this.capturePreview) return;
		this.previews.set(localSeq, buildRedactedPayloadPreview(payload));
		this.previewOrder.push(localSeq);
		while (this.previewOrder.length > MAX_PREVIEW_RING) {
			const drop = this.previewOrder.shift();
			if (drop !== undefined) this.previews.delete(drop);
		}
	}

	private safeEmit(draft: TelemetryDraft) {
		try {
			this.options.emit(draft);
		} catch {
			/* Passive monitor must never throw into the agent loop. */
		}
	}

	private toolSourceMap(): Map<string, string> {
		const map = new Map<string, string>();
		try {
			const all = this.options.getAllTools?.() ?? [];
			for (const t of all) {
				const src = resolveToolSource(t);
				if (src) map.set(t.name, src);
			}
		} catch {
			/* Optional metadata; ignore if session not ready. */
		}
		return map;
	}

	private resolveTtlMs(model?: Model<Api>): number | undefined {
		if (!model) return undefined;
		try {
			return getPromptCacheTtlMs(model, undefined);
		} catch {
			return undefined;
		}
	}

	private isCacheWarmRequest(actorKey: string, maxTokens: number | undefined, slot: ActorSlot): boolean {
		if (actorKey !== "parent") return false;
		if (maxTokens !== 1) return false;
		if (this.pendingCacheWarmUntil >= this.now()) return true;
		// Idle cache warm while parent is not in an active agent turn
		return !slot.inAgentTurn;
	}

	private finalizeWarm(outcome: RequestAttempt["outcome"] = "ok") {
		const open = this.warmOpen;
		if (!open) return;
		this.warmOpen = undefined;
		if (open.warmTimer) { clearTimeout(open.warmTimer); open.warmTimer = undefined; }
		const endedAt = this.now();
		const lastAtt = open.draft.attempts.at(-1);
		if (lastAtt && lastAtt.outcome === "in_flight") lastAtt.outcome = outcome;
		const u = open.warmUsage;
		const promptTokens = u.input + u.cacheRead + u.cacheWrite;
		open.draft.endedAt = endedAt;
		open.draft.durationMs = Math.max(0, endedAt - open.draft.startedAt);
		open.draft.rawUsage = { ...u };
		open.draft.usage = { ...u, promptTokens, totalTokens: promptTokens + u.output };
		open.draft.stopReason = outcome === "ok" ? "stop" : outcome === "aborted" ? "aborted" : "error";
		this.safeEmit({ ...open.draft, attempts: open.draft.attempts.map(a => ({ ...a })) });
	}

	private handleContext(actorKey: string, messages: readonly unknown[]) {
		const slot = this.slot(actorKey);
		const synthetics: RequestSyntheticMessage[] = [];
		for (let i = 0; i < messages.length; i++) {
			const m = messages[i];
			if (!m || typeof m !== "object") continue;
			const rec = m as Record<string, unknown>;
			if (rec.role === "custom" && typeof rec.customType === "string") {
				const contentStr = typeof rec.content === "string" ? rec.content : JSON.stringify(rec.content ?? "");
				synthetics.push({
					customType: rec.customType.slice(0, 80),
					index: i,
					isTail: i === messages.length - 1,
					chars: contentStr.length,
				});
				if (synthetics.length >= MAX_SYNTHETICS) break;
			}
		}
		slot.pendingSynthetics = synthetics.length ? synthetics : undefined;
	}

	private handleBeforeRequest(
		actorKey: string,
		actor: RequestActor,
		payload: unknown,
		meta: {
			model?: Model<Api>;
			thinkingLevel?: string;
			subagent?: SubagentActorMeta;
			skipIfGateAborted?: boolean;
		},
	) {
		if (meta.skipIfGateAborted && this.options.isAbortedByGate?.()) return;
		const now = this.now();
		const slot = this.slot(actorKey);
		const api = meta.model?.api;
		const skeleton = extractPayloadSkeleton(payload, api, this.toolSourceMap(), slot.pendingSynthetics);

		// Separate cache-warming replays into their own slot so they never collide with parent turns
		if (this.isCacheWarmRequest(actorKey, skeleton.maxTokens, slot)) {
			this.pendingCacheWarmUntil = 0;
			if (this.warmOpen) this.finalizeWarm("orphaned");
			const localSeq = ++this.localSeq;
			this.storePreview(localSeq, payload);
			const draft: TelemetryDraft = {
				localSeq,
				source: "hook",
				actor: "cache-warm",
				actorKey: "parent",
				startedAt: now,
				provider: meta.model?.provider,
				api,
				model: meta.model?.id,
				thinkingLevel: meta.thinkingLevel,
				cacheRetention: currentCacheRetention(),
				ttlMs: this.resolveTtlMs(meta.model),
				wireMode: classifyWireMode(api, meta.model?.baseUrl),
				structureKnown: skeleton.structureKnown,
				logicalRequestBytes: skeleton.logicalRequestBytes,
				logicalMessageCount: skeleton.logicalMessageCount,
				logicalToolsCount: skeleton.logicalToolsCount,
				logicalToolSchemaChars: skeleton.logicalToolSchemaChars,
				systemPromptChars: skeleton.systemPromptChars,
				imageCount: skeleton.imageCount,
				systemHash: skeleton.systemHash,
				toolsHash: skeleton.toolsHash,
				prefixHash: skeleton.prefixHash,
				usageSource: api === "anthropic-messages" ? "anthropic" : api?.startsWith("openai") ? "openai" : "unknown",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, promptTokens: 0, totalTokens: 0 },
				attempts: [{ attempt: 1, startedAt: now, outcome: "in_flight" }],
				hasPayloadPreview: this.capturePreview || undefined,
				note: "Prompt cache warm replay (max_tokens=1)",
			};
			const warmTimer = setTimeout(() => this.finalizeWarm("ok"), WARM_IDLE_FINALIZE_MS);
			warmTimer.unref();
			this.warmOpen = {
				draft,
				toolStartAt: new Map(),
				warmTimer,
				warmUsage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			};
			return;
		}

		// Link SDK-level auto_retry_start back onto the failed logical record
		if (!slot.open && slot.pendingRetryOf) {
			slot.open = slot.pendingRetryOf;
			slot.pendingRetryOf = undefined;
			slot.open.firstDeltaAt = undefined;
			slot.open.draft.endedAt = undefined;
			slot.open.draft.stopReason = undefined;
			slot.open.draft.errorMessage = undefined;
		}

		// Multi-attempt retry / strict-tools fallback within the same logical turn
		if (slot.open) {
			const open = slot.open;
			const prevAtt = open.draft.attempts.at(-1);
			if (prevAtt && prevAtt.outcome === "in_flight") {
				prevAtt.outcome = prevAtt.httpStatus && prevAtt.httpStatus >= 400 ? "http_error" : "stream_error";
			}
			open.draft.attempts.push({ attempt: open.draft.attempts.length + 1, startedAt: now, outcome: "in_flight" });
			// Refresh structural fields in case retry stripped strict tools or mutated request
			Object.assign(open.draft, {
				logicalRequestBytes: skeleton.logicalRequestBytes,
				logicalMessageCount: skeleton.logicalMessageCount,
				logicalToolsCount: skeleton.logicalToolsCount,
				logicalToolSchemaChars: skeleton.logicalToolSchemaChars,
				toolsHash: skeleton.toolsHash,
				tools: skeleton.tools,
				cacheBreakpoints: skeleton.cacheBreakpoints,
			});
			if (open.draft.localSeq !== undefined) this.storePreview(open.draft.localSeq, payload);
			this.safeEmit({ ...open.draft, attempts: open.draft.attempts.map(a => ({ ...a })) });
			return;
		}

		const localSeq = ++this.localSeq;
		this.storePreview(localSeq, payload);
		const synthetics = slot.pendingSynthetics;
		slot.pendingSynthetics = undefined;
		const prefixReset = slot.pendingPrefixReset || undefined;
		slot.pendingPrefixReset = false;

		const draft: TelemetryDraft = {
			localSeq,
			source: "hook",
			actor,
			actorKey,
			...(meta.subagent ? {
				agentId: meta.subagent.agentId,
				agentName: meta.subagent.agentName,
				...(meta.subagent.role ? { role: meta.subagent.role } : {}),
				...(meta.subagent.worktree ? { worktree: true } : {}),
				...(meta.subagent.parentToolCallId ? { parentToolCallId: meta.subagent.parentToolCallId } : {}),
			} : {}),
			startedAt: now,
			provider: meta.model?.provider,
			api,
			model: meta.model?.id,
			thinkingLevel: meta.thinkingLevel,
			cacheRetention: currentCacheRetention(),
			ttlMs: this.resolveTtlMs(meta.model),
			wireMode: classifyWireMode(api, meta.model?.baseUrl),
			structureKnown: skeleton.structureKnown,
			logicalRequestBytes: skeleton.logicalRequestBytes,
			logicalMessageCount: skeleton.logicalMessageCount,
			logicalToolsCount: skeleton.logicalToolsCount,
			logicalToolSchemaChars: skeleton.logicalToolSchemaChars,
			systemPromptChars: skeleton.systemPromptChars,
			imageCount: skeleton.imageCount,
			systemHash: skeleton.systemHash,
			toolsHash: skeleton.toolsHash,
			prefixHash: skeleton.prefixHash,
			messageHashes: skeleton.messageHashes,
			...(prefixReset ? { prefixReset } : {}),
			usageSource: api === "anthropic-messages" ? "anthropic" : api?.startsWith("openai") ? "openai" : "unknown",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, promptTokens: 0, totalTokens: 0 },
			attempts: [{ attempt: 1, startedAt: now, outcome: "in_flight" }],
			tools: skeleton.tools,
			...(skeleton.cacheBreakpoints.length ? { cacheBreakpoints: skeleton.cacheBreakpoints } : {}),
			...(synthetics?.length ? { syntheticMessages: synthetics } : {}),
			...(skeleton.messageSkeleton.length ? { messageSkeleton: skeleton.messageSkeleton } : {}),
			...(skeleton.skeletonTruncated ? { skeletonTruncated: skeleton.skeletonTruncated } : {}),
			...(skeleton.systemPreview ? { systemPreview: skeleton.systemPreview } : {}),
			...(this.capturePreview ? { hasPayloadPreview: true } : {}),
		};

		slot.open = { draft, toolStartAt: new Map(), warmUsage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
		this.safeEmit({ ...draft, attempts: draft.attempts.map(a => ({ ...a })) });
	}

	private handleAfterResponse(actorKey: string, status: number, headers: Record<string, string>) {
		const now = this.now();
		// If a warm replay is open on parent and parent has no open real request (or warm is awaiting headers), attach there
		const slot = this.slot(actorKey);
		const target = (actorKey === "parent" && this.warmOpen && (!slot.open || !this.warmOpen.draft.attempts.at(-1)?.httpStatus))
			? this.warmOpen
			: slot.open;
		if (!target) return;

		const att = target.draft.attempts.at(-1);
		if (!att) return;
		att.httpStatus = status;
		att.headersMs = Math.max(0, now - att.startedAt);
		att.safeResponseHeaders = pickSafeHeaders(headers);
		if (status >= 400) {
			att.outcome = "http_error";
		}
		target.draft.headersMs = att.headersMs;

		if (target === this.warmOpen && status >= 400) {
			this.finalizeWarm("http_error");
		}
	}

	private handleStreamEvent(actorKey: string, api: string | undefined, data: unknown) {
		const now = this.now();
		const slot = this.slot(actorKey);

		// Handle warm replay stream events separately
		if (actorKey === "parent" && this.warmOpen && !slot.open) {
			const w = this.warmOpen;
			if (w.warmTimer) {
				clearTimeout(w.warmTimer);
				w.warmTimer = setTimeout(() => this.finalizeWarm("ok"), WARM_IDLE_FINALIZE_MS);
				w.warmTimer.unref();
			}
			if (data && typeof data === "object") {
				const d = data as Record<string, unknown>;
				// Anthropic usage in message_start / message_delta
				const msgUsage = (d.message as Record<string, unknown> | undefined)?.usage as Record<string, unknown> | undefined;
				const topUsage = d.usage as Record<string, unknown> | undefined;
				const u = msgUsage ?? topUsage;
				if (u && typeof u === "object") {
					if (typeof u.input_tokens === "number") w.warmUsage.input = u.input_tokens;
					if (typeof u.output_tokens === "number") w.warmUsage.output = u.output_tokens;
					if (typeof u.cache_read_input_tokens === "number") w.warmUsage.cacheRead = u.cache_read_input_tokens;
					if (typeof u.cache_creation_input_tokens === "number") w.warmUsage.cacheWrite = u.cache_creation_input_tokens;
					if (typeof u.prompt_tokens === "number") w.warmUsage.input = u.prompt_tokens;
					if (typeof u.completion_tokens === "number") w.warmUsage.output = u.completion_tokens;
				}
				if (d.type === "message_stop") {
					this.finalizeWarm("ok");
				}
			}
			return;
		}

		const open = slot.open;
		if (!open) return;
		const att = open.draft.attempts.at(-1);
		if (!att || att.ttftMs !== undefined) return;
		if (isContentOrThinkingDelta(data, api ?? open.draft.api)) {
			att.ttftMs = Math.max(0, now - att.startedAt);
			open.draft.ttftMs = att.ttftMs;
			open.firstDeltaAt = now;
		}
	}

	private handleMessageEnd(actorKey: string, message: unknown) {
		if (!message || typeof message !== "object") return;
		const msg = message as Record<string, unknown>;
		if (msg.role !== "assistant") return;

		const slot = this.slot(actorKey);
		const open = slot.open;
		if (!open) return;
		slot.open = undefined;
		slot.lastClosed = open;

		const now = this.now();
		const raw = rawUsageOf(msg.usage);
		const promptTokens = raw.input + raw.cacheRead + raw.cacheWrite;
		const stopReason = typeof msg.stopReason === "string" ? msg.stopReason : undefined;
		const errorMessage = typeof msg.errorMessage === "string" ? describeError(msg.errorMessage).slice(0, 400) : undefined;
		const provider = typeof msg.provider === "string" ? msg.provider : open.draft.provider;
		const model = typeof msg.model === "string" ? msg.model : open.draft.model;
		const responseModel = typeof msg.responseModel === "string" && msg.responseModel !== model ? msg.responseModel : undefined;
		const api = typeof msg.api === "string" ? msg.api : open.draft.api;
		const thinkingLevel = typeof msg.providerThinkingLevel === "string" ? msg.providerThinkingLevel : open.draft.thinkingLevel;

		const toolCalls: RequestToolCallSummary[] = [];
		if (Array.isArray(msg.content)) {
			for (const block of msg.content) {
				if (!block || typeof block !== "object") continue;
				const b = block as Record<string, unknown>;
				if (b.type === "toolCall" && typeof b.id === "string" && typeof b.name === "string") {
					toolCalls.push({ id: b.id, name: b.name });
				}
			}
		}

		const att = open.draft.attempts.at(-1);
		if (att && att.outcome === "in_flight") {
			att.outcome = stopReason === "aborted" ? "aborted"
				: stopReason === "error" ? ((att.httpStatus && att.httpStatus >= 400) ? "http_error" : "stream_error")
					: "ok";
			if (errorMessage) att.errorMessage = errorMessage;
		}

		const durationMs = Math.max(0, now - open.draft.startedAt);
		const genSeconds = Math.max(0.05, (now - (open.firstDeltaAt ?? open.draft.startedAt)) / 1000);
		const tokensPerSecond = raw.output > 0 ? Number((raw.output / genSeconds).toFixed(1)) : undefined;

		Object.assign(open.draft, {
			endedAt: now,
			durationMs,
			...(tokensPerSecond !== undefined ? { tokensPerSecond } : {}),
			provider,
			api,
			model,
			...(responseModel ? { responseModel } : {}),
			thinkingLevel,
			rawUsage: raw,
			usage: { ...raw, promptTokens, totalTokens: promptTokens + raw.output },
			cost: costOf(msg.usage),
			stopReason,
			...(errorMessage ? { errorMessage } : {}),
			...(toolCalls.length ? { toolCalls } : {}),
			...(extractDiagnostics(msg) ? { diagnostics: extractDiagnostics(msg) } : {}),
		});

		this.safeEmit({
			...open.draft,
			attempts: open.draft.attempts.map(a => ({ ...a })),
			...(open.draft.toolCalls ? { toolCalls: open.draft.toolCalls.map(t => ({ ...t })) } : {}),
		});
	}

	private handleToolStart(actorKey: string, toolCallId: string) {
		const slot = this.slots.get(actorKey);
		const target = slot?.lastClosed ?? slot?.open;
		if (target) target.toolStartAt.set(toolCallId, this.now());
	}

	private handleToolEnd(actorKey: string, toolCallId: string, isError: boolean, result: unknown) {
		const slot = this.slots.get(actorKey);
		const target = slot?.lastClosed;
		if (!target?.draft.toolCalls?.length) return;
		const tc = target.draft.toolCalls.find(t => t.id === toolCallId);
		if (!tc) return;
		const started = target.toolStartAt.get(toolCallId);
		if (started !== undefined) tc.durationMs = Math.max(0, this.now() - started);
		tc.isError = isError;
		if (isError && result && typeof result === "object") {
			const content = (result as { content?: unknown }).content;
			if (Array.isArray(content)) {
				const text = content
					.filter(p => p && typeof p === "object" && (p as { type?: unknown }).type === "text" && typeof (p as { text?: unknown }).text === "string")
					.map(p => (p as { text: string }).text)
					.join(" ")
					.trim();
				if (text) tc.errorPreview = describeError(text).slice(0, 200);
			}
		}
	}

	private handleTurnEnd(actorKey: string, hasToolResults: boolean) {
		const slot = this.slots.get(actorKey);
		if (!slot) return;
		// Re-emit finalized record with tool execution errors/durations when tools ran
		if (hasToolResults && slot.lastClosed?.draft.toolCalls?.length) {
			const d = slot.lastClosed.draft;
			this.safeEmit({
				...d,
				attempts: d.attempts.map(a => ({ ...a })),
				toolCalls: d.toolCalls!.map(t => ({ ...t })),
			});
		}
	}

	/** Sweep any open in-flight record on an actor as orphaned/aborted when a turn or session ends unexpectedly. */
	sweep(actorKey?: string, reason = "Request ended before completion") {
		if (!actorKey || actorKey === "parent") {
			if (this.warmOpen) this.finalizeWarm("orphaned");
		}
		const keys = actorKey ? [actorKey] : [...this.slots.keys()];
		const now = this.now();
		for (const key of keys) {
			const slot = this.slots.get(key);
			if (!slot?.open) continue;
			const open = slot.open;
			slot.open = undefined;
			const att = open.draft.attempts.at(-1);
			if (att && att.outcome === "in_flight") {
				att.outcome = "orphaned";
				att.errorMessage = reason;
			}
			open.draft.endedAt = now;
			open.draft.durationMs = Math.max(0, now - open.draft.startedAt);
			open.draft.stopReason = "aborted";
			open.draft.errorMessage = reason;
			this.safeEmit({ ...open.draft, attempts: open.draft.attempts.map(a => ({ ...a })) });
		}
	}

	/** Bind passive hooks on the parent chat session (MUST be registered AFTER FirstRequestGate). */
	readonly factory: ExtensionFactory = (pi: ExtensionAPI) => {
		const safe = <T extends unknown[]>(fn: (...args: T) => void) => (...args: T) => {
			try { fn(...args); }
			catch { /* Passive collector never throws. */ }
		};

		pi.on("agent_start", safe(() => { this.slot("parent").inAgentTurn = true; }));
		pi.on("agent_end", safe(() => {
			this.slot("parent").inAgentTurn = false;
			this.sweep("parent", "Agent run ended before provider response completed");
		}));
		pi.on("agent_settled", safe(() => {
			this.slot("parent").inAgentTurn = false;
			this.sweep("parent", "Session settled before provider response completed");
		}));
		pi.on("session_compact", safe(() => { this.slot("parent").pendingPrefixReset = true; }));
		pi.on("session_tree", safe(() => { this.slot("parent").pendingPrefixReset = true; }));
		pi.on("session_shutdown", safe(() => { this.sweep(undefined, "Session shut down mid-request"); }));
		pi.on("cache_warming_decision", safe((event) => {
			if (event.action === "warm") {
				this.pendingCacheWarmUntil = this.now() + 15_000;
			}
		}));
		pi.on("context", safe((event) => {
			this.handleContext("parent", event.messages);
		}));
		pi.on("before_provider_request", safe((event, ctx: ExtensionContext) => {
			const actor: RequestActor = this.options.isPlanMode?.() ? "parent-plan" : "parent-normal";
			this.handleBeforeRequest("parent", actor, event.payload, {
				model: ctx.model,
				thinkingLevel: pi.getThinkingLevel(),
				skipIfGateAborted: true,
			});
		}));
		pi.on("after_provider_response", safe((event) => {
			this.handleAfterResponse("parent", event.status, event.headers);
		}));
		pi.on("provider_stream_event", safe((event) => {
			this.handleStreamEvent("parent", event.api, event.data);
		}));
		pi.on("message_end", safe((event) => {
			this.handleMessageEnd("parent", event.message);
		}));
		pi.on("tool_execution_start", safe((event) => {
			this.handleToolStart("parent", event.toolCallId);
		}));
		pi.on("tool_execution_end", safe((event) => {
			this.handleToolEnd("parent", event.toolCallId, event.isError, event.result);
		}));
		pi.on("turn_end", safe((event) => {
			this.handleTurnEnd("parent", event.toolResults.length > 0);
		}));
	};

	/** Build a passive hook factory for a single isolated subagent session sharing this Worker. */
	subagentFactory(meta: SubagentActorMeta, isAborted?: () => boolean): ExtensionFactory {
		const actorKey = `subagent:${meta.agentId}`;
		return (pi: ExtensionAPI) => {
			const safe = <T extends unknown[]>(fn: (...args: T) => void) => (...args: T) => {
				try { fn(...args); }
				catch { /* Passive collector never throws. */ }
			};
			pi.on("agent_start", safe(() => { this.slot(actorKey).inAgentTurn = true; }));
			pi.on("agent_end", safe(() => {
				this.slot(actorKey).inAgentTurn = false;
				this.sweep(actorKey, "Subagent ended before provider response completed");
			}));
			pi.on("session_compact", safe(() => { this.slot(actorKey).pendingPrefixReset = true; }));
			pi.on("session_shutdown", safe(() => {
				this.sweep(actorKey, "Subagent shut down mid-request");
				this.slots.delete(actorKey);
			}));
			pi.on("context", safe((event) => { this.handleContext(actorKey, event.messages); }));
			pi.on("before_provider_request", safe((event, ctx: ExtensionContext) => {
				if (isAborted?.()) return;
				this.handleBeforeRequest(actorKey, "subagent", event.payload, {
					model: ctx.model,
					thinkingLevel: pi.getThinkingLevel(),
					subagent: meta,
				});
			}));
			pi.on("after_provider_response", safe((event) => {
				this.handleAfterResponse(actorKey, event.status, event.headers);
			}));
			pi.on("provider_stream_event", safe((event) => {
				this.handleStreamEvent(actorKey, event.api, event.data);
			}));
			pi.on("message_end", safe((event) => {
				this.handleMessageEnd(actorKey, event.message);
			}));
			pi.on("tool_execution_start", safe((event) => {
				this.handleToolStart(actorKey, event.toolCallId);
			}));
			pi.on("tool_execution_end", safe((event) => {
				this.handleToolEnd(actorKey, event.toolCallId, event.isError, event.result);
			}));
			pi.on("turn_end", safe((event) => {
				this.handleTurnEnd(actorKey, event.toolResults.length > 0);
			}));
		};
	}

	/**
	 * Direct provider-callback adapter for restricted assistants (Wiki / SSH / Playground).
	 * Does NOT register any Pi extension, keeping `assertRestricted()` (`extensions.length === 0`) intact.
	 */
	createRestrictedHooks(actor: "wiki" | "ssh" | "playground", model?: Model<Api>) {
		const actorKey = `assistant:${actor}`;
		return {
			onPayload: (payload: unknown, resolvedModel?: Model<Api>, thinkingLevel?: string) => {
				try {
					this.handleBeforeRequest(actorKey, actor, payload, {
						model: resolvedModel ?? model,
						thinkingLevel,
					});
				} catch { /* never throw */ }
			},
			onResponse: (status: number, headers: Record<string, string>) => {
				try { this.handleAfterResponse(actorKey, status, headers); }
				catch { /* never throw */ }
			},
			onStreamEvent: (data: unknown, api?: string) => {
				try { this.handleStreamEvent(actorKey, api ?? model?.api, data); }
				catch { /* never throw */ }
			},
			onMessageEnd: (message: unknown) => {
				try { this.handleMessageEnd(actorKey, message); }
				catch { /* never throw */ }
			},
			onToolStart: (toolCallId: string) => {
				try { this.handleToolStart(actorKey, toolCallId); }
				catch { /* never throw */ }
			},
			onToolEnd: (toolCallId: string, isError: boolean, result?: unknown) => {
				try { this.handleToolEnd(actorKey, toolCallId, isError, result); }
				catch { /* never throw */ }
			},
			onTurnEnd: (hasToolResults: boolean) => {
				try { this.handleTurnEnd(actorKey, hasToolResults); }
				catch { /* never throw */ }
			},
			onAutoRetry: () => {
				try { this.noteAutoRetry(actorKey); }
				catch { /* never throw */ }
			},
			sweep: (reason?: string) => {
				try { this.sweep(actorKey, reason); }
				catch { /* never throw */ }
			},
		};
	}
}
