/**
 * Rebuilds OMP native AssistantMessages from `set_event_filter({ messageUpdates: "delta" })`
 * frames so the host never pays O(N²) stdio serialization on long replies while
 * preserving exact native content blocks (including thinking, narration, images, and toolCalls).
 */
import { isRecord } from "./framing.js";

interface OpenStream {
	message: Record<string, unknown>;
	content: unknown[];
	toolBuffers: Map<number, string>;
}

const DEFAULT_KEY = "__default__";

function ensureBlock(content: unknown[], index: number, fallback: Record<string, unknown>): Record<string, unknown> {
	const existing = content[index];
	if (isRecord(existing)) return existing;
	const created = { ...fallback };
	content[index] = created;
	return created;
}

export class OmpDeltaAssembler {
	private streams = new Map<string, OpenStream>();

	clear(): void {
		this.streams.clear();
	}

	/** Apply one message_start / message_update / message_end frame and return the full native message object. */
	apply(type: "message_start" | "message_update" | "message_end", frame: Record<string, unknown>): unknown {
		const key = typeof frame.messageId === "string" && frame.messageId ? frame.messageId : DEFAULT_KEY;
		const raw = frame.message;

		if (type === "message_start") {
			if (isRecord(raw) && raw.role === "assistant") {
				const content = Array.isArray(raw.content) ? raw.content.map(b => isRecord(b) ? { ...b } : b) : [];
				const message = { ...raw, content };
				this.streams.set(key, { message, content, toolBuffers: new Map() });
				return message;
			}
			return raw;
		}

		if (type === "message_end") {
			this.streams.delete(key);
			return raw;
		}

		// message_update: if OMP sent a full message snapshot (e.g. messageUpdates="full"), keep it authoritative.
		if (isRecord(raw) && Array.isArray(raw.content)) {
			const content = raw.content.map(b => isRecord(b) ? { ...b } : b);
			const message = { ...raw, content };
			this.streams.set(key, { message, content, toolBuffers: new Map() });
			return message;
		}

		const event = frame.assistantMessageEvent;
		if (!isRecord(event) || typeof event.type !== "string") {
			return this.streams.get(key)?.message ?? raw;
		}

		let stream = this.streams.get(key);
		if (!stream) {
			const base: Record<string, unknown> = isRecord(raw) ? { ...raw } : { role: "assistant" };
			const content: unknown[] = [];
			base.content = content;
			stream = { message: base, content, toolBuffers: new Map() };
			this.streams.set(key, stream);
		}

		const idx = typeof event.contentIndex === "number" && Number.isInteger(event.contentIndex) && event.contentIndex >= 0
			? event.contentIndex
			: undefined;

		switch (event.type) {
			case "start": {
				if (isRecord(event.message)) {
					const content = Array.isArray(event.message.content) ? event.message.content.map(b => isRecord(b) ? { ...b } : b) : [];
					stream.content = content;
					stream.message = { ...event.message, content };
					stream.toolBuffers.clear();
				}
				break;
			}
			case "text_start": {
				if (idx !== undefined) {
					const opened = isRecord(event.block) ? { ...event.block, type: "text", text: "" } : { type: "text", text: "" };
					stream.content[idx] = opened;
				}
				break;
			}
			case "text_delta": {
				if (idx !== undefined && typeof event.delta === "string") {
					const target = ensureBlock(stream.content, idx, { type: "text", text: "" });
					target.text = (typeof target.text === "string" ? target.text : "") + event.delta;
				}
				break;
			}
			case "text_end": {
				if (idx !== undefined) {
					const prev = isRecord(stream.content[idx]) ? stream.content[idx] : {};
					const meta = isRecord(event.block) ? event.block : {};
					const text = typeof event.content === "string" ? event.content : (typeof prev.text === "string" ? prev.text : "");
					stream.content[idx] = { ...prev, ...meta, type: "text", text };
				}
				break;
			}
			case "thinking_start": {
				if (idx !== undefined) {
					const opened = isRecord(event.block) ? { ...event.block, type: "thinking", thinking: "" } : { type: "thinking", thinking: "" };
					stream.content[idx] = opened;
				}
				break;
			}
			case "thinking_delta": {
				if (idx !== undefined && typeof event.delta === "string") {
					const target = ensureBlock(stream.content, idx, { type: "thinking", thinking: "" });
					target.thinking = (typeof target.thinking === "string" ? target.thinking : "") + event.delta;
				}
				break;
			}
			case "thinking_end": {
				if (idx !== undefined) {
					const prev = isRecord(stream.content[idx]) ? stream.content[idx] : {};
					const meta = isRecord(event.block) ? event.block : {};
					const thinking = typeof event.content === "string" ? event.content : (typeof prev.thinking === "string" ? prev.thinking : "");
					stream.content[idx] = { ...prev, ...meta, type: "thinking", thinking, ended: true };
				}
				break;
			}
			case "image_end": {
				if (idx !== undefined && isRecord(event.content)) {
					stream.content[idx] = { ...event.content };
				}
				break;
			}
			case "toolcall_start": {
				if (idx !== undefined) {
					const opened = isRecord(event.block) ? { ...event.block, type: "toolCall" } : { type: "toolCall", id: "", name: "", arguments: {} };
					stream.content[idx] = opened;
					stream.toolBuffers.set(idx, "");
				}
				break;
			}
			case "toolcall_delta": {
				if (idx !== undefined && typeof event.delta === "string") {
					const target = ensureBlock(stream.content, idx, { type: "toolCall", id: "", name: "", arguments: {} });
					const buf = (stream.toolBuffers.get(idx) ?? "") + event.delta;
					stream.toolBuffers.set(idx, buf);
					target.partialJson = buf;
				}
				break;
			}
			case "toolcall_end": {
				if (idx !== undefined && isRecord(event.toolCall)) {
					stream.content[idx] = { ...event.toolCall };
					stream.toolBuffers.delete(idx);
				}
				break;
			}
			case "done": {
				if (isRecord(event.message)) {
					const content = Array.isArray(event.message.content) ? event.message.content.map(b => isRecord(b) ? { ...b } : b) : [];
					stream.content = content;
					stream.message = { ...event.message, content };
					stream.toolBuffers.clear();
				}
				break;
			}
			case "error": {
				if (isRecord(event.error)) {
					const content = Array.isArray(event.error.content) ? event.error.content.map(b => isRecord(b) ? { ...b } : b) : [];
					stream.content = content;
					stream.message = { ...event.error, content };
					stream.toolBuffers.clear();
				}
				break;
			}
		}

		// Compact any sparse holes before returning to the projector while keeping defined indices intact.
		return stream.message;
	}
}
