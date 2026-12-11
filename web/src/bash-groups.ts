import type { UiContentBlock, UiMessage } from "../../server/protocol.js";

import { cardStage } from "./trace-groups.js";

export const KNOWLEDGE_TOOLS = new Set(["knowledge_sources", "source_list", "source_search", "source_read", "knowledge_investigate", "knowledge_write", "source_report"]);

function groupKind(block: UiContentBlock): string | undefined {
	if (block.type === "toolCall" && typeof block.name === "string" && KNOWLEDGE_TOOLS.has(block.name)) return "knowledge";
	if (block.type === "toolCall" && block.name === "grep") return cardStage("grep");
	if (isProcessBlock(block)) return "process";
	if (block.type !== "toolCall" || typeof block.name !== "string") return undefined;
	if (block.name === "read" && !block.skill) return "read";
	if (block.name === "edit" || block.name === "write") return "edit";
	return cardStage(block.name, block.skill);
}

/** Tools rendered as rows of the shared process list (3a): commands and searches.
 * `bash_task` controls background commands and reads as a command row, not a generic card. */
export const PROCESS_TOOLS = new Set(["bash", "bash_task", "grep"]);

/** Thinking and process tool calls share one list; prose, edits and other tools end it. */
export function isProcessBlock(block: UiContentBlock): boolean {
	if (block.type === "thinking") return true;
	return block.type === "toolCall" && typeof block.name === "string" && PROCESS_TOOLS.has(block.name);
}

export interface ProcessGroups {
	/** Display copies: owners carry the merged rows, donors lose their leading rows. */
	projected: Map<string, UiMessage>;
	/** Fully absorbed message → owner. */
	owners: Map<string, string>;
	/** Tool call → source message. */
	sources: Map<string, string>;
	/** Owner still open for the next message. */
	owner?: string;
}

/** Fold one message into the groups (mutates `groups`). */
function step(groups: ProcessGroups, byId: Map<string, UiMessage>, message: UiMessage) {
	const { projected, owners, sources } = groups;
	for (const block of message.content) if (block.type === "toolCall" && typeof block.id === "string") sources.set(block.id, message.id);
	if (message.role === "toolResult") return;
	// Interrupted replies keep their own failure/truncation notice (#66, #143).
	const settled = message.role === "assistant" && !message.errorMessage && message.stopReason !== "aborted" && message.stopReason !== "error" && message.stopReason !== "length";
	const owner = groups.owner ? projected.get(groups.owner) ?? byId.get(groups.owner) : undefined;
	let lead = 0;
	const kind = owner?.content.at(-1) && groupKind(owner.content.at(-1)!);
	if (settled && kind) while (lead < message.content.length && groupKind(message.content[lead]) === kind) lead++;
	if (owner && lead > 0) {
		projected.set(owner.id, { ...owner, content: [...owner.content, ...message.content.slice(0, lead)] });
		if (lead === message.content.length) { owners.set(message.id, owner.id); return; }
		// Leading thinking/commands of a reply continue the list above its prose.
		projected.set(message.id, { ...message, content: message.content.slice(lead) });
	}
	const last = message.content.at(-1);
	groups.owner = settled && last && groupKind(last) ? message.id : undefined;
	byId.set(message.id, message);
}

/** Merge thinking, commands and searches across assistant messages and their
 * invisible results into one list per stretch between prose paragraphs.
 * Never cross user/text/read/edit/event boundaries, errors or the history fold boundary.
 * Source IDs remain anchors in MessageList, so navigation still reaches a group.
 */
export function groupBashMessages(messages: UiMessage[], start = 0, barriers = new Set<number>()): ProcessGroups {
	const groups: ProcessGroups = { projected: new Map(), owners: new Map(), sources: new Map() };
	const byId = new Map<string, UiMessage>();
	for (let i = start; i < messages.length; i++) {
		if (barriers.has(i)) groups.owner = undefined;
		step(groups, byId, messages[i]);
	}
	return groups;
}

/** Add the streaming message without re-projecting history, so settled owners keep identity. */
export function withStreamingMessage(groups: ProcessGroups, messages: UiMessage[], streaming: UiMessage | null | undefined): ProcessGroups {
	if (!streaming) return groups;
	// A live thought owns local expansion and elapsed-time state. Moving it into
	// a history Message remounts it when that history changes during streaming.
	// Defer projection until thinking ends; command/knowledge calls still merge.
	if (streaming.content.at(-1)?.type === "thinking") return groups;
	const next: ProcessGroups = { projected: new Map(groups.projected), owners: new Map(groups.owners), sources: new Map(groups.sources), owner: groups.owner };
	const owner = groups.owner ? messages.find(message => message.id === groups.owner) : undefined;
	step(next, new Map(owner ? [[owner.id, owner]] : []), streaming);
	return next;
}
