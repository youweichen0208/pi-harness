import { createHash } from "node:crypto";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { UserMessage } from "@earendil-works/pi-ai";
import { TOOL_TEXT_CONTINUE_PROMPT } from "./tool-text.js";

export function effectiveUserText(
	entry: SessionEntry,
	edits: Map<string, Extract<SessionEntry, { type: "context_edit" }>["replacement"]>,
) {
	if (entry.type !== "message" || entry.message.role !== "user" || edits.get(entry.id) === null) return;
	const content = edits.get(entry.id)?.content ?? entry.message.content;
	const text =
		typeof content === "string"
			? content
			: content.map((block) => (block.type === "text" ? block.text : "[image]")).join("\n");
	if (text !== TOOL_TEXT_CONTINUE_PROMPT) return text;
}

export function consumedBatch(branch: SessionEntry[]) {
	const edits = new Map(
		branch.flatMap((e) => (e.type === "context_edit" ? [[e.targetId, e.replacement] as const] : [])),
	);
	const revisions = new Map(branch.flatMap((e) => (e.type === "context_edit" ? [[e.targetId, e.id] as const] : [])));
	const batch: { id: string; text: string; message: UserMessage }[] = [];
	let boundary = false;
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type === "message" && entry.message.role === "assistant") {
			if (batch.length) break;
			boundary = true;
		}
		const text = effectiveUserText(entry, edits);
		if (text !== undefined && entry.type === "message" && entry.message.role === "user") {
			const effective = edits.get(entry.id)?.content ?? entry.message.content;
			const content =
				typeof effective === "string"
					? effective
					: effective.filter((block) => block.type === "text" || block.type === "image");
			batch.push({ id: entry.id, text, message: { role: "user", content, timestamp: entry.message.timestamp } });
		}
	}
	if (!batch.length) return;
	batch.reverse();
	return {
		key: createHash("sha256")
			.update(JSON.stringify(batch.map((b) => [b.id, revisions.get(b.id)])))
			.digest("hex"),
		owner: batch.at(-1)!.id,
		messages: batch.map((b) => b.message),
		text: batch.map((b) => b.text).join("\n"),
		continuation: boundary,
	};
}
