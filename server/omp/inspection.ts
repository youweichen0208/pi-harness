import { stripVTControlCharacters } from "node:util";
import type { OmpSideTurn, OmpStreamSettings, UiMessage } from "../protocol.js";
import { isRecord } from "./framing.js";
import { projectMessageWithMap } from "./presentation.js";

// Wire v19.5.1 filters session events by an allowlist. Never let an optional
// presentation preference suppress ownership, decisions or settlement.
const mandatory = [
	"agent_start", "agent_end", "message_start", "message_update", "message_end",
	"tool_execution_start", "tool_execution_end", "auto_compaction_start", "auto_compaction_end",
	"manual_compaction_start", "manual_compaction_end", "auto_retry_start", "auto_retry_end",
	"retry_fallback_applied", "retry_fallback_succeeded", "model_changed", "config_warnings_changed",
	"advisor_cost_changed", "advisor_catchup_start", "advisor_catchup_end", "todo_auto_clear",
	"notice", "thinking_level_changed", "goal_updated", "queue_update",
];
export const optionalEvents = [
	"turn_start", "turn_end", "tool_execution_update", "tool_stream_update",
	"cache_warming_start", "cache_warming_end", "advisor_yielded", "ttsr_triggered", "todo_reminder", "irc_message",
];
export const defaultStream = (): OmpStreamSettings => ({ subagents: "events", messageUpdates: "delta", omitted: [] });

export function eventFilter(omitted: unknown) {
	if (!Array.isArray(omitted) || omitted.length > optionalEvents.length || omitted.some(e => !optionalEvents.includes(e))) {
		throw Error("Invalid optional OMP events");
	}
	if (omitted.includes("cache_warming_start") !== omitted.includes("cache_warming_end")) throw Error("Cache warming events must stay paired");
	return omitted.length ? [...mandatory, ...optionalEvents.filter(e => !omitted.includes(e))] : null;
}

// Use original positions, not a slice-relative index. New appends cannot move
// earlier pages. One large message is always returned whole to ensure progress.
export const INSPECTION_PAGE_BYTES = 2 * 1024 * 1024;
export const CHILD_PAGE_LENGTH = 50;
export function childTranscript(raw: unknown[], before = raw.length, offset = 0) {
	if (!Number.isSafeInteger(before) || before < 0 || before > raw.length) throw Error("Invalid transcript position");
	const messages: UiMessage[] = [];
	let bytes = 0, index = before;
	while (index && messages.length < CHILD_PAGE_LENGTH) {
		const projected = projectMessageWithMap(raw[index - 1], offset + index - 1, undefined, undefined, true)?.message;
		if (projected) {
			const size = Buffer.byteLength(JSON.stringify(projected));
			if (messages.length && bytes + size > INSPECTION_PAGE_BYTES) break;
			messages.push(projected);
			bytes += size;
		}
		index--;
	}
	return { messages: messages.reverse(), ...(index + offset ? { before: index + offset } : {}) };
}

// Completed BTW frames carry a sanitized draft. On history reload only the
// answer is persisted. Match the native last *closed* block, never auto-send.
function savedDraft(answer: string) {
	const last = answer.lastIndexOf("</inject>");
	const start = last < 0 ? -1 : answer.lastIndexOf("<inject>", last - 8);
	if (start < 0) return;
	const body = answer.slice(start + 8, answer.indexOf("</inject>", start + 8));
	return stripVTControlCharacters(body).trim() || undefined;
}

export function sideTurn(raw: Record<string, unknown>, draft?: unknown): OmpSideTurn {
	const question = typeof raw.question === "string" ? raw.question : "";
	const answer = typeof raw.answer === "string" ? raw.answer : "";
	const status = typeof raw.status === "string" ? raw.status : "";
	const inject = status === "complete" ? typeof draft === "string" ? draft : savedDraft(answer) : undefined;
	return {
		question, answer, status,
		...(typeof raw.createdAt === "number" ? { createdAt: raw.createdAt } : {}),
		...(typeof raw.error === "string" ? { error: raw.error } : {}),
		...(inject ? { inject } : {}),
	};
}

export function sideHistory(raw: unknown[], before?: string) {
	const topics = raw.filter(isRecord);
	const start = before === undefined ? 0 : topics.findIndex(t => t.id === before) + 1;
	if (before !== undefined && !start) throw Error("Side history changed. Refresh and try again.");
	const records: { id: string; turns: OmpSideTurn[] }[] = [];
	let bytes = 0;
	for (const topic of topics.slice(start, start + 20)) {
		if (typeof topic.id !== "string") throw Error("Invalid OMP side topic");
		const turns = [topic, ...(Array.isArray(topic.followUps) ? topic.followUps.filter(isRecord) : [])].map(t => sideTurn(t));
		const record = { id: topic.id, turns };
		const size = Buffer.byteLength(JSON.stringify(record));
		if (records.length && bytes + size > INSPECTION_PAGE_BYTES) break;
		records.push(record);
		bytes += size;
	}
	return { records, ...(start + records.length < topics.length ? { before: records.at(-1)!.id } : {}) };
}
