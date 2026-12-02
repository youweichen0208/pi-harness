const TECHNICAL_LINE = /^(?:[{[<]|const\s|let\s|var\s|function\s|import\s|export\s|return\s|if\s*\(|for\s*\(|while\s*\(|console\.|npm\s|pnpm\s|yarn\s|git\s|cd\s|ls\s|cat\s|grep\s|rg\s|sed\s|awk\s|curl\s|node\s|python\s|pip\s|bash\s|sh\s)/i;
const PATH_ONLY = /^(?:~|\.{0,2}\/|\/|[\w.-]+\/)[\w./\\-]+$/;

export function readableThinkingSummary(thinking: string): string | null {
	// A new line arrives token by token. Keep the latest readable line until
	// its successor is readable too, rather than removing/recreating the row.
	const lines = thinking.trim().split("\n");
	for (let i = lines.length - 1; i >= 0; i--) {
		const summary = lines[i].trim()
			.replace(/^(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/, "")
			.replace(/^`+|`+$/g, "")
			.trim();
		if (!summary || TECHNICAL_LINE.test(summary) || PATH_ONLY.test(summary)) continue;
		if (!/[\p{L}\p{N}]/u.test(summary)) continue;
		if (!/\s/u.test(summary) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(summary)) continue;
		return summary;
	}
	return null;
}
