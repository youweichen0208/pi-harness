export function searchArguments(raw?: string) {
	try {
		const args = JSON.parse(raw ?? "");
		if (typeof args?.query === "string" && Object.keys(args).every(key => key === "query" || key === "limit")
			&& (args.limit === undefined || typeof args.limit === "number")) return { query: args.query as string, limit: args.limit as number | undefined };
	} catch { /* Partial arguments use the regular raw view. */ }
}

/** Accept the SDK's complete result; unknown or partial output keeps its raw renderer. */
export function searchMatches(output: string) {
	if (output.trim() === "No matching tools found.") return [];
	const [header, ...lines] = output.trim().split(/\r?\n/);
	const count = /^Loaded (\d+) tools?\. They are available from your next call:$/.exec(header)?.[1];
	if (!count || Number(count) !== lines.length) return undefined;
	const tools: { name: string; description: string }[] = [];
	for (const line of lines) {
		const match = /^- ([^:\s]+):\s*(.*)$/.exec(line);
		if (!match) return undefined;
		tools.push({ name: match[1], description: match[2] });
	}
	return tools;
}
