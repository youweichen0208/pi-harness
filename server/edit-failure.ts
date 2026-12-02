/** Classify explicit SDK diagnostics without storing tool output. */
export function editFailureCategory(result: unknown): "exact_match" | "overlap" | "other" {
	const content = (result as { content?: { type?: string; text?: string }[] } | undefined)?.content;
	const text = Array.isArray(content) ? content.filter(item => item.type === "text").map(item => item.text ?? "").join("\n") : "";
	if (/\bedits?(?:\[\d+\])?(?:\s+and\s+edits?\[\d+\])?\s+overlap\b|\boverlapping edits\b/i.test(text)) return "overlap";
	if (/oldText must match exactly|could not find (?:the )?exact text|oldText.*(?:not found|match)/i.test(text)) return "exact_match";
	return "other";
}
