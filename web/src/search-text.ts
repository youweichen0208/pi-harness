import { matchToolResults } from "./tool-results.js";
import { thinkingText } from "./assistant-content.js";
import { KNOWLEDGE_TOOLS } from "./chat-transcript.js";

interface SearchTextBlock {
	id?: unknown;
	type: string;
	text?: unknown;
	thinking?: unknown;
	redacted?: unknown;
	displaySummary?: unknown;
	name?: unknown;
	argumentsText?: unknown;
	command?: unknown;
	output?: unknown;
}

export interface SearchMessage {
	id: string;
	role: string;
	toolCallId?: string;
	toolName?: string;
	content: SearchTextBlock[];
	errorMessage?: string;
}

/** Extract the searchable text of one message. */
export function messageSearchText(m: SearchMessage): string {
	// 单独的 toolResult 没有跳转目标，由 buildSearchHits 关联工具调用。
	if (m.role === "toolResult") return "";
	const parts: string[] = [];
	for (const b of m.content) {
		collectBlock(b, parts);
	}
	if (m.errorMessage) parts.push(m.errorMessage);
	return parts.join("\n");
}

function collectBlock(b: SearchTextBlock, out: string[]) {
	if (b.type !== "thinking" && typeof b.text === "string") {
		out.push(b.text);
		return;
	}
	switch (b.type) {
		case "thinking":
			if (thinkingText(b)) out.push(thinkingText(b));
			break;
		case "toolCall": {
			if (typeof b.name === "string" && KNOWLEDGE_TOOLS.has(b.name)) return;
			if (typeof b.name === "string") out.push(b.name);
			if (typeof b.argumentsText === "string") out.push(b.argumentsText);
			break;
		}
		case "bash":
			if (typeof b.command === "string") out.push(b.command);
			if (typeof b.output === "string") out.push(b.output);
			break;
	}
}

/** Case-insensitive occurrence count of `needle` in `haystack`. */
export function countOccurrences(haystack: string, needle: string): number {
	const n = needle.trim().toLowerCase();
	if (!n) return 0;
	const h = haystack.toLowerCase();
	let count = 0;
	let i = h.indexOf(n);
	while (i !== -1) {
		count++;
		i = h.indexOf(n, i + n.length);
	}
	return count;
}

export interface SearchHit {
	/** Owning message id — jump target ([data-msg-id]). */
	messageId: string;
	/** Occurrence ordinal within that message (0-based). */
	occurrence: number;
}

/**
 * Flatten all hits across messages into a navigation list:
 * one entry per occurrence, in conversation order.
 */
export function buildSearchHits(
	messages: readonly SearchMessage[],
	query: string,
): SearchHit[] {
	const q = query.trim().toLowerCase();
	if (!q) return [];
	const hits: SearchHit[] = [];
	// Only results with a rendered, inspectable call can be jump targets.
	const rendered = new Set<SearchMessage>();
	for (const { call, result } of matchToolResults(messages).values()) {
		if (!KNOWLEDGE_TOOLS.has(call.name)) rendered.add(result);
	}
	for (const m of messages) {
		const text = rendered.has(m)
			? m.content.map(b => b.type === "text" && typeof b.text === "string" ? b.text : "").join("")
			: messageSearchText(m);
		if (!text) continue;
		const c = countOccurrences(text, q);
		for (let i = 0; i < c; i++) hits.push({ messageId: m.id, occurrence: i });
	}
	return hits;
}
