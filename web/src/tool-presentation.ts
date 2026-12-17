import type { UiMessage, UiToolCallBlock, UiToolDetails } from "../../server/protocol.js";
import { editWriteChange, hasLineCounts, perFileResults } from "./edit-write-presentation.js";
import type { ChangedFile } from "./changes.js";

export function emptyToolResult(result?: UiMessage) {
	if (!result || result.isError) return false;
	if (result.content.some(part => part.type !== "text" || part.truncated)) return false;
	const text = result.content.map(part => part.type === "text" ? part.text : "").join("").trim();
	if (result.toolOutputUrl) return false;
	return !text || /^(?:No matching tools found|No matches found|No files found matching pattern)\.?$/i.test(text);
}

// OMP includes file headings, context and omission markers in grep output.
// Only old records without metadata need the file:line:content fallback.
export function grepSummary(result?: UiMessage) {
	if (!result || result.isError) return;
	const details = result.details as { matchCount?: number; truncated?: boolean } | undefined;
	let n = details?.matchCount;
	if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) {
		const text = result.content.map(part => part.type === "text" ? part.text : "").join("");
		const lines = text.split("\n").filter(Boolean);
		n = lines.filter(line => /^\S+?:\d+[:-]/.test(line)).length;
		if (!n && !/^\s*(?:No matches|没有匹配)/i.test(text)) return { key: "toolLineCount", n: lines.length } as const;
	}
	if (details?.truncated === true) return { key: "grepPartialMatches", n } as const;
	return { key: n === 1 ? "grepOneMatch" : "grepMatches", n } as const;
}

export function field(...values: unknown[]): string {
	return values.find((v): v is string => typeof v === "string" && !!v.trim()) ?? "";
}

function positive(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** OMP uses inline selectors. Keep a URI intact (a port is not a line)
 * and recognize older offset/limit records in the same place. */
export function readTarget(args: Record<string, unknown>) {
	const raw = field(args.path, args.file_path);
	if (/^[a-z][\w+.-]*:\/\//i.test(raw)) return { path: raw, external: true };
	const match = /(?::(?:raw:)?|#)L?(\d+)(?:([-+])L?(\d*))?((?:,\d+(?:[-+]\d*)?)*)$/.exec(raw);
	const path = (match ? raw.slice(0, match.index) : raw).replace(/:(?:raw|img)$/, "");
	const limit = positive(args.limit);
	const start = positive(match ? Number(match[1]) : args.offset ?? args.start_line ?? args.startLine) ?? (limit ? 1 : undefined);
	if (!start) return { path };
	const end = match?.[3] ? (match[2] === "+" ? start + Number(match[3]) - 1 : Number(match[3]))
		: positive(args.end_line ?? args.endLine) ?? (limit ? start + limit - 1 : undefined);
	const range = end && end > start ? "-" + end : match?.[2] === "-" && !match[3] ? "-" : "";
	return { path, start, lines: "#L" + start + range + (match?.[4] ?? "") };
}

export function readSkill(block: UiToolCallBlock, path: string) {
	if (block.skill) return block.skill;
	if (block.name !== "read") return;
	const match = /^skill:\/\/([^/]+)(?:\/SKILL\.md)?$|(?:^|[/\\])([^/\\]+)[/\\]SKILL\.md$/i.exec(path);
	if (match) return { name: match[1] || match[2], path };
}

export interface ToolFile extends ChangedFile {
	error?: string;
	preview?: boolean;
	unchanged?: boolean;
}

/** Include failed paths in the detail view, never in the turn summary. */
export function toolFiles(block: UiToolCallBlock, result?: UiMessage): ToolFile[] {
	const details = result?.details as UiToolDetails | undefined;
	if (details?.skipped) return [];
	if (!["edit", "apply_patch", "write", "ast_edit", "resolve"].includes(block.name) && !details?.perFileResults?.length) return [];
	return (result ? perFileResults(result) : [undefined]).flatMap(item => {
		const change = editWriteChange(block, item, Infinity);
		if (!change?.path) return [];
		return [{
			path: change.path, oldPath: change.sourcePath, op: change.op,
			added: change.added, removed: change.removed,
			counted: !!item && hasLineCounts(change),
			firstChangedLine: change.firstChangedLine,
			truncated: change.diffTruncated,
			preview: !item || change.fromArguments, unchanged: change.unchanged,
			unlocated: change.fromArguments && change.kind === "edit",
			lines: change.kind === "write" ? [] : change.hunks.flatMap(h => h.lines),
			error: change.error ? change.errorText : undefined,
		}];
	});
}

export function operation(file: ToolFile) {
	return file.op === "create" ? "Created" : file.op === "delete" ? "Deleted" : file.op === "move" ? "Moved" : "Edited";
}

export function durationText(ms: number) {
	return ms < 1000 ? Math.round(ms) + "ms" : Number((ms / 1000).toFixed(1)) + "s";
}
// Activity labels use the same language in both shells. Leave extension
// names intact until their arguments and outcomes have a known meaning.
type Verbs = readonly [idle: string, active: string, done: string];
const diagnose: Verbs = ["Diagnose", "Diagnosing", "Diagnosed"];
const edit: Verbs = ["Edit", "Editing", "Edited"];
const run: Verbs = ["Run", "Running", "Ran"];
const search: Verbs = ["Search", "Searching", "Searched"];
const steps: Verbs = ["Steps", "Updating steps", "Updated steps"];
const actions: Record<string, Verbs> = {
	read: ["Read", "Reading", "Analyzed"],
	task: ["Delegate", "Delegating", "Delegated"],
	bash: run, bash_task: run, python: run, eval: run, remote_command: run, remote_exec: run,
	grep: search, find: search, ast_grep: search, glob: search, search, web_search: search, mcp_search: search,
	todo: steps, todo_write: steps,
	embedded_browser: ["Browser", "Browsing", "Browsed"],
	desktop_window: ["Desktop", "Using desktop", "Used desktop"],
	edit, ast_edit: edit, write: ["Write", "Writing", "Wrote"],
	ls: ["List files", "Listing files", "Listed files"],
	diagnostics: diagnose, diagnose, lsp: ["Inspect code", "Inspecting code", "Inspected code"],
	debug: ["Debug", "Debugging", "Debugged"],
	fetch: ["Fetch", "Fetching", "Fetched"],
	read_url: ["Read page", "Reading page", "Read page"],
	ask: ["Ask", "Asking", "Asked"],
	propose: ["Propose plan", "Proposing plan", "Proposed plan"],
	goal: ["Update goal", "Updating goal", "Updated goal"],
	compress: ["Compress context", "Compressing context", "Compressed context"],
	wait: ["Wait", "Waiting", "Waited"],
	cancel: ["Cancel", "Cancelling", "Cancelled"],
};

export function toolAction(name: string, action: unknown, executing: boolean, success: boolean) {
	const verbs = name === "lsp" && (action === "diagnostics" || action === "diagnose")
		? diagnose : Object.hasOwn(actions, name) ? actions[name] : undefined;
	return verbs?.[success ? 2 : executing ? 1 : 0] ?? name;
}
