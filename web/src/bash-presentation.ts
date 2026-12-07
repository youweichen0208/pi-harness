import { splitCommandChain } from "./bash-steps.js";

/** Only trim search-result indentation, never whitespace in ordinary code output. */
export function compactSearchLine(line: string) {
	return line.replace(/^(\s*(?:[^:\s]+:)?\d+[:-])[ \t]+(?=\S)/, "$1 ");
}

/** Reuse grep's source line in the gutter instead of adding a second count. */
export function numberedOutputLine(raw: string, index: number, searchOutput: boolean | "mixed" = false): { number: string; text: string } {
	// A chained command can print dates, separators and other output before grep.
	// In that case only path:line: records identify their source unambiguously.
	const match = searchOutput === "mixed" ? /^([^:\s]+):(\d+):\s*(.*)$/.exec(raw)
		: searchOutput ? /^(?:([^:\s]+):)?(\d+):\s*(.*)$/.exec(raw) : null;
	return match
		? { number: match[2], text: match[1] ? `${match[1]}: ${match[3]}` : match[3] }
		: { number: String(index + 1), text: raw };
}

/** The SDK flattens stdout and stderr into one string, so this is a visual
 * hint for recognizable failures, not a claim about the original stream. */
export function isLikelyErrorLine(line: string): boolean {
	return /^(?:stderr\b|fatal:|error:|[\w.]*Error(?:\s*\[[^\]]+\])?:|[\w.]*Exception:|Traceback \(most recent call last\):|(?:code:\s*[\'\"])?ERR_[A-Z_]+\b|[^:\n]+:\s.*(?:No such file or directory|Permission denied|command not found|not found|cannot access|failed|error))/i.test(line.trim());
}

export function selectVisibleOutputLines(lines: string[], expanded: boolean): number[] {
	if (expanded || lines.length <= 8) return lines.map((_, index) => index);
	const visible = new Set<number>();
	for (let index = 0; index < Math.min(5, lines.length); index++) visible.add(index);
	for (let index = Math.max(0, lines.length - 3); index < lines.length; index++) visible.add(index);
	for (let index = 0; index < lines.length; index++) if (isLikelyErrorLine(lines[index])) visible.add(index);
	return [...visible].sort((a, b) => a - b);
}

/** Shorten the current user's home in display text only; copied commands stay exact. */
export function displayBashCommand(command: string, cwd: string): string {
	const home = /^\/(?:Users|home)\/[^/]+/.exec(cwd)?.[0];
	return home ? command.replaceAll(home, "~") : command;
}

export function searchOutputKind(argumentsText?: string): "standalone" | "mixed" | "none" {
	try {
		const command = (JSON.parse(argumentsText ?? "{}") as { command?: unknown }).command;
		if (typeof command !== "string" || !/(?:^|[;&|(\s])(?:grep|rg)\s+(?:-[\w-]*n[\w-]*\s+|--line-number\s+)/.test(command)) return "none";
		return /^\s*(?:grep|rg)\b/.test(command) && !/[;&|]/.test(command) ? "standalone" : "mixed";
	} catch { return "none"; }
}
export function isSearchCommand(argumentsText?: string): boolean { return searchOutputKind(argumentsText) !== "none"; }
export function differentCommandDirectory(argumentsText: string | undefined, cwd: string): string | null {
	try {
		const args = JSON.parse(argumentsText ?? "{}");
		const literal = typeof args.cwd === "string" ? args.cwd : typeof args.command === "string"
			? /^\s*cd\s+(?:"([^"$`]+)"|'([^']+)'|([^\s;&|$`]+))\s*&&/.exec(args.command)?.slice(1).find(Boolean) : undefined;
		if (!literal || /[$`*?]/.test(literal)) return null;
		const home = /^(\/(?:Users|home)\/[^/]+)/.exec(cwd)?.[1];
		const path = literal.startsWith("~/") && home ? home + literal.slice(1) : literal.startsWith("/") ? literal : `${cwd}/${literal}`;
		const parts: string[] = [];
		for (const part of path.split("/")) { if (part === "..") parts.pop(); else if (part && part !== ".") parts.push(part); }
		const normalized = "/" + parts.join("/");
		if (normalized === cwd.replace(/\/$/, "")) return null;
		return home && (normalized === home || normalized.startsWith(home + "/")) ? "~" + normalized.slice(home.length) : normalized;
	} catch { return null; }
}

/** Length of a literal working-directory prefix that can be omitted from a label. */
export function literalCdPrefixLength(command: string): number {
	const prefix = /^\s*cd\s+(?:"([^"$`\\]+)"|'([^']+)'|([^\s;&|$`\\*?(){}<>]+))\s*&&\s*/.exec(command);
	if (!prefix) return 0;
	const literal = prefix.slice(1).find(Boolean)!;
	if (/[$`*?\\]/.test(literal) || (prefix[1] || prefix[2]) && literal.startsWith("~") || literal === "-" || literal.startsWith("~") && !literal.startsWith("~/")) return 0;
	return prefix[0].length;
}

export function commandPresentation(command: string, cwd: string): { command: string; directory: string | null } {
	const length = literalCdPrefixLength(command);
	if (!length || !cwd.startsWith("/")) return { command: displayBashCommand(command, cwd), directory: null };
	return { command: displayBashCommand(command.slice(length), cwd), directory: differentCommandDirectory(JSON.stringify({ command }), cwd) };
}

/** Display only: fold simple setup prefixes, keeping the executable and its arguments visible. */
export function commandPreview(command: string, cwd: string): string {
	let preview = commandPresentation(command, cwd).command;
	// Quoted values may contain spaces or $PATH, but substitutions/control syntax stay visible.
	const assignment = String.raw`[A-Za-z_][A-Za-z0-9_]*=(?:"[^"\x60\n]*"|'[^'\n]*'|[^\s;&|<>\x60]+)`;
	const setup = new RegExp(`^(?:export\\s+)?(?:${assignment})(?:\\s+${assignment})*\\s*(?:&&|;)\\s*`);
	for (;;) {
		const prefix = setup.exec(preview);
		if (!prefix || /\$\(|`/.test(prefix[0])) break;
		const rest = preview.slice(prefix[0].length).trimStart();
		if (!rest) break;
		preview = commandPresentation(rest, cwd).command;
	}
	const inline = new RegExp(`^(?:${assignment}\\s+)+`).exec(preview);
	if (inline && !/\$\(|`/.test(inline[0])) {
		const rest = preview.slice(inline[0].length).trimStart();
		if (rest && !/^[;&|<>]/.test(rest)) preview = rest;
	}
	// GPT-style rows end-truncate: keep the whole first line and let CSS ellipsis
	// clip it. No mid-string «head…tail» and no «…/leaf» path folding here — the
	// leaf is only worth rescuing on short labels (commandReading, task steps).
	const lines = preview.split(/\r?\n/);
	const heredoc = /^\s*python(?:[23](?:\.\d+)?)?\s+-\s*<<(-?)\s*(?:'([A-Za-z_]\w*)'|"([A-Za-z_]\w*)"|([A-Za-z_]\w*))\s*$/.exec(lines[0]);
	if (heredoc) {
		const delimiter = heredoc[2] ?? heredoc[3] ?? heredoc[4];
		const end = lines.findIndex((line, index) => index > 0 && (heredoc[1] ? line.replace(/^\t+/, "") : line) === delimiter);
		const body = lines.slice(1, end < 0 ? undefined : end);
		const meaningful = body.map(line => line.trim()).filter(line => line && !/^(?:#|import\s|from\s+\S+\s+import\s)/.test(line));
		// File-edit scripts often start by binding a path and reading the same file.
		// Surface the operation first so it survives the row's end truncation.
		const path = /^\w+\s*=\s*(?:Path\(\s*)?(['"])([^'"]+)\1\s*\)?$/.exec(meaningful[0] ?? "");
		if (path && /^(?:\w+\s*=\s*)?(?:open\(.+\)\.read\(|\w+\.read_text\()/.test(meaningful[1] ?? "") && meaningful[2]) {
			return `${lines[0]} · ${meaningful[2]} · ${path[2]}`;
		}
		if (meaningful.length) return `${lines[0]} · ${meaningful[0]}`;
	}
	return commandSummaryLine(preview);
}

export function gitStatusLine(line: string): { status: string; path: string; kind: "added" | "modified" | "deleted" | "untracked" | "conflict" } | null {
	const match = /^([ MADRCUT?!]{2}) (.+)$/.exec(line);
	if (!match || !match[1].trim()) return null;
	const status = match[1].trim();
	const kind = status.includes("U") || status === "AA" || status === "DD" ? "conflict" : status === "??" ? "untracked" : status.includes("D") ? "deleted" : status.includes("A") ? "added" : "modified";
	return { status, path: match[2], kind };
}

/** Require every line to match short status; never label mixed command output as a file count. */
export function gitStatusSummary(command: string, lines: string[]) {
	if (!splitCommandChain(command).some((part) => /^git\s+status\b/.test(part)) || !lines.length) return null;
	const rows = lines.map(gitStatusLine);
	if (rows.some((row) => !row)) return null;
	return { files: rows.length, added: rows.filter((row) => row!.kind === "added" || row!.kind === "untracked").length, modified: rows.filter((row) => row!.kind === "modified").length, deleted: rows.filter((row) => row!.kind === "deleted").length, conflicts: rows.filter((row) => row!.kind === "conflict").length };
}

/** Hide only a trailing, unquoted stderr-to-null redirect in the summary.
 * Quoted literals, compound commands and executable text remain untouched. */
function commandSummaryLine(command: string): string {
	const first = command.split(/\r?\n/, 1)[0];
	const redirect = /\s+2>\s*\/dev\/null\s*$/.exec(first);
	if (!redirect) return first;
	const prefix = first.slice(0, redirect.index);
	// Be conservative around shell syntax: the full command remains authoritative.
	if (/['"`\\;&|<>$]/.test(prefix)) return first;
	return prefix;
}

/** Display-only shortening: retain the executable and path leaf, copy the original. */
export function compactCommandLabel(command: string): string {
	const label = commandSummaryLine(command).replace(/(?:[~.]?\/|[A-Za-z]:\\)(?:[\w.@-]+[\/\\]){2,}([\w.@-]+)/g, (match, leaf: string, offset: number, source: string) => `${match.startsWith("/") && offset > 0 && /[\w.@-]/.test(source[offset - 1]) ? "/" : ""}…/${leaf}`);
	return label.length > 80 ? `${label.slice(0, 28)}…${label.slice(-48)}` : label;
}

/** Git object reads are distinguished by their path, rather than a repeated ref. */
export function commandRecordLabel(command: string): string {
	const line = commandSummaryLine(command);
	const show = /^git\s+show\s+[^\s:'"`;$&|<>]+:([^\s'"`;$&|<>]+)$/.exec(line);
	return show ? show[1].split("/").at(-1)! : compactCommandLabel(command);
}

export function commandDuration(ms: number): string {
	return ms < 100 ? "<0.1s" : `${(ms / 1000).toFixed(1)}s`;
}

/** Whole-second spans for thinking and step labels: 45s, 1m 17s, 2h 5m. */
export function elapsedLabel(seconds: number): string {
	const total = Math.max(0, Math.round(seconds));
	if (total < 60) return `${total}s`;
	if (total < 3600) return `${Math.floor(total / 60)}m ${total % 60}s`;
	return `${Math.floor(total / 3600)}h ${Math.floor(total % 3600 / 60)}m`;
}

/** Restrict source-number accents to a search, optionally after cd and before head/tail. */
export function hasSearchSourceNumbers(command: string): boolean {
	const source = commandPresentation(command, "/").command;
	const unquoted = source.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, "ARG");
	return /^(?:rg|grep)\s+(?:(?:-[A-Za-z]*n[A-Za-z]*|--line-number)(?:\s|$))/.test(unquoted)
		&& !/[;&`\n]/.test(unquoted)
		&& unquoted.split("|").slice(1).every(part => /^\s*(?:head|tail)(?:\s+-\d+|\s+-n\s+\d+)?\s*$/.test(part));
}

export function searchSourceNumberParts(line: string): { prefix: string; number: string; rest: string } | null {
	const match = /^(.*?:)?(\d+:)(.*)$/.exec(line);
	return match ? { prefix: match[1] ?? "", number: match[2], rest: match[3] } : null;
}

/** Numbered grep in a pipeline labels input-log lines, not source-file locations. */
export function hasNumberedPipelineOutput(command: string): boolean {
	const source = commandPresentation(command, "/").command;
	if (/[\n`]|\$\(/.test(source)) return false;
	let quote = "";
	let escaped = false;
	const pipes: number[] = [];
	for (let i = 0; i < source.length; i++) {
		const char = source[i];
		if (escaped) { escaped = false; continue; }
		if (char === "\\" && quote !== "'") { escaped = true; continue; }
		if (quote) { if (char === quote) quote = ""; continue; }
		if (char === '"' || char === "'") { quote = char; continue; }
		if (char === ";" || char === "&" && source[i - 1] !== ">") return false;
		if (char === "|") {
			if (source[i + 1] === "|" || source[i - 1] === "|") return false;
			pipes.push(i);
		}
	}
	if (quote) return false;
	return pipes.some(index => hasSearchSourceNumbers(source.slice(index + 1).trim()));
}
