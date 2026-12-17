import type { OmpAgent, OmpJob, OmpTodo, UiFileResult, UiMessage, UiToolDetails } from "../protocol.js";
import { isRecord } from "./framing.js";

type Row = Record<string, unknown>;
const rows = (v: unknown) => Array.isArray(v) ? v.filter(isRecord) : [];
const label = (v: unknown, limit = 240) => typeof v === "string" ? v.slice(0, limit) : "";
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
export const milliseconds = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

// Match the renderer-facing contracts in OMP 19.5.1. Never spread the native
// details, task output, RPC headers, signatures, or old/new file snapshots.
export function nativeTodos(phases: unknown): OmpTodo[] {
	const result: OmpTodo[] = [];
	for (const phase of rows(phases)) for (const task of rows(phase.tasks)) {
		if (result.length === 256) return result;
		if (typeof task.content === "string") result.push({ phase: label(phase.name), text: label(task.content, 2000), status: label(task.status, 32) });
	}
	return result;
}

export function nativeAgent(raw: Row): OmpAgent {
	return {
		id: label(raw.id), name: label(raw.agent), task: label(raw.description || raw.task, 2000).replace(/^\s*Complete assignment thoroughly:\s*/i, ""), status: label(raw.status, 32),
		...(label(raw.parentToolCallId) && { parentToolCallId: label(raw.parentToolCallId) }),
		...(raw.detached === true && { detached: true }),
		...(milliseconds(raw.durationMs) && { durationMs: raw.durationMs }),
	};
}

function nativeJobs(source: Row[]): OmpJob[] {
	const jobs: OmpJob[] = [];
	for (const row of source) {
		const status = row.state ?? row.status;
		if (status !== "running" && status !== "completed" && status !== "cancelled" && status !== "failed" && status !== "interrupted") continue;
		const ids = new Set([row.jobId, ...(Array.isArray(row.jobIds) ? row.jobIds : [])]);
		for (const id of ids) {
			if (jobs.length === 100) return jobs;
			if (label(id)) jobs.push({ id: label(id), type: label(row.type, 60), status,
				...(label(row.agentId) && { agentId: label(row.agentId) }),
				...(label(row.intent || row.label) && { label: label(row.intent || row.label) }),
				...(typeof row.exitCode === "number" && Number.isSafeInteger(row.exitCode) && { exitCode: row.exitCode }),
				...(milliseconds(row.durationMs) && { durationMs: row.durationMs }),
			});
		}
	}
	return jobs;
}

/** Only unwrap OMP's own background-delivery template. Task results
 * contain instructions for the next model turn, outside the output nodes.
 * Ordinary messages and literal markup in tool output are untouched. */
function deliveryText(text: string, jobs: OmpJob[]) {
	const header = /^<system-notice>\r?\n(?:Background job [^\n]+ has completed\.\r?\nResume your work using the result below\.|\d+ background jobs have completed\. Resume your work using the results below\.)\r?\n+/;
	if (!header.test(text)) return text;
	const body = text.replace(header, "").replace(/\r?\n+<\/system-notice>\s*$/, "");
	if (!jobs.some(j => j.type === "task")) return body;
	return body.replace(/(^|\n)<task-result [^>\n]*>\n([\s\S]*?)\n<\/task-result>(?:\n+[^<\n]{1,300} — (?:message it via [^\n]*?; )?transcript (?:at history:\/\/[^\n]+|unavailable))?/g,
		(whole, start: string, payload: string) => {
			const values = [...payload.matchAll(/<(output|preview|error|abort-reason|merge-summary)(?: [^>\n]*)?>\n?([\s\S]*?)\n?<\/\1>/g)];
			return values.length ? start + values.map(match => match[2]).join("\n\n") : whole;
		});
}

export function projectAsyncDelivery(out: UiMessage, details: unknown) {
	if (out.customType !== "async-result" || !isRecord(details)) return;
	const jobs = nativeJobs(rows(details.jobs));
	if (!jobs.length) return;
	out.jobs = jobs;
	for (const block of out.content) {
		if (block.type !== "text" || typeof block.text !== "string") continue;
		if (block.text.startsWith("<system-notice>") && block.text.includes('<preview full-output="agent://')) block.truncated = true;
		block.text = deliveryText(block.text, jobs);
	}
}

const filePath = (v: unknown) => typeof v === "string" && v.trim() && v.length <= 8192 ? v : undefined;
const nonFile = (v: Row) => v.touchesNoFiles === true || isRecord(v.message) || isRecord(v.proc);
const staged = (v: Row) => v.applied === false || v.preview === true || v.pending === true;

function projectFiles(name: string, source: Row, details: UiToolDetails) {
	let remaining = 200_000;
	let omitted = count(source.changesOmitted) ? source.changesOmitted : 0;
	const files: UiFileResult[] = [];
	function file(v: Row, fallback?: string, createdText?: string) {
		if (files.length >= 256) { omitted++; return; }
		const path = filePath(v.resolvedPath) ?? filePath(v.path) ?? fallback;
		const sourcePath = filePath(v.sourcePath);
		const move = filePath(v.move);
		const op = sourcePath || move ? "move" : v.op;
		const item: UiFileResult = {
			path: sourcePath ? path : move ?? path,
			...(sourcePath || move ? { sourcePath: sourcePath ?? path } : {}),
			...(op === "create" || op === "update" || op === "delete" || op === "move" ? { op } : {}),
			...(count(v.firstChangedLine) && v.firstChangedLine > 0 ? { firstChangedLine: v.firstChangedLine } : {}),
		};
		// OMP FileChanges emits a write dispatch only for a confirmed creation.
		// Ordinary write.content is replacement input and is never a line count.
		let diff = typeof v.diff === "string" ? v.diff : undefined;
		if (createdText !== undefined) {
			item.op = "create";
			const lines = createdText.slice(0, remaining).replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
			diff = createdText ? lines.map((line, i) => "+" + (i + 1) + " " + line).join("\n") : "";
			if (createdText.length > remaining || createdText.endsWith("… (truncated)")) item.diffTruncated = true;
		}
		if (diff !== undefined) {
			item.diff = diff.slice(0, remaining);
			remaining -= item.diff.length;
			if (item.diff.length < diff.length || diff.endsWith("… (truncated)")) item.diffTruncated = true;
		}
		if (v.diffOmitted === true || v.diffTruncated === true || v.truncated === true) item.diffTruncated = true;
		// The sloppy engine can reject one file while returning success for
		// the whole batch. Compare snapshots here, never send them to the UI.
		if (op === "update" && !item.diffTruncated && (
			typeof v.oldText === "string" && v.oldText === v.newText ||
			diff === "" && !item.firstChangedLine && v.oldText === undefined && v.newText === undefined
		)) item.unchanged = true;
		if (v.isError === true || staged(v) || nonFile(v)) {
			item.isError = true;
			item.errorText = label(v.displayErrorText ?? v.errorText, 4096);
		}
		files.push(item);
	}

	function collect(tool: string, v: Row, args?: Row, card = false) {
		if (tool === "reject" || tool === "resolve" && v.action === "discard") {
			if (v === source) details.proposal = "discarded";
			return;
		}
		if (tool === "resolve") {
			if (v.action === "apply" && isRecord(v.sourceResultDetails) && typeof v.sourceToolName === "string" && v.sourceToolName !== "resolve") {
				if (v === source) details.proposal = "applied";
				collect(v.sourceToolName, v.sourceResultDetails);
			}
			return;
		}
		if (staged(v) || tool === "ast_edit" && v.applied !== true) {
			if (v === source) details.proposal = "pending";
			return;
		}
		if (nonFile(v)) {
			if (v === source) details.touchesNoFiles = true;
			return;
		}
		if (tool === "ast_edit") {
			const replacements = rows(v.fileReplacements);
			if (replacements.length) {
				for (const r of replacements) if (count(r.count) && r.count && filePath(r.path)) file({ path: r.path, op: "update" });
			} else if (Array.isArray(v.files) && v.filesTouched !== 0) {
				for (const path of v.files) if (filePath(path)) file({ path, op: "update" });
			}
		} else if (tool === "edit" || tool === "apply_patch" || tool === "write") {
			const batch = rows(v.perFileResults);
			if (batch.length) for (const result of batch) file(result);
			else file(v, filePath(args?.path), card && tool === "write" && typeof args?.content === "string" ? args.content : undefined);
		}
	}
	collect(name, source);
	if (details.proposal === "pending" || details.proposal === "discarded" || details.touchesNoFiles) return;
	// A failed shell may have made real edits. Only successful execute
	// dispatches identify those paths. Never infer them from a shell script.
	for (const [list, card] of [[source.changes, true], [source.toolCommands, false]] as const) {
		for (const row of rows(list)) {
			if (row.mode !== "execute" || row.exitCode !== 0 || !isRecord(row.inner)) continue;
			collect(label(row.tool), row.inner, isRecord(row.args) ? row.args : undefined, card);
		}
	}
	if (files.length === 1 && !Array.isArray(source.perFileResults) && !source.changes && !source.toolCommands && name !== "ast_edit" && name !== "resolve") Object.assign(details, files[0]);
	else if (files.length) details.perFileResults = files;
	if (omitted) details.omitted = omitted;
}

export function projectToolResult(out: UiMessage, source: Row) {
	const name = out.toolName ?? "";
	const details: UiToolDetails = {};
	if (typeof source.exitCode === "number" && Number.isSafeInteger(source.exitCode)) details.exitCode = source.exitCode;
	if (source.__synthetic === true && source.executed === false) details.skipped = true;
	if (source.timedOut === true) details.timedOut = true;
	if (source.cancelled === true || source.aborted === true) details.cancelled = true;
	if (["grep", "ast_grep", "glob", "find"].includes(name) && count(source.matchCount)) {
		details.matchCount = source.matchCount;
		details.truncated = source.truncated === true;
	}
	if (name === "remote_command" && typeof source.terminalId === "string" && typeof source.commandId === "string") {
		details.terminalId = label(source.terminalId);
		details.commandId = label(source.commandId);
		if (count(source.lines)) details.lines = source.lines;
		if (milliseconds(source.durationMs)) details.durationMs = source.durationMs;
	}
	const duration = source.wallTimeMs ?? source.durationMs ?? (name === "task" ? source.totalDurationMs : undefined);
	if (milliseconds(duration)) out.durationMs = duration;
	if (isRecord(source.meta) && isRecord(source.meta.truncation) || source.outputIncomplete === true) details.truncation = { truncated: true };
	if (isRecord(source.async)) {
		const jobs = nativeJobs([source.async]);
		if (jobs.length) out.jobs = jobs;
	}
	// OMP can deliver a job directly to wait instead of emitting async-result.
	if (name === "wait" && source.op === "wait" && !out.isError) {
		const jobs = nativeJobs(rows(source.jobs).slice(0, 100).map(({ id, type, status, durationMs, exitCode, label, agentId }) =>
			({ jobId: id, type, status, durationMs, exitCode, label, agentId })));
		if (jobs.length) out.jobs = jobs;
	}
	if (name === "task") {
		const results = rows(source.results);
		const agents = (results.length ? results : rows(source.progress)).slice(0, 100).map(r => nativeAgent({
			...r, parentToolCallId: out.toolCallId,
			status: r.aborted ? "aborted" : r.error || r.exitCode ? "failed" : r.exitCode === 0 ? "completed" : r.status,
		})).filter(a => a.id);
		if (agents.length) out.agents = agents;
	}
	const snapshot = (v: Row) => {
		if (!v.uncommitted && Array.isArray(v.phases)) out.todos = nativeTodos(v.phases);
	};
	if (name === "todo" && !out.isError) snapshot(source);
	for (const command of rows(source.toolCommands)) {
		if (command.tool === "todo" && command.mode === "execute" && command.exitCode === 0 && isRecord(command.inner)) snapshot(command.inner);
	}
	projectFiles(name, source, details);
	if (Object.keys(details).length) out.details = details;
}
