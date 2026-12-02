import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { editFailureCategory } from "./edit-failure.js";

const MAX_FILE_BYTES = 256 * 1024;
const MAX_OUTPUT = 6000;
const normalize = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
const visible = (text: string) => JSON.stringify(text.length > 350 ? text.slice(0, 350) + "… [truncated]" : text);

function grams(text: string): Set<string> {
	const value = text.trim().replace(/\s+/g, " ").slice(0, 512);
	return new Set(Array.from({ length: Math.max(0, value.length - 1) }, (_, i) => value.slice(i, i + 2)));
}
function similarity(a: Set<string>, b: Set<string>): number {
	if (!a.size || !b.size) return 0;
	let common = 0;
	for (const item of a) if (b.has(item)) common++;
	return 2 * common / (a.size + b.size);
}

/** Suggestions only: never relax native matching, mutate arguments, or retry a write. */
export function editFailureHint(content: string, input: Record<string, unknown>): string {
	const lines = normalize(content).split("\n");
	const edits = Array.isArray(input.edits) ? input.edits : typeof input.oldText === "string" ? [{ oldText: input.oldText }] : [];
	const out = ["Current file diagnostics (read after the failed edit; verify before retrying). JSON-quoted lines expose tabs, spaces and escapes. Candidates are not confirmed matches."];
	if (content.includes("\r\n")) out.push("File uses CRLF; the native tool normalizes line endings when matching.");
	for (const [index, edit] of edits.slice(0, 3).entries()) {
		if (!edit || typeof edit.oldText !== "string" || !edit.oldText.trim()) continue;
		const expected = normalize(edit.oldText).split("\n");
		const anchor = expected.findIndex((line: string) => line.trim().length >= 3);
		if (anchor < 0) continue;
		const query = grams(expected[anchor]);
		const candidates: { start: number; score: number }[] = [];
		for (let i = anchor; i < Math.min(lines.length, 8192); i++) {
			const score = similarity(query, grams(lines[i]));
			if (score < 0.45) continue;
			candidates.push({ start: i - anchor, score });
			candidates.sort((a, b) => b.score - a.score || a.start - b.start);
			if (candidates.length > 3) candidates.pop();
		}
		out.push(`edits[${index}] expected oldText (up to 8 lines):`);
		for (const line of expected.slice(0, 8)) out.push(`- ${visible(line)}`);
		if (!candidates.length) out.push("No reliable nearby anchor found. Read the file before constructing another edit.");
		for (const candidate of candidates) {
			out.push(`Candidate at line ${candidate.start + 1} (not applied):`);
			const end = Math.min(lines.length, candidate.start + Math.min(expected.length, 8));
			for (let i = candidate.start; i < end; i++) out.push(`+ line ${i + 1}: ${visible(lines[i])}`);
			if (candidate.start > 0) out.push(`Previous line ${candidate.start}: ${visible(lines[candidate.start - 1])}`);
			if (end < lines.length) out.push(`Next line ${end + 1}: ${visible(lines[end])}`);
		}
	}
	if (lines.length > 8192 || edits.length > 3) out.push("Diagnostic scan limited; read the relevant file range for complete context.");
	return out.join("\n").slice(0, MAX_OUTPUT) + "\nUse the current text as oldText; keep it unique. Merge overlapping/adjacent replacements into one edit. No write was retried.";
}

async function readDiagnostic(path: string): Promise<string | undefined> {
	const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
	try {
		const stat = await handle.stat();
		if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return undefined;
		const bytes = Buffer.alloc(Math.min(stat.size + 1, MAX_FILE_BYTES + 1));
		const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
		if (bytesRead > MAX_FILE_BYTES || bytes.subarray(0, bytesRead).includes(0)) return undefined;
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, bytesRead));
	} finally { await handle.close(); }
}

export const editDiagnostics: ExtensionFactory = pi => {
	const failures = new Map<string, number>();
	pi.on("tool_result", async (event, ctx) => {
		if (event.toolName !== "edit" && event.toolName !== "read") return;
		const input = event.input;
		if (typeof input.path !== "string" || !input.path) return;
		const path = resolve(ctx.cwd, input.path.startsWith("~/") ? homedir() + input.path.slice(1) : input.path);
		if (!event.isError) { failures.delete(path); return; }
		if (event.toolName !== "edit") return;
		const category = editFailureCategory(event);
		const ambiguous = event.content.some(item => item.type === "text" && /oldText must be unique|occurrences of|provide more context/i.test(item.text));
		if (category === "other" && !ambiguous) return;
		const count = (failures.get(path) ?? 0) + 1;
		failures.delete(path); failures.set(path, count);
		if (failures.size > 64) failures.delete(failures.keys().next().value!);
		let hint = "Merge overlapping/adjacent replacements into one edit against the latest file. Read before retrying; native matching rules are unchanged.";
		try {
			const content = await readDiagnostic(path);
			if (content !== undefined) hint = editFailureHint(content, input);
			else hint += " File is binary, too large, or not a regular file; diagnostic preview omitted.";
		} catch { hint += " Current file could not be read for diagnostics; the original error is preserved."; }
		if (count > 1) hint = `Repeated edit failure (${count}) for this file. Read it again before another edit; do not repeat stale oldText.\n` + hint;
		return { content: [...event.content, { type: "text", text: hint }], isError: true };
	});
};
