import type { UiFileResult, UiMessage, UiToolDetails } from "../../server/protocol.js";
import { isEmptyReply } from "./assistant-content.js";
import { hasLineCounts, readUnifiedHunk, type ChangeLine } from "./edit-write-presentation.js";
import { outputPath, startsTurn, turnEdits } from "./task-outputs.js";

export interface ChangedFile {
	path: string;
	oldPath?: string;
	op?: UiFileResult["op"];
	firstChangedLine?: number;
	added: number;
	removed: number;
	counted: boolean;
	lines: ChangeLine[];
	binary?: boolean;
	unlocated?: boolean;
	truncated?: boolean;
	toolIds?: string[];
}

/** The panel and transcript summaries share the same successful tool results. */
export function turnChanges(messages: readonly UiMessage[], cwd: string): ChangedFile[] {
	const files = new Map<string, ChangedFile & { toolIds: string[] }>();
	for (const { id, change } of turnEdits(messages)) {
		const path = outputPath(change.path, cwd);
		const oldPath = change.sourcePath && outputPath(change.sourcePath, cwd);
		let file = files.get(path);
		if (!file && oldPath && files.has(oldPath)) {
			file = files.get(oldPath)!;
			files.delete(oldPath);
			file.path = path;
		}
		if (!file) file = { path, added: 0, removed: 0, counted: true, lines: [], toolIds: [] };
		files.set(path, file);
		if (oldPath && oldPath !== path) file.oldPath ??= oldPath;
		if (change.op && (change.op !== "update" || !file.op)) file.op = change.op;
		file.firstChangedLine ??= change.firstChangedLine;
		// An incomplete earlier or later edit also makes the file total unknown.
		file.counted &&= hasLineCounts(change);
		if (hasLineCounts(change)) {
			file.added += change.added;
			file.removed += change.removed;
		}
		// A raw write replaces a file, its input cannot serve as a diff.
		if (change.kind !== "write") for (const hunk of change.hunks) for (const line of hunk.lines) file.lines.push(line);
		if (file.toolIds.at(-1) !== id) file.toolIds.push(id);
		file.unlocated ||= !!change.fromArguments && change.kind === "edit";
		file.truncated ||= !!change.diffTruncated;
	}
	return [...files.values()];
}

function pathName(value: string, stripPrefix = true): string {
	let path = value.replace(/\t.*$/, "");
	if (path.startsWith('"')) try { path = JSON.parse(path); } catch { /* Preserve malformed metadata as text. */ }
	return stripPrefix ? path.replace(/^[ab]\//, "") : path;
}

/** Parse Git patches without treating header-looking source lines as metadata. */
export function parseUnifiedDiff(text: string): ChangedFile[] {
	const files: ChangedFile[] = [];
	let file: ChangedFile | undefined;
	const rows = text.split(/\r?\n/);
	for (let index = 0; index < rows.length; index++) {
		const raw = rows[index];
		if (raw.startsWith("diff --git ")) {
			file = { path: "", added: 0, removed: 0, counted: true, lines: [] };
			files.push(file);
			const match = /^diff --git ("(?:[^"\\]|\\.)*"|a\/.*?) ("(?:[^"\\]|\\.)*"|b\/.*)$/.exec(raw);
			if (match) { file.oldPath = pathName(match[1]); file.path = pathName(match[2]); }
			continue;
		}
		if (!file) continue;
		if (raw.startsWith("@@")) {
			const hunk = readUnifiedHunk(rows, index);
			if (!hunk) { file.truncated = true; continue; }
			if (hunk.truncated) file.truncated = true;
			for (const line of hunk.lines) {
				file.lines.push(line);
				if (line.marker === "+") file.added++;
				if (line.marker === "-") file.removed++;
			}
			index = hunk.next - 1;
			continue;
		}
		if (raw.startsWith("+++ ") && raw !== "+++ /dev/null") file.path = pathName(raw.slice(4));
		else if (raw.startsWith("--- ") && raw !== "--- /dev/null") file.oldPath = pathName(raw.slice(4));
		else if (raw.startsWith("deleted file mode ") || raw === "+++ /dev/null") file.op = "delete";
		else if (raw.startsWith("new file mode ") || raw === "--- /dev/null") file.op = "create";
		else if (raw.startsWith("rename from ")) file.oldPath = pathName(raw.slice(12), false);
		else if (raw.startsWith("rename to ")) { file.path = pathName(raw.slice(10), false); file.op = "move"; }
		else if (raw.startsWith("Binary files ") || raw === "GIT binary patch") file.binary = true;
		else if (raw === "\\ Preview truncated") file.truncated = true;
	}
	for (const item of files) if (item.binary || item.truncated || !item.lines.length) item.counted = false;
	return files.filter(file => file.path);
}

/** Word LCS with a bounded matrix; huge lines use the shared prefix/suffix. */
export function changedWords(text: string, peer: string): { text: string; changed: boolean }[] {
	const words = text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
	const other = peer.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
	const shared = new Set<number>();
	if (words.length * other.length <= 250000) {
		const width = other.length + 1;
		const matrix = new Uint32Array((words.length + 1) * width);
		for (let i = words.length - 1; i >= 0; i--) for (let j = other.length - 1; j >= 0; j--) {
			matrix[i * width + j] = words[i] === other[j] ? matrix[(i + 1) * width + j + 1] + 1 : Math.max(matrix[(i + 1) * width + j], matrix[i * width + j + 1]);
		}
		for (let i = 0, j = 0; i < words.length && j < other.length;) {
			if (words[i] === other[j]) { shared.add(i++); j++; }
			else if (matrix[(i + 1) * width + j] >= matrix[i * width + j + 1]) i++;
			else j++;
		}
	} else {
		let start = 0, end = 0;
		while (start < words.length && start < other.length && words[start] === other[start]) shared.add(start++);
		while (end < words.length - start && end < other.length - start && words.at(-end - 1) === other.at(-end - 1)) { shared.add(words.length - end - 1); end++; }
	}
	const parts: { text: string; changed: boolean }[] = [];
	words.forEach((word, index) => { const changed = !shared.has(index), last = parts.at(-1); if (last?.changed === changed) last.text += word; else parts.push({ text: word, changed }); });
	return parts;
}

export type VisibleDiff = { kind: "line"; index: number } | { kind: "gap"; start: number; end: number };
export function foldDiff(lines: ChangeLine[]): VisibleDiff[] {
	const rows: VisibleDiff[] = [];
	for (let index = 0; index < lines.length;) {
		if (lines[index].marker !== " ") { rows.push({ kind: "line", index: index++ }); continue; }
		let end = index;
		while (end < lines.length && lines[end].marker === " ") end++;
		const startHidden = index === 0 ? index : Math.min(index + 3, end);
		const endHidden = end === lines.length ? end : Math.max(startHidden, end - 3);
		if (endHidden - startHidden > 4) {
			for (let n = index; n < startHidden; n++) rows.push({ kind: "line", index: n });
			rows.push({ kind: "gap", start: startHidden, end: endHidden });
			for (let n = endHidden; n < end; n++) rows.push({ kind: "line", index: n });
		} else for (let n = index; n < end; n++) rows.push({ kind: "line", index: n });
		index = end;
	}
	return rows;
}

export interface ReviewTurn {
	id: string;
	anchor: string;
	title: string;
	files: ChangedFile[];
	omitted: number;
}

/** Keep the current turn even before its first edit. Earlier summaries
 * and the Review selector refer to the same immutable turn objects. */
export function reviewTurns(messages: UiMessage[], cwd: string): ReviewTurn[] {
	const starts = messages.flatMap((message, index) => startsTurn(message) ? [index] : []);
	return starts.map((start, i) => {
		const turn = messages.slice(start, starts[i + 1] ?? messages.length);
		const user = turn[0];
		const title = user.questionText ?? user.content.flatMap(b => b.type === "text" && typeof b.text === "string" ? [b.text] : []).join(" ");
		const last = turn.findLast(m => m.role === "assistant" && !isEmptyReply(m));
		const omitted = turn.reduce((sum, m) => sum + (m.role === "toolResult" ? (m.details as UiToolDetails | undefined)?.omitted ?? 0 : 0), 0);
		return { id: user.id, anchor: last?.id ?? user.id, title: title.trim().replace(/\s+/g, " ").slice(0, 100), files: turnChanges(turn, cwd), omitted };
	});
}

export function turnChangeSummaries(turns: readonly ReviewTurn[], streaming: boolean): Map<string, ReviewTurn> {
	const summaries = new Map<string, ReviewTurn>();
	for (const turn of turns) {
		if (streaming && turn === turns.at(-1)) continue;
		if (turn.files.length || turn.omitted) summaries.set(turn.anchor, turn);
	}
	return summaries;
}
