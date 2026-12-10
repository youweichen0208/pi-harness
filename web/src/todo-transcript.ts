import type { UiContentBlock, UiMessage } from "./types";

function requestedList(block: UiContentBlock): string | undefined {
	if (block.type !== "toolCall" || block.name !== "engineering_todo" || typeof block.argumentsText !== "string") return;
	try {
		const id = JSON.parse(block.argumentsText)?.taskId;
		return typeof id === "string" ? id : undefined;
	} catch { return; }
}

function completedList(result: UiMessage): string | undefined {
	if (result.isError || result.content.length !== 1) return;
	const [part] = result.content;
	if (part.type !== "text" || typeof part.text !== "string" || part.truncated) return;
	try {
		const list = JSON.parse(part.text);
		if (typeof list?.taskId === "string" && Array.isArray(list.items)) return list.taskId;
	} catch { /* Partial and legacy results keep their individual rows. */ }
}

export function groupTodoTranscript(messages: UiMessage[], running: boolean) {
	const results = new Map<string, string | undefined>();
	for (const message of messages) {
		if (message.role === "toolResult" && message.toolName === "engineering_todo" && message.toolCallId)
			results.set(message.toolCallId, completedList(message));
	}
	if (!results.size) return { messages, tailTaskId: undefined };
	const edits = new Map<UiContentBlock, UiContentBlock | null>();
	let anchor: UiContentBlock | undefined;
	let taskId: string | undefined;
	const lastUser = messages.findLastIndex(message => message.role === "user");
	for (const [index, message] of messages.entries()) {
		if (message.role === "toolResult") continue;
		if (message.role !== "assistant" || message.errorMessage || ["aborted", "error", "length"].includes(message.stopReason ?? "")) {
			taskId = undefined;
			continue;
		}
		for (const block of message.content) {
			if (block.type === "thinking") continue;
			if (block.type !== "toolCall" || block.name !== "engineering_todo" || typeof block.id !== "string") {
				taskId = undefined;
				continue;
			}
			const id = results.get(block.id);
			if (id && id === taskId && anchor) {
				edits.set(anchor, { ...block, groupedTodo: true });
				edits.set(block, null);
			} else if (taskId && running && index > lastUser && !results.has(block.id) && requestedList(block) === taskId) {
				// Until the result arrives the last confirmed list is still current.
				edits.set(block, null);
			} else {
				taskId = id;
				anchor = block;
			}
		}
	}
	const projected = edits.size ? messages.flatMap(message => {
		if (!message.content.some(block => edits.has(block))) return [message];
		const content = message.content.flatMap(block => edits.has(block) ? edits.get(block) ?? [] : block);
		return content.some(block => block.type !== "thinking") ? [{ ...message, content }] : [];
	}) : messages;
	return { messages: projected, tailTaskId: taskId };
}

export function projectLiveTodo(message: UiMessage | null, taskId?: string): UiMessage | null {
	if (!message || !taskId || message.role !== "assistant") return message;
	let consecutive = true;
	const content = message.content.filter(block => {
		if (block.type === "thinking") return true;
		if (consecutive && requestedList(block) === taskId) return false;
		consecutive = false;
		return true;
	});
	if (content.length === message.content.length) return message;
	return content.some(block => block.type !== "thinking") ? { ...message, content } : null;
}
