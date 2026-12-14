import { toolArguments, type ToolMatch } from "./tool-results.js";
import type { UiFileResult, UiMessage, UiToolCallBlock, UiToolDetails } from "../../server/protocol.js";

export interface ChangeLine {
	marker: "+" | "-" | " ";
	oldLine?: number;
	newLine?: number;
	text: string;
}

export interface ChangeHunk {
	line: number;
	functionName?: string;
	lines: ChangeLine[];
}

export interface EditWriteChange {
	path: string;
	kind: "edit" | "write";
	op?: UiFileResult["op"];
	unchanged?: boolean;
	sourcePath?: string;
	added: number;
	removed: number;
	firstChangedLine: number;
	hunks: ChangeHunk[];
	error: boolean;
	errorText: string;
	output: string;
	empty: boolean;
	/** Replacement text preview from the tool arguments when OMP supplied
	 * no diff — covers done calls without details.diff and live calls whose
	 * arguments already streamed completely (issue #66). */
	fromArguments?: boolean;
	diffTruncated?: boolean;
}

const functionLine = /^\s*(?:(?:async\s+)?def\s+\w+|(?:export\s+)?(?:async\s+)?function\s+\w+|(?:public|private|protected)\s+\w+\s*\(|(?:async\s+)?\w+\s*\([^)]*\)\s*[:{])/;

/** 内联编辑卡片的 diff 预览上限：一次写入／重写可能几百行，默认只铺这些行，
 *  其余由「展开其余 N 行」补齐；完整 diff 仍在改动面板与文件预览里。 */
export const EDIT_WRITE_PREVIEW_LINES = 12;

/** 按行数截断 diff 预览。末尾的未改动上下文行一并截掉，否则 `foldDiff` 会把
 *  它渲染成一个能点的「后面 N 行」折叠行，看起来像文件到这里就结束了。 */
export function clampDiffPreview(lines: ChangeLine[], max = EDIT_WRITE_PREVIEW_LINES): ChangeLine[] {
	if (lines.length <= max) return lines;
	let end = max;
	while (end > 0 && lines[end - 1].marker === " ") end--;
	return lines.slice(0, end > 0 ? end : max);
}

/** Read one unified hunk for both native edits and Git Review. Keep the
 * usable prefix of a clipped patch without counting it as the whole diff. */
export function readUnifiedHunk(rows: readonly string[], index: number) {
	const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(rows[index]);
	if (!header) return;
	let oldLine = Number(header[1]), newLine = Number(header[3]);
	let before = Number(header[2] ?? 1), after = Number(header[4] ?? 1);
	const lines: ChangeLine[] = [];
	let truncated = false;
	for (index++; index < rows.length; index++) {
		const row = rows[index], marker = row[0];
		if (row.startsWith("\\ ") && row !== "\\ Preview truncated") continue;
		if (marker !== "+" && marker !== "-" && marker !== " ") break;
		if (marker !== "+" && !before || marker !== "-" && !after) { truncated = true; break; }
		const line: ChangeLine = { marker, text: row.slice(1) };
		if (marker !== "+") { line.oldLine = oldLine++; before--; }
		if (marker !== "-") { line.newLine = newLine++; after--; }
		lines.push(line);
	}
	return { lines, next: index, truncated: truncated || before !== 0 || after !== 0 };
}

/** Native edits can supply unified hunks or explicit per-row line numbers. */
export function parseEditDiff(diff: string, context = 2) {
	const segments: ChangeLine[][] = [[]];
	const rows = diff.split(/\r?\n/);
	let offset = 0, unified = false, truncated = false;
	for (let index = 0; index < rows.length; index++) {
		const raw = rows[index];
		if (raw === "\\ Preview truncated") { truncated = true; continue; }
		if (raw.startsWith("@@")) {
			unified = true;
			const hunk = readUnifiedHunk(rows, index);
			if (!hunk) { truncated = true; continue; }
			segments.push(hunk.lines);
			truncated ||= hunk.truncated;
			index = hunk.next - 1;
			continue;
		}
		if (unified) continue;
		if (/^\s*\.\.\.\s*$/.test(raw)) { if (segments.at(-1)?.length) segments.push([]); continue; }
		const match = /^([+\- ])\s*(\d+)[| ](.*)$/.exec(raw);
		if (!match) continue;
		const marker = match[1] as ChangeLine["marker"];
		const number = Number(match[2]);
		const text = match[3];
		if (marker === "+") {
			segments.at(-1)!.push({ marker, newLine: number, text });
			offset++;
		} else if (marker === "-") {
			segments.at(-1)!.push({ marker, oldLine: number, text });
			offset--;
		} else segments.at(-1)!.push({ marker, oldLine: number, newLine: number + offset, text });
	}
	const hunks = segments.flatMap((segment) => {
		const changed = segment.flatMap((line, index) => line.marker === " " ? [] : [index]);
		if (!changed.length) return [];
		const ranges: Array<{ first: number; last: number }> = [];
		for (const index of changed) {
			const previous = ranges.at(-1);
			if (previous && index - previous.last <= context * 2 + 1) previous.last = index;
			else ranges.push({ first: index, last: index });
		}
		return ranges.map(({ first, last }) => {
			const visible = segment.slice(Math.max(0, first - context), Math.min(segment.length, last + context + 1));
			const functionName = [...segment.slice(0, first)].reverse().find((line) => functionLine.test(line.text))?.text.trim();
			return { line: segment[first].newLine ?? segment[first].oldLine ?? 1, ...(functionName ? { functionName } : {}), lines: visible };
		});
	});
	return { hunks, truncated };
}

function excluded(details?: UiToolDetails) {
	return details?.skipped || details?.touchesNoFiles || details?.cancelled || details?.timedOut ||
		details?.proposal === "pending" || details?.proposal === "discarded";
}

/** OMP may return one result for a patch that succeeded only on some paths.
 * Honor the enclosing result before projecting the individual files. */
export function perFileResults(result: UiMessage): UiMessage[] {
	const details = result.details as UiToolDetails | undefined;
	if (excluded(details)) return [];
	const files = details?.perFileResults;
	if (!Array.isArray(files) || !files.length) return [result];
	return files.map(file => ({
		...result, details: file, isError: file.isError === true,
		content: typeof file.errorText === "string" ? [{ type: "text", text: file.errorText }] : result.content,
	}));
}

export function nonFilePath(path: string) {
	return /^(?:proc|agent|reply|out|message|msg|peer|irc|job|bg):\/\//i.test(path);
}

function filePath(details: UiToolDetails | undefined, args: Record<string, unknown>) {
	const value = details?.path ?? args.path ?? args.file_path;
	return typeof value === "string" && value.trim() ? value : "";
}

/** A path on a generic tool result (e.g. read) is not evidence of an edit.
 * Only projected per-file results can report changes for those tools. */
export function* fileOutcomes(call: UiToolCallBlock, result: UiMessage) {
	if (call.name === "reject" || result.toolName && result.toolName !== call.name) return;
	const details = result.details as UiToolDetails | undefined;
	const batch = details?.perFileResults;
	if (!batch?.length && !["edit", "write", "apply_patch"].includes(call.name)) return;
	for (const item of perFileResults(result)) {
		const file = item.details as UiToolDetails | undefined;
		if (file?.unchanged) continue;
		const path = file?.path || (!batch?.length && filePath(file, toolArguments(call.argumentsText)));
		if (typeof path !== "string" || !path.trim() || nonFilePath(path)) continue;
		// Session artifacts stay inspectable in the tool transcript, outside project Review.
		if (path.startsWith("local://") && (!file?.sourcePath || file.sourcePath.startsWith("local://"))) continue;
		yield { path, result: item, error: !!item.isError || !!file?.isError };
	}
}

export function editWriteChange(block: UiToolCallBlock, result?: UiMessage, context = 2): EditWriteChange | null {
	const details = result?.details as UiToolDetails | undefined;
	if (excluded(details) || block.name === "reject") return null;
	if (!["edit", "write", "apply_patch"].includes(block.name) && !details?.path) return null;
	const args = details?.path && details.diff && !result?.isError && !details.isError ? {} : toolArguments(block.argumentsText);
	const path = filePath(details, args);
	if (nonFilePath(path)) return null;
	const error = !!result?.isError || !!details?.isError;
	const output = error && result ? result.content.filter((part) => part.type === "text").map((part) => (part as { text: string }).text).join("\n") : "";
	const operation = { op: details?.op, sourcePath: details?.sourcePath, unchanged: details?.unchanged };
	if (block.name === "write" && !details?.diff) {
		const content = typeof args.content === "string" ? args.content : "";
		// The input pane already shows the replacement. Do not allocate
		// a second, fictitious all-added diff for a raw write.
		let length = content && !content.endsWith("\n") ? 1 : 0;
		for (let i = 0; i < content.length; i++) if (content[i] === "\n") length++;
		return { ...operation, path, kind: "write", fromArguments: true, diffTruncated: !!details?.diffTruncated || !!block.argumentsTruncated,
			added: error ? 0 : length, removed: 0, firstChangedLine: 1, hunks: [], error, errorText: output, output, empty: !content };
	}
	const diff = !error && typeof details?.diff === "string" ? details.diff : !result && typeof args.previewDiff === "string" ? args.previewDiff : "";
	const parsed = parseEditDiff(diff, context);
	let hunks = parsed.hunks;
	let fromArguments = false;
	// Issue #66: don't require a result — a live edit whose arguments already
	// streamed can preview the planned change instead of a misleading
	// "no diff" placeholder.
	if (!error && !details?.unchanged && !diff && !details?.diffTruncated && hunks.length === 0 && block.name === "edit") {
		const edits = Array.isArray(args.edits) ? args.edits : [args];
		hunks = edits.flatMap((edit) => {
			if (!edit || typeof edit !== "object") return [];
			const { oldText, newText } = edit as { oldText?: unknown; newText?: unknown };
			if (typeof oldText !== "string" || typeof newText !== "string" || oldText === newText) return [];
			const oldLines = oldText ? oldText.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
			const newLines = newText ? newText.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
			let prefix = 0;
			while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
			let suffix = 0;
			while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix && oldLines[oldLines.length - suffix - 1] === newLines[newLines.length - suffix - 1]) suffix++;
			const contextBefore = oldLines.slice(Math.max(0, prefix - context), prefix).map((text) => ({ marker: " " as const, text }));
			const contextAfter = oldLines.slice(oldLines.length - suffix, Math.min(oldLines.length, oldLines.length - suffix + context)).map((text) => ({ marker: " " as const, text }));
			return [{ line: 1, lines: [
				...contextBefore,
				...oldLines.slice(prefix, oldLines.length - suffix).map((text) => ({ marker: "-" as const, text })),
				...newLines.slice(prefix, newLines.length - suffix).map((text) => ({ marker: "+" as const, text })),
				...contextAfter,
			] }];
		});
		fromArguments = hunks.length > 0;
	}
	const lines = hunks.flatMap((hunk) => hunk.lines);
	if (error) {
		const edits = Array.isArray(args.edits) ? args.edits : [args];
		const oldTexts = edits.map((edit) => typeof edit === "object" && edit && "oldText" in edit && typeof edit.oldText === "string" ? edit.oldText : "").filter(Boolean);
		const missing = oldTexts.join("\n\n");
		return { ...operation, path, kind: "edit", added: 0, removed: 0, firstChangedLine: 1, hunks: missing ? [{ line: 1, lines: missing.replace(/\n$/, "").split("\n").map((text) => ({ marker: " ", text })) }] : [], error, errorText: details?.errorText ?? output, output, empty: !missing };
	}
	return { ...operation, path, kind: "edit", added: lines.filter((line) => line.marker === "+").length, removed: lines.filter((line) => line.marker === "-").length, firstChangedLine: typeof details?.firstChangedLine === "number" ? details.firstChangedLine : hunks[0]?.line ?? 1, hunks, error, errorText: "", output, empty: !hunks.length, fromArguments, diffTruncated: parsed.truncated || details?.diffTruncated === true || !!(fromArguments && block.argumentsTruncated) };
}

/** Replacement previews are useful while streaming but do not measure disk changes. */
export function hasLineCounts(change: EditWriteChange) {
	return !change.error && !change.unchanged && !change.fromArguments && !change.diffTruncated && !change.empty;
}

/** Keep the failure visible. A later confirmed edit to that same path in
 * this turn can be acknowledged without claiming the first attempt worked. */
export function retriedEditIds(results: ReadonlyMap<string, ToolMatch>): Set<string> {
	const failed = new Map<string, { key: string; index: number }[]>();
	const retried = new Set<string>();
	let currentTurn = -1;
	for (const [key, { call, result, turn, callIndex, resultIndex }] of results) {
		if (call.name !== "edit") continue;
		if (currentTurn !== turn) {
			currentTurn = turn;
			failed.clear();
		}
		for (const { path, error } of fileOutcomes(call, result)) {
			const attempts = failed.get(path) ?? [];
			if (error) {
				attempts.push({ key, index: resultIndex });
				failed.set(path, attempts);
			} else if (attempts.length) {
				// Parallel edits were already requested before a failure arrived.
				for (const attempt of attempts) if (attempt.index < callIndex) retried.add(attempt.key);
				failed.set(path, attempts.filter(attempt => attempt.index >= callIndex));
			}
		}
	}
	return retried;
}
