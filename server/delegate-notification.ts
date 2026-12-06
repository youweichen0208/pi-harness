/** Compatibility projection for ACP extensions that inject notifications with
 * sendUserMessage rather than a native custom message. Never changes LLM input. */
export function parseDelegateNotification(text: string): { agent: string; runId: string; status: "failed" | "completed" } | undefined {
	if (!text.includes("This is an automated system notification, NOT a user message.")) return;
	const match = /^\[acp_delegate (FAILED ⚠️|completed)\] (?:\*\*)?([^\n*]+?)(?:\*\*)? \(runId `?(del_[a-zA-Z0-9_]+)`?, exit (?:\?|\d+)[^\n)]*\)/.exec(text);
	if (!match) return;
	return { agent: match[2], runId: match[3], status: match[1] === "completed" ? "completed" : "failed" };
}

/** Match delegate launches to terminal results consumed on this native branch. */
export function hasPendingDelegate(branch: readonly import("@earendil-works/pi-coding-agent").SessionEntry[]): boolean {
	const awaitingResult = new Set<string>();
	const running = new Set<string>();
	const notified = new Set<string>();
	for (const entry of branch) {
		if (entry.type !== "message") continue;
		const msg = entry.message;
		if (msg.role === "assistant") {
			if (msg.stopReason === "stop" || msg.stopReason === "toolUse") {
				for (const id of notified) running.delete(id);
				notified.clear();
			}
			for (const block of msg.content) if (block.type === "toolCall" && block.name === "acp_delegate") awaitingResult.add(block.id);
		} else if (msg.role === "toolResult" && msg.toolName === "acp_delegate" && awaitingResult.has(msg.toolCallId)) {
			const details = msg.details as { runId?: unknown; status?: unknown } | undefined;
			if (msg.isError || details?.status === "completed" || details?.status === "failed") {
				awaitingResult.delete(msg.toolCallId);
				continue;
			}
			const text = msg.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n");
			if (/^Delegate (?:completed|failed)[.!]?$/i.test(text.trim())) {
				awaitingResult.delete(msg.toolCallId);
				continue;
			}
			const ids = typeof details?.runId === "string" ? [details.runId] : text.match(/\bdel_[a-zA-Z0-9_]+\b/g);
			if (ids?.length) {
				awaitingResult.delete(msg.toolCallId);
				for (const id of ids) running.add(id);
			}
		} else if (msg.role === "user") {
			const text = typeof msg.content === "string" ? msg.content : msg.content.every(block => block.type === "text") ? msg.content.map(block => block.text).join("\n") : "";
			const notification = parseDelegateNotification(text);
			if (notification && running.has(notification.runId)) notified.add(notification.runId);
		}
	}
	return !!(awaitingResult.size || running.size);
}
