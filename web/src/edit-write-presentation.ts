import type { UiMessage, UiToolCallBlock } from "../../server/protocol.js";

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
	added: number;
	removed: number;
	firstChangedLine: number;
	hunks: ChangeHunk[];
	error: boolean;
	errorText: string;
	output: string;
	empty: boolean;
	/** Replacement text preview from the tool arguments when the SDK supplied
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

/** Native edits can supply unified hunks or explicit per-row line numbers. */
export function parseEditDiff(diff: string, context = 2): ChangeHunk[] {
	const segments: ChangeLine[][] = [[]];
	let offset = 0;
	let oldLine: number | undefined, newLine = 0;
	for (const raw of diff.replace(/\r\n/g, "\n").split("\n")) {
		const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
		if (header) {
			oldLine = Number(header[1]); newLine = Number(header[2]);
			if (segments.at(-1)?.length) segments.push([]);
			continue;
		}
		if (oldLine !== undefined) {
			const text = raw.slice(1);
			if (raw.startsWith("+")) segments.at(-1)!.push({ marker: "+", newLine: newLine++, text });
			else if (raw.startsWith("-")) segments.at(-1)!.push({ marker: "-", oldLine: oldLine++, text });
			else if (raw.startsWith(" ")) segments.at(-1)!.push({ marker: " ", oldLine: oldLine++, newLine: newLine++, text });
			continue;
		}
		if (/^\s*\.\.\.\s*$/.test(raw)) { if (segments.at(-1)?.length) segments.push([]); continue; }
		const match = /^([+\- ])\s*(\d+) (.*)$/.exec(raw);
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
	return segments.flatMap((segment) => {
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
}

export function editWriteChange(block: UiToolCallBlock, result?: UiMessage, context = 2): EditWriteChange | null {
	if (block.name !== "edit" && block.name !== "write" && block.name !== "apply_patch") return null;
	let args: Record<string, unknown> = {};
	try { args = JSON.parse(block.argumentsText ?? "{}"); } catch { /* streamed arguments may be incomplete */ }
	const details = result?.details as { path?: unknown; diff?: unknown; firstChangedLine?: unknown; diffTruncated?: boolean; errorText?: string } | undefined;
	const rawPath = details?.path ?? args.path ?? args.file_path;
	const path = typeof rawPath === "string" ? rawPath : "";
	const output = result?.content.filter((part) => part.type === "text").map((part) => (part as { text: string }).text).join("\n") ?? "";
	const error = !!result?.isError;
	if (block.name === "write") {
		const content = typeof args.content === "string" ? args.content : "";
		const lines = content ? content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
		return { path, kind: "write", added: error ? 0 : lines.length, removed: 0, firstChangedLine: 1, hunks: lines.length ? [{ line: 1, lines: lines.map((text, index) => ({ marker: "+", newLine: index + 1, text })) }] : [], error, errorText: error ? output : "", output, empty: !lines.length };
	}
	const diff = !error && typeof details?.diff === "string" ? details.diff : !result && typeof args.previewDiff === "string" ? args.previewDiff : "";
	let hunks = parseEditDiff(diff, context);
	let fromArguments = false;
	// Issue #66: don't require a result — a live edit whose arguments already
	// streamed can preview the planned change instead of a misleading
	// "no diff" placeholder.
	if (!error && hunks.length === 0) {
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
		return { path, kind: "edit", added: 0, removed: 0, firstChangedLine: 1, hunks: missing ? [{ line: 1, lines: missing.replace(/\n$/, "").split("\n").map((text) => ({ marker: " ", text })) }] : [], error, errorText: details?.errorText ?? output, output, empty: !missing };
	}
	return { path, kind: "edit", added: lines.filter((line) => line.marker === "+").length, removed: lines.filter((line) => line.marker === "-").length, firstChangedLine: typeof details?.firstChangedLine === "number" ? details.firstChangedLine : hunks[0]?.line ?? 1, hunks, error, errorText: "", output, empty: !hunks.length, fromArguments, diffTruncated: details?.diffTruncated === true };
}

export function changeLineCount(block: UiToolCallBlock, result?: UiMessage): { added: number; removed: number } | null {
	const change = editWriteChange(block, result);
	return change && !change.error && (change.added > 0 || change.removed > 0) ? { added: change.added, removed: change.removed } : null;
}

/** A later successful edit of the same file resolves earlier failed attempts. */
export function retriedEditIds(messages: UiMessage[], results: ReadonlyMap<string, UiMessage>): Set<string> {
	const failed = new Map<string, string[]>();
	const retried = new Set<string>();
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		for (const part of message.content) {
			if (part.type !== "toolCall" || (part as UiToolCallBlock).name !== "edit") continue;
			const call = part as UiToolCallBlock;
			const result = results.get(call.id);
			if (!result) continue;
			const path = editWriteChange(call, result)?.path;
			if (!path) continue;
			if (result.isError) failed.set(path, [...(failed.get(path) ?? []), call.id]);
			else { for (const id of failed.get(path) ?? []) retried.add(id); failed.delete(path); }
		}
	}
	return retried;
}
