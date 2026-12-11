import { autoOpenTool, chatToolState, FullChatTools, groupToolState, showToolOutcome, toolStateLabel } from "../chat-tool-state";
import { SkillReadPreview } from "./SkillReadPreview";
import { BrowserSnapshotCard } from "./BrowserSnapshotCard";
import { browserAction, browserTarget } from "../browser-progress";
import { OutputColor } from "./OutputColor";
import { RunningIndicator } from "./RunningIndicator";
import { FiGlobe } from "react-icons/fi";
import { copyText } from "../clipboard";
import { UiIcon, type UiIconName } from "./UiIcon";
import { downloadTextOutput, ToolOutputDownload } from "./ToolOutputDownload";
import { CodemodeCard } from "./CodemodeCard";
import { isTodoStatus, parseTodoConflict, parseTodoItems, TodoItems, TodoProgress, todoLabels, TodoStatusMark } from "./TaskLists";
import { ToolCardHeader } from "./ToolCardHeader";


import { commandPresentation, gitStatusLine, gitStatusSummary, numberedOutputLine, differentCommandDirectory, searchOutputKind, isLikelyErrorLine, selectVisibleOutputLines, displayBashCommand } from "../bash-presentation";
import { WorkspacePathContext } from "../workspace-context";
import { Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
	FiAlertCircle,
	FiCopy,
	FiDownload,
	FiCheck,
	FiMaximize2,
	FiChevronDown,
	FiChevronRight,
	FiChevronUp,
	FiSquare,
	FiX,
} from "react-icons/fi";
import type { ToolStatus, UiMessage, UiTextBlock, UiToolCallBlock } from "../types";
import { searchMatches, searchArguments } from "../tool-search-presentation";
import { ToolSearchResults } from "./ToolSearchResults";
import { TraceDuration, TraceMeta } from "./TraceMeta";
import { emptyToolResult, summarizeTrace, traceDuration } from "../trace-groups";
import { useChatT, useT } from "../i18n";
import { Markdown } from "./Markdown";
import { highlightLine, highlightLines, langFromPath } from "../hljs-lite";
import { CopyButton } from "./copy-button";
import { dedentReadPreview, displayReadPath, toolPathLabel, readIndentColumns, readPath, splitFrontmatter } from "../read-presentation";
import { bashCommand, parseBashDiagnostics, parseLabeledBashSteps, type BashStepRun } from "../bash-steps";

export interface ToolView {
	background?: import("../types").BackgroundCommand;
	codemode?: UiMessage["codemode"];
	nestedCalls?: UiMessage["nestedCalls"];
	/** Tool result message if the tool already finished. */
	result?: UiMessage;
	/** Live output accumulated from tool_delta while running. */
	liveOutput?: string;
	lastOutputAt?: number;
	connected?: boolean;
	/** True when the session is streaming (tool may still be running). */
	streaming: boolean;
	/** Authoritative run lifecycle, independent of browser connectivity. */
	runActive?: boolean;
	/** Set the moment tool_execution_end fires (tool_status) — the command
	 *  exited but the model hasn't responded yet. */
	status?: ToolStatus;
	/** The owning assistant message ended aborted/error — calls in it that
	 *  never received a result were never executed (issue #66). */
	abandoned?: boolean;
}

export function liveNestedCalls(parentId: string, statuses: ReadonlyMap<string, ToolStatus>): UiMessage["nestedCalls"] {
	const calls = [...statuses.values()].filter(status => status.parentToolCallId === parentId).slice(0, 256).map(status => ({
		skill: status.skill, id: status.toolCallId, name: status.toolName, argumentsText: status.argumentsText,
		status: status.running ? "unfinished" as const : status.isError ? "error" as const : "ok" as const,
		durationMs: status.durationMs,
	}));
	return calls.length ? { calls, complete: false } : undefined;
}

function notifyToolHover(toolCallId: string | null) {
	window.dispatchEvent(new CustomEvent("pi:tool-hover", { detail: { toolCallId } }));
}

/** Consecutive reads form one quiet step. Each file remains inspectable. */
export function ReadGroup({ items, wrap }: { items: { block: UiToolCallBlock; view: ToolView }[]; wrap?: boolean }) {
	const t = useChatT();
	const [manual, setOpen] = useState<boolean>();
	const full = useContext(FullChatTools);
	const states = items.map(({ view }) => chatToolState(view));
	const state = groupToolState(states);
	const summary = summarizeTrace(items.map(item => item.view));
	const open = manual ?? (full || summary.empty > 0 || autoOpenTool(state));

	if (items.length === 1) return <ToolCallBlock block={items[0].block} view={items[0].view} wrap={wrap} />;
	return <div data-tool-state={state} className={`read-group transcript-tool generic-tool${open ? " tool-card" : ""} ${state === "failed" ? "err" : state === "running" ? "run" : state === "success" ? "ok" : "idle"}`}>
		<ToolCardHeader open={open} onToggle={() => setOpen(!open)}>
			<span className="read-group-icon" aria-hidden="true"><UiIcon name="file" /></span>
			<span className={`change-verb${state === "queued" || state === "running" ? " tool-live-flow" : ""}`}>{t("readFiles", { n: items.length })}</span>
			<TraceMeta summary={summary} showDuration={false} />
			{showToolOutcome(state) && <span className="read-group-status">{t(toolStateLabel[state])}</span>}
		</ToolCardHeader>
		{open && <div className="read-group-items">{items.map(({ block, view }) => <ToolCallBlock key={block.id} block={block} view={view} wrap={wrap} />)}</div>}
	</div>;
}

export function GrepSummary({ block, view, wrap }: { block: UiToolCallBlock; view: ToolView; wrap?: boolean }) {
	const t = useChatT();
	const [manual, setOpen] = useState<boolean>();
	const state = chatToolState(view);
	const full = useContext(FullChatTools);
	const open = manual ?? (full || autoOpenTool(state));
	let pattern = "";
	let path = "";
	try {
		const args = JSON.parse(block.argumentsText ?? "{}") as { pattern?: unknown; path?: unknown; glob?: unknown };
		if (typeof args.pattern === "string") pattern = args.pattern;
		if (typeof args.path === "string") path = args.path;
		else if (typeof args.glob === "string") path = args.glob;
	} catch { /* unparseable calls keep their normal result below */ }
	const resultText = view.result?.content.map((part) => part.type === "text" && typeof part.text === "string" ? part.text : "").join("") ?? view.liveOutput ?? "";
	const noMatches = /^\s*(?:No matches|没有匹配)/i.test(resultText);
	const count = resultText.split("\n").filter((line) => /^\S+?:\d+[:-]/.test(line)).length;
	return <div className="grep-summary" data-tool-state={state}>
		<button type="button" className="grep-summary-head" aria-expanded={open} onClick={() => setOpen(!open)}>
			<span className="grep-summary-icon" aria-hidden="true"><UiIcon name="search" /></span><strong className={state === "running" || state === "queued" ? "tool-live-flow" : undefined}>{t("grepSearch")}</strong>{showToolOutcome(state) && <span>{t(toolStateLabel[state])}</span>}<code title={pattern}>{pattern || block.name}</code>
			{path && <span title={path}>{t("grepInPath", { path: displayReadPath(path) })}</span>}
			{view.result && !view.result.isError && <span>{count || noMatches ? t("grepMatches", { n: count }) : t("toolLineCount", { n: resultText.split("\n").filter(Boolean).length })}</span>}
		</button>
		{open && <div className="grep-summary-body"><ToolCallBlock block={block} view={view} wrap={wrap} /></div>}
	</div>;
}

const TOOL_ICONS: Record<string, UiIconName> = {
	bash: "squareTerminal",
	read: "file",
	write: "squarePlus",
	edit: "squarePen",
	grep: "search",
	find: "compass",
	ls: "folderOpen",
	task: "fork",
};

/** `read` rows never dump the whole file: the collapsed row is one line and
 *  the body previews this many lines before the `展开全部 · N 行` control. */
const READ_PREVIEW_LINES = 10;

function toolIcon(name: string) {
	return <UiIcon name={Object.hasOwn(TOOL_ICONS, name) ? TOOL_ICONS[name] : "tool"} />;
}

function ToolArguments({ text }: { text: string }) {
	const t = useChatT();
	let entries: [string, unknown][] | undefined;
	try {
		const value: unknown = JSON.parse(text);
		if (value && typeof value === "object" && !Array.isArray(value)) {
			const fields = Object.entries(value);
			if (fields.length > 0 && fields.length <= 8 && fields.every(([, v]) => v === null || typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 160))) entries = fields;
		}
	} catch { /* Streaming/incomplete arguments remain available verbatim. */ }
	return <div className="toolcall-parameters"><span className="toolcall-section-label">{t("toolParameters")}</span>{entries ? <dl>{entries.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value === null ? "null" : String(value)}</dd></div>)}</dl> : <pre>{text}</pre>}</div>;
}

/** Todo calls: the action is already in the row title, so show what changed and keep the IDs short. */
function TodoArguments({ text }: { text: string }) {
	const t = useT();
	let args: Record<string, unknown> | undefined;
	try {
		const value: unknown = JSON.parse(text);
		if (value && typeof value === "object" && !Array.isArray(value)) args = value as Record<string, unknown>;
	} catch { /* Streaming or partial arguments stay verbatim. */ }
	if (!args) return <ToolArguments text={text} />;
	const str = (key: string) => (typeof args[key] === "string" ? args[key] as string : undefined);
	const status = str("status");
	const title = str("title");
	const evidence = str("evidence");
	const titles = Array.isArray(args.items) ? args.items.filter((item): item is string => typeof item === "string") : [];
	const ids = (["itemId", "taskId", "commandId"] as const).flatMap(key => { const id = str(key); return id ? [<code key={key} title={id}>{key} {id.slice(0, 8)}</code>] : []; });
	const revision = typeof args.revision === "number" ? args.revision : undefined;
	const rows: [string, ReactNode][] = [];
	if (isTodoStatus(status)) rows.push([t("todoParameterStatus"), <span className={`todo-parameter-status ${status}`}><TodoStatusMark status={status} />{t(todoLabels[status])}</span>]);
	if (title) rows.push([t("todoParameterTitle"), title]);
	if (evidence) rows.push([t("todoParameterEvidence"), evidence]);
	if (titles.length) rows.push([t("todoParameterItems"), <ul>{titles.map((item, index) => <li key={index}>{item}</li>)}</ul>]);
	if (!rows.length && !ids.length && revision === undefined) return <ToolArguments text={text} />;
	return <div className="toolcall-parameters todo-parameters">
		{!!rows.length && <dl>{rows.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>}
		{(!!ids.length || revision !== undefined) && <div className="todo-parameter-ids">{ids}{revision !== undefined && <code>revision {revision}</code>}</div>}
	</div>;
}

/** True when this is a `read` tool call whose target path is a Markdown
 *  file — its output reads much better rendered than as a raw <pre> dump. */
function isMarkdownReadTarget(block: UiToolCallBlock): boolean {
	if (block.name !== "read" || !block.argumentsText) return false;
	try {
		const args = JSON.parse(block.argumentsText) as { path?: unknown };
		return (
			typeof args.path === "string" && /\.(md|markdown)$/i.test(args.path)
		);
	} catch {
		return false;
	}
}

/** hljs language for a `read` tool call's target path, or null when the
 *  path has no recognized extension (falls back to the plain <pre> dump —
 *  and to the dedicated Markdown-preview path above for .md/.markdown). */
function readTargetLanguage(block: UiToolCallBlock): string | null {
	if (block.name !== "read" || !block.argumentsText) return null;
	try {
		const args = JSON.parse(block.argumentsText) as { path?: unknown };
		return typeof args.path === "string" ? langFromPath(args.path) : null;
	} catch {
		return null;
	}
}

/** For a `write` tool call: the language for its target path, and the raw
 *  content it's about to write — so the args panel can show colored code
 *  instead of the raw `{"path":...,"content":...}` JSON blob. Null when this
 *  isn't a (parseable) write call. */
function writeTargetPreview(
	block: UiToolCallBlock,
): { lang: string | null; content: string } | null {
	if (block.name !== "write" || !block.argumentsText) return null;
	try {
		const args = JSON.parse(block.argumentsText) as {
			path?: unknown;
			content?: unknown;
		};
		if (typeof args.content !== "string") return null;
		const lang = typeof args.path === "string" ? langFromPath(args.path) : null;
		return { lang, content: args.content };
	} catch {
		return null;
	}
}

/** For an `edit` tool call: the language for its target path (drives the
 *  diff view's per-line syntax coloring). Null when unavailable. */
function editTargetLanguage(block: UiToolCallBlock): string | null {
	if (block.name !== "edit" || !block.argumentsText) return null;
	try {
		const args = JSON.parse(block.argumentsText) as { path?: unknown };
		return typeof args.path === "string" ? langFromPath(args.path) : null;
	} catch {
		return null;
	}
}

/** Shape of the `edit` tool's toolResult.details on success (see
 *  edit-diff.ts's generateDiffString — a plain-text, line-numbered diff:
 *  each line is `+`/`-`/` ` followed by a padded line number, a space, then
 *  the code). Absent/malformed on error results. */
interface EditDiffDetails {
	diff?: unknown;
}

/** The `edit` tool's diff text for this block's result, or null when this
 *  isn't a successful edit result (running/error/not-an-edit-call). */
function editResultDiff(block: UiToolCallBlock, view: ToolView): string | null {
	if (block.name !== "edit" || !view.result || view.result.isError) return null;
	const details = view.result.details as EditDiffDetails | undefined;
	return typeof details?.diff === "string" ? details.diff : null;
}

/** One parsed line of the edit tool's diff text (see EditDiffDetails). */
interface DiffLine {
	marker: "+" | "-" | " ";
	lineNum: string;
	code: string;
}

const DIFF_LINE_RE = /^([+\- ])(\s*\d+) (.*)$/;

function parseDiffLines(diff: string): DiffLine[] {
	return diff.split("\n").map((raw) => {
		const m = DIFF_LINE_RE.exec(raw);
		if (!m) return { marker: " " as const, lineNum: "", code: raw };
		return { marker: m[1] as "+" | "-" | " ", lineNum: m[2], code: m[3] };
	});
}

/** The edit tool's own diff (see EditDiffDetails), rendered as colored
 *  +/- lines with per-line syntax highlighting — same green/red convention
 *  as the git diff viewer in SCMPanel.tsx (.scm-diff-line), but this one
 *  also tokenizes each line's code the way a fenced code block would. */
function DiffView({ diff, lang, path }: { diff: string; lang: string | null; path: string }) {
	const lines = parseDiffLines(diff);
	const added = lines.filter((line) => line.marker === "+").length;
	const removed = lines.filter((line) => line.marker === "-").length;
	return (
		<div className="toolcall-diff">
			<div className="toolcall-diff-header"><span title={path}>{path}</span><span>+{added} −{removed}</span></div>
			<div className="toolcall-diff-lines">
			{lines.map((ln, i) => (
				<div
					key={i}
					className={`toolcall-diff-line ${ln.marker === "+" ? "add" : ln.marker === "-" ? "del" : "ctx"}`}
				>
					<span className="toolcall-diff-gutter">
						{ln.marker}
						{ln.lineNum}
					</span>
					<code
						className="toolcall-diff-code hljs"
						// biome-ignore lint: highlightLine only ever returns hljs's own
						// escaped/span-wrapped output (see hljs-lite.ts), never raw input.
						dangerouslySetInnerHTML={{ __html: highlightLine(ln.code, lang) || "\u200b" }}
					/>
				</div>
			))}
			</div>
		</div>
	);
}

/** Wrap raw text in a fenced code block, picking a fence long enough that it
 *  can't be broken by a run of backticks already inside the text (CommonMark
 *  fence rule: the fence must be longer than any backtick run it contains). */
function fenceCodeBlock(text: string, lang: string): string {
	const runs = text.match(/`+/g)?.map((r) => r.length) ?? [];
	const longestRun = runs.length ? Math.max(...runs) : 0;
	const fence = "`".repeat(Math.max(3, longestRun + 1));
	return `${fence}${lang}\n${text.replace(/\n$/, "")}\n${fence}`;
}

type ToolCallBlockProps = {
	conversationId?: string;
	block: UiToolCallBlock;
	view: ToolView;
	/** 设置面板「完整显示工具」开关：true（开）→ 工具始终完整展开；
	 *  false（关）→ 默认折叠，点击展开。 */
	wrap?: boolean;
};

const KNOWLEDGE_TOOL_LABELS = {
	knowledge_sources: "knowledgeToolSources",
	source_list: "knowledgeToolList",
	source_search: "knowledgeToolSearch",
	source_read: "knowledgeToolRead",
	knowledge_investigate: "knowledgeToolInvestigate",
	knowledge_write: "knowledgeToolWrite",
	source_report: "knowledgeToolReport",
} as const;
const KNOWLEDGE_TOOL_NAMES = new Set(Object.keys(KNOWLEDGE_TOOL_LABELS));

function KnowledgeToolBlock({ block, view }: ToolCallBlockProps) {
	const t = useChatT();
	const visual = chatToolState(view);
	const running = visual === "running";
	const failed = visual === "failed";
	const state = failed ? "err" : running ? "run" : visual === "success" ? "ok" : "idle";
	const active = running || visual === "queued";
	return <div className={`thinking knowledge-tool ${state}`} data-tool-state={visual} data-tool-call-id={block.id} onMouseEnter={() => notifyToolHover(block.id)} onMouseLeave={() => notifyToolHover(null)}>
		<div className="thinking-toggle">
			<span className="thinking-status">
				{running ? <RunningIndicator /> : <span className="knowledge-tool-icon" aria-hidden="true"><UiIcon name={failed ? "warning" : block.name === "source_search" ? "search" : block.name === "knowledge_write" ? "edit" : "file"} /></span>}
				<span className={`thinking-label${active ? " tool-live-flow" : ""}`} title={block.name}>{t(KNOWLEDGE_TOOL_LABELS[block.name as keyof typeof KNOWLEDGE_TOOL_LABELS])}</span>
			</span>
			{showToolOutcome(visual) && <span className="knowledge-tool-state">{t(toolStateLabel[visual])}</span>}
		</div>
	</div>;
}

export const ToolCallBlock = memo(function ToolCallBlock(props: ToolCallBlockProps) {
	if (KNOWLEDGE_TOOL_NAMES.has(props.block.name)) return <KnowledgeToolBlock {...props} />;
	if (props.block.name === "embedded_browser" && props.view.result && !props.view.result.isError) {
		let read = false;
		try { read = JSON.parse(props.block.argumentsText || "{}").action === "read"; } catch { /* Partial arguments use normal tool feedback. */ }
		if (read) {
			const parts = props.view.result.content.filter((part): part is UiTextBlock => part.type === "text");
			return <BrowserSnapshotCard key={props.block.id} id={props.block.id} raw={parts.map(part => part.text).join("")}
				truncated={parts.some(part => part.truncated)} downloadUrl={props.view.result.toolOutputUrl}
				conversationId={props.conversationId} />;
		}
	}
	return props.block.name === "codemode" ? <CodemodeCard {...props} /> : <RegularToolCallBlock {...props} />;
});


function BashCommandHeader({ command, original, directory, running, status, full, onFull, children }: { command: string; original: string; directory: string | null; running: boolean; status: string; full: boolean; onFull: () => void; children?: React.ReactNode }) {
	const t = useChatT();
	const commit = /^git\s+commit\s+(?:-q\s+)?-m\s+(?:"([^"$`]+)"|'([^']+)')\s*$/.exec(command);
	const label = useRef<HTMLSpanElement>(null);
	const [clipped, setClipped] = useState(false);
	useEffect(() => {
		const node = label.current;
		if (!node) return;
		const update = () => setClipped(node.scrollWidth > node.clientWidth + 1 || command.includes("\n"));
		const observer = new ResizeObserver(update);
		observer.observe(node); update();
		return () => observer.disconnect();
	}, [command]);
	return <div className="toolcall-head bash-command-head">
		{running && <RunningIndicator label={t("running")} />}
		<span className="toolcall-icon" aria-hidden="true"><UiIcon name="squareTerminal" /></span>
		<button type="button" className="bash-head-command" title={original} disabled={!clipped && !full} aria-expanded={full} aria-label={full ? t("collapseCode") : clipped ? t("bashExpandFullCommand") : command} onClick={onFull}>{commit && <span className="bash-command-verb">git commit</span>}<span ref={label} className={`bash-command-text${commit ? " bash-commit-subject" : ""}`}>{commit ? commit[1] ?? commit[2] : command}</span>{(clipped || full) && <FiChevronDown className={full ? "open" : ""} />}</button>
		{directory && <span className="bash-directory" title={directory}>{directory}</span>}
		{status && <span className="toolcall-status">{status}</span>}
		{children && <details className="bash-card-more"><summary aria-label={t("more")}>⋯</summary><div>{children}</div></details>}
	</div>;
}

const todoActions = new Map<string, "todoCreateList" | "todoReadList" | "todoResumeList" | "todoAppendItems" | "todoUpdateItem">([
	["create", "todoCreateList"], ["get", "todoReadList"], ["resume", "todoResumeList"],
	["append", "todoAppendItems"], ["update", "todoUpdateItem"],
] as const);

function RegularToolCallBlock({ block, view, wrap = true }: ToolCallBlockProps) {
	const nestedCalls = view.result?.nestedCalls ?? view.nestedCalls;
	const t = useChatT();
	const browser = browserAction(block.name, t, block.argumentsText);
	const acpDelegate = block.name === "acp_delegate";
	const quietDelegate = acpDelegate;
	// Only tools with a dedicated body opt out of the standard transcript row.
	const toolRow = !browser && !acpDelegate && !["read", "bash", "edit", "write"].includes(block.name);
	const [manual, setOpen] = useState<boolean>();
	const full = useContext(FullChatTools);
	const visual = chatToolState(view);
	const open = manual ?? (full === undefined ? !(block.skill || browser || acpDelegate || toolRow) && wrap : full || autoOpenTool(visual));
	const [copyError, setCopyError] = useState(false);
	const [copied, setCopied] = useState(false);
	// 读取预览默认软换行（长行不再被截断/横向滚动）；bash 输出保持默认不换行。
	const [lineWrap, setLineWrap] = useState(block.name === "read");
	const [bashView, setBashView] = useState<"steps" | "raw">("steps");
	const [fullCommand, setFullCommand] = useState(false);
	const cwd = useContext(WorkspacePathContext);
	// Markdown files read by the `read` tool default to rendered preview,
	// same convention as the file preview panel (see FilePreview.tsx).
	const [markdownPreview, setMarkdownPreview] = useState(true);
	// Code/diff panes are height-capped (see .toolcall-code / .toolcall-diff /
	// .toolcall-output pre in styles.css) so a long write or read can't push
	// the whole conversation off screen. `expanded` lifts the cap in place;
	// `zoomed` throws the same content into a full-screen overlay.
	const [expanded, setExpanded] = useState(false);
	const [zoomed, setZoomed] = useState(false);
	useEffect(() => {
		if (!zoomed) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") { e.preventDefault(); setZoomed(false); }
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [zoomed]);

	// A call whose message ended aborted/error and that never got a result
	// was never executed — show that instead of a live "running" pill.
	const abandoned = !!view.abandoned && !view.result && !view.status;
	const running = visual === "running";

	const isBashRunning = block.name === "bash" && running;
	const done = view.result !== undefined;
	/** Command finished (tool_status fired) but the authoritative toolResult
	 *  message hasn't landed in a snapshot yet — the model is still chewing on
	 *  the result. */
	const waitingModel = visual === "finished";
	const isError = view.result?.isError ?? view.status?.isError ?? false;
	const isMarkdown = isMarkdownReadTarget(block);
	// Non-markdown `read` targets still get colored like a normal code block
	// when the extension maps to a known language — was a flat monochrome
	// <pre> dump before, unlike every other code block in the app.
	const codeLang = !isMarkdown && !isError ? readTargetLanguage(block) : null;
	// `write` calls: show the file content they're about to write as colored
	// code instead of the raw {"path":...,"content":...} JSON blob.
	const writePreview = writeTargetPreview(block);
	// `edit` calls: the diff the tool itself computed (server-side, already
	// line-numbered) — colored +/- with per-line syntax highlighting.
	const editDiff = editResultDiff(block, view);
	const editLang = editDiff ? editTargetLanguage(block) : null;
	let editPath = "";
	if (editDiff) {
		try { editPath = JSON.parse(block.argumentsText ?? "").path ?? ""; } catch { /* keep the diff visible for malformed arguments */ }
	}

	const output = view.result
		? view.result.content.map((b) => (b.type === "text" ? b.text : "")).join("")
		: (view.liveOutput ?? "");
	const truncated = view.result?.content.some(part => part.type === "text" && part.truncated);
	const browserTimeout = !!browser && isError && /Browser request timed out/i.test(output);
	const browserSubject = browser ? browserTarget(block.argumentsText) : "";
	const resultImages = view.result?.content.flatMap(part => part.type === "image" && "dataUrl" in part && typeof part.dataUrl === "string" ? [part.dataUrl] : []) ?? [];
	const imageReadNotice = block.name === "read" && resultImages.length > 0 && !isError && /^Read image file \[image\/[^\]\r\n]+\](?:\s*\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by [\d.]+ to map to original image\.\])?$/.test(output.trim());
	const nativeExitCode = (view.result?.details as { exitCode?: number } | undefined)?.exitCode ?? view.status?.exitCode;
	const bashRun = block.name === "bash" ? parseLabeledBashSteps(block.argumentsText, output, done || waitingModel, isError, nativeExitCode) : null;
	const bashDiagnostics = block.name === "bash" && isError && !bashRun ? parseBashDiagnostics(output) : [];
	const bashExit = nativeExitCode ?? Number(/(?:exited with code\s*|exit(?:ed)?\s+)(\d+)/i.exec(output)?.[1] ?? NaN);
	const jsonResult = useMemo(() => {
		if ((!open && !zoomed) || !(toolRow || browser || acpDelegate) || !/^\s*[\[{]/.test(output)) return null;
		try {
			const parsed: unknown = JSON.parse(output);
			return {
				preview: /\b\d{16,}\b/.test(output) ? output : JSON.stringify(parsed, null, 2),
				error: parsed && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string" ? parsed.error.trim() : "",
			};
		} catch { return null; }
	}, [open, zoomed, toolRow, browser, acpDelegate, output]);
	const jsonPreview = jsonResult?.preview ?? null;
	const outputPreview = jsonPreview ?? output;
	const outputLines = outputPreview.replace(/\r\n/g, "\n").split("\n");
	if (outputLines.at(-1) === "") outputLines.pop();
	const command = block.name === "bash" ? bashCommand(block.argumentsText) : null;
	const compactBash = !!command;
	const commandDisplay = command ? commandPresentation(command, cwd) : null;
	const limitedOutput = block.name !== "bash" && outputLines.length > READ_PREVIEW_LINES && !expanded && !zoomed;
	const visibleOutput = limitedOutput ? outputLines.slice(0, READ_PREVIEW_LINES).join("\n") : outputPreview;
	// `read` previews drop the indentation every line shares, so nested JSX
	// starts at the left edge instead of ~30 columns in (see the read card's
	// reference design). Markdown reads keep their own layout.
	const readCodeText = block.name === "read" ? dedentReadPreview(visibleOutput) : visibleOutput;
	const readCodeLines = readCodeText.replace(/\n$/, "").split("\n");
	const markdownRead = isMarkdown && markdownPreview && !isError ? splitFrontmatter(visibleOutput) : null;
	const targetPath = block.name === "read" ? readPath(block.argumentsText) : null;
	let action = "";
	try { const value = JSON.parse(block.argumentsText ?? "{}").action; if (typeof value === "string") action = value; } catch { /* Partial parameters stay readable below. */ }

	const isTodo = block.name === "engineering_todo";
	const todoItems = isTodo && done && !isError ? parseTodoItems(output) : undefined;
	// A rejected update answers with the list as it is now; the card shows that list, not its JSON.
	const todoConflict = isTodo && done && isError ? parseTodoConflict(output) : undefined;
	const todoFailed = isTodo && done && isError;
	// Other rejections answer with a one-line message; that line is the error, no output block needed.
	const todoPlainError = todoFailed && !todoConflict && !!output.trim() && !output.includes("\n") ? output.trim() : undefined;
	const completedTodos = todoItems?.filter(item => item.status === "completed").length ?? 0;
	const todoEmpty = isTodo && done && !isError && action === "get" && output.trim() === "null";
	const search = block.name === "tool_search";
	const queryArgs = useMemo(() => search ? searchArguments(block.argumentsText) : undefined, [search, block.argumentsText]);
	const matches = useMemo(() => search && view.result && !isError && !truncated ? searchMatches(output) : undefined,
		[search, view.result, isError, truncated, output]);
	const searchTime = search ? traceDuration(view) : undefined;
	const empty = !search && toolRow && !isTodo && emptyToolResult(view.result);
	const groupedTodo = block.groupedTodo === true;
	const rowLabel = isTodo ? t(groupedTodo ? "todoUpdateItem" : todoActions.get(action) ?? "progressTodo")
		: block.name === "session_request_history" ? t("readRequestHistory") : block.name;

	let statusClass = bashRun?.status === "partial" ? "partial" : bashRun?.status === "no-match" ? "idle" : isError ? "err" : done || waitingModel ? "ok" : running ? "run" : "idle";
	let statusLabel = showToolOutcome(visual) ? t(toolStateLabel[visual]) : "";
	const activityClass = running || visual === "queued" || visual === "background" ? "tool-live-flow" : undefined;
	// Read rows keep failure/cancellation feedback without displaying elapsed time.
	const readNotExecuted = abandoned && !done && !waitingModel;
	const readStats = statusLabel;
	const readLabel = t(block.skill ? "skillRead" : running ? "toolReadActive" : done && !isError ? "toolReadDone" : "readVerb");
	if (bashRun) statusLabel = bashRun.status === "partial" ? t("bashPartial", { ok: bashRun.completed, total: bashRun.steps.length }) : bashRun.status === "failed" ? t("bashFailed") : bashRun.status === "no-match" ? t("bashNoMatch") : statusLabel;
	else if (block.name === "bash" && isError) statusLabel = `${t("bashFailed")}${Number.isFinite(bashExit) ? ` · exit ${bashExit}` : ""}${bashDiagnostics.length ? ` · ${t("bashErrorCount", { n: bashDiagnostics.length })}` : ""}`;

	// Live and historical results share the native exit-code projection.
	const exitHint =
		nativeExitCode !== undefined && nativeExitCode !== 0
			? `exit ${nativeExitCode}`
			: "";
	// 成功的 bash 行不在头部写状态（参考样式与 29a 规则一致）；失败/运行/等待保留。
	const bashHeadStatus = block.name === "bash" && !isError && done && (!bashRun || bashRun.status === "done") ? "" : statusLabel;
	// 文本读取展开为统一 Tool Card：文件名头部集中放换行/原文/复制/全屏操作。
	const readCard = block.name === "read" && !imageReadNotice && !!targetPath;
	const readDisplayPath = targetPath ? displayReadPath(targetPath) : "";
	const readBase = readDisplayPath.split("/").at(-1) ?? "";
	const readDir = readDisplayPath.split("/").slice(0, -1).join("/");

	const copyArgs = (event: React.MouseEvent<HTMLButtonElement>) => {
		if (block.argumentsText) {
			let text = block.argumentsText;
			try { if (block.name === "bash") text = JSON.parse(text).command ?? text; } catch {}
			setCopyError(false);
			void copyText(text, event.currentTarget.ownerDocument).then(() => {
				setCopied(true); setTimeout(() => setCopied(false), 1200);
			}, () => { setCopied(false); setCopyError(true); });
		}
	};

	// Line numbers for the read code preview gutter (respect a read offset).
	const previewLineNumbers = (() => {
		const ls = visibleOutput.replace(/\r\n/g, "\n").split("\n");
		if (ls.at(-1) === "") ls.pop();
		let start = 1;
		try { const o = (JSON.parse(block.argumentsText ?? "{}") as { offset?: unknown }).offset; if (typeof o === "number" && o > 0) start = o; } catch { /* partial args number from 1 */ }
		return ls.map((_, i) => start + i);
	})();
	// Rendered in place *and* inside the zoom overlay — kept as one value so
	// the two views can never drift apart.
	const argsBlock = block.argumentsText && (!targetPath || zoomed) && (!compactBash || fullCommand || zoomed) ? (
				<div className="toolcall-args">
					{queryArgs ? <div className="search-tool-args">
						<div><span>query</span><CopyButton text={queryArgs.query} description={t("searchCopyQuery")} label /></div>
						<code>{queryArgs.query}</code>
						{queryArgs.limit !== undefined && <small>limit: {queryArgs.limit}</small>}
					</div> : toolRow || browser || acpDelegate ? <ToolArguments text={block.argumentsText} /> : targetPath ? (
						<button type="button" className="toolcall-read-path" title={targetPath} onClick={() => setZoomed(true)}>{displayReadPath(targetPath)}</button>
					) : block.name === "bash" && block.argumentsText.startsWith("{") ? (
						<div className="bash-command-preview"><TerminalCommand args={block.argumentsText} cwd={cwd} /></div>
					) : writePreview ? (
						writePreview.lang ? (
							<div className="toolcall-code">
								<Markdown text={fenceCodeBlock(writePreview.content, writePreview.lang)} />
							</div>
						) : (
							<pre>{writePreview.content}</pre>
						)
					) : (
						<pre>{block.argumentsText}</pre>
					)}
				</div>
	) : null;
	const todoArgsBlock = todoFailed && block.argumentsText ? <div className="toolcall-args"><TodoArguments text={block.argumentsText} /></div> : null;
	const fullOutputError = (view.result?.details as { fullOutputError?: string } | undefined)?.fullOutputError;
	const outputActions = (
		<div className="tool-card-actions">
			<CopyButton text={output} description={t(search ? "searchCopyResults" : "bashCopyOutput")} />
			{view.result?.toolOutputUrl ? <ToolOutputDownload url={view.result.toolOutputUrl} compact iconOnly={toolRow} /> : done && !truncated &&
				<button type="button" aria-label={t("toolOutputDownload")} title={t("toolOutputDownload")} onClick={() => downloadTextOutput(output, jsonPreview !== null)}><FiDownload aria-hidden="true" /></button>}
		</div>
	);
	const bodyRest = (
		<>
			{fullOutputError && <p role="status">{t("fullOutputSaveFailed")}: {fullOutputError}</p>}
			{nestedCalls && <details className="tool-nested-calls" open>
				<summary>{t("nestedToolCalls", { n: nestedCalls.calls.length })}</summary>
				{nestedCalls.calls.map(call => <details key={call.id} className="tool-nested-call">
					<summary><code>{call.name}</code>{call.status === "error" && <span className="err">{t("error")}</span>}</summary>
					{call.argumentsText && <pre>{call.argumentsText}</pre>}
					{call.error && <pre className="err">{call.error}</pre>}
				</details>)}
				{view.result && !nestedCalls.complete && <p>{t("nestedToolCallsIncomplete")}</p>}
			</details>}
			{block.name !== "read" && view.result?.toolOutputUrl && (!output || block.name === "bash") && <div className="toolcall-result-actions">
				{!output && <span>{t("toolOutputFileOnly")}</span>}
				<ToolOutputDownload url={view.result.toolOutputUrl} compact />
			</div>}
			{resultImages.map((url, index) => <div className="tool-image-preview" key={index}>
				<a href={url} target="_blank" rel="noreferrer" className="tool-result-image" aria-label={t("zoomCode")}><img src={url} alt={targetPath || t("toolResultImage")} loading="lazy" /></a>
				<div className="tool-image-actions"><a href={url} download={`generated-${index}.png`}>{t("downloadImage")}</a></div>
			</div>)}
			{empty && output.trim() && <small className="trace-meta">{output.trim()}</small>}
			{matches && <ToolSearchResults matches={matches} raw={output} outputUrl={view.result?.toolOutputUrl} />}
			{!matches && !empty && output.length > 0 && !imageReadNotice && (block.name === "bash" ? bashRun && bashView === "steps" ? <BashSteps run={bashRun} wrap={lineWrap} /> : bashDiagnostics.length > 0 ? <BashFailure diagnostics={bashDiagnostics} output={output} wrap={lineWrap} /> : <BashOutput output={output} wrap={lineWrap} cwd={differentCommandDirectory(block.argumentsText, cwd) ?? ""} searchOutput={searchOutputKind(block.argumentsText)} command={commandDisplay?.command ?? ""} /> : block.skill && readCard && isMarkdown && !isError ? <SkillReadPreview path={block.skill.path} source={output} lines={outputLines.length} /> : (
				<div className={`toolcall-output${readCard ? " toolcall-read-card tool-card" : ""}`}>
					{readCard && <div className="read-card-head tool-card-head">
						<UiIcon name="file" />
						<strong>{readBase}</strong>
						{readDir && <span className="read-card-dir" title={targetPath ?? undefined}>{readDir}</span>}
						<div className="tool-card-actions">
							{isMarkdown && !isError && (
								<button
									type="button"
									className="toolcall-md-toggle"
									title={markdownPreview ? t("showMarkdownSource") : t("showMarkdownPreview")}
									onClick={() => setMarkdownPreview((v) => !v)}
								>
									{markdownPreview ? t("readRaw") : t("showMarkdownPreview")}
								</button>
							)}
							{codeLang && (
								<button type="button" className="toolcall-wrap" aria-pressed={lineWrap} onClick={() => setLineWrap((value) => !value)}><UiIcon name="wrap" />{t("toolWrap")}</button>
							)}
							<CopyButton text={readCodeText} />
							<button type="button" className="read-card-zoom" aria-label={t("zoomCode")} title={t("zoomCode")} onClick={() => setZoomed(true)}><UiIcon name="maximize" /></button>
						</div>
					</div>}
					{toolRow && (isError || truncated) && <div className="toolcall-output-label">{isError && <span className="tool-output-error"><FiAlertCircle aria-hidden="true" />{jsonResult?.error || t("errorOutput")}</span>}{truncated && <span>{t("toolOutputTruncated")}</span>}</div>}
					{!toolRow && !readCard && <div className="toolcall-output-label">
						{isError ? t("errorOutput") : t("output")}
						{running && (
							<RunningIndicator />
						)}
						<span className="toolcall-output-spacer" />
						{truncated && <span>{t("toolOutputTruncated")}</span>}
						{outputActions}
						{codeLang && (
							<button type="button" className="toolcall-wrap" aria-pressed={lineWrap} onClick={() => setLineWrap((value) => !value)}><UiIcon name="wrap" />{t("toolWrap")}</button>
						)}
						{isMarkdown && !isError && (
							<button
								type="button"
								className="toolcall-md-toggle"
								title={
									markdownPreview
										? t("showMarkdownSource")
										: t("showMarkdownPreview")
								}
								onClick={() => setMarkdownPreview((v) => !v)}
							>
								{markdownPreview ? t("readRaw") : t("showMarkdownPreview")}
							</button>
						)}
					</div>}
					{editDiff ? (
						<DiffView diff={editDiff} lang={editLang} path={editPath} />
					) : isMarkdown && markdownPreview && !isError ? (
						<div className="toolcall-markdown tool-card-content">
							{markdownRead && markdownRead.fields.length > 0 && <dl className="toolcall-frontmatter">{markdownRead.fields.map(({ name, value }) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}
							<Markdown text={markdownRead?.body ?? visibleOutput} />
						</div>
					) : codeLang ? (
						<div className={`toolcall-code numbered${lineWrap ? "" : " no-wrap"}${readCard ? " tool-card-content" : ""}`}>
							{highlightLines(readCodeLines.join("\n"), codeLang).map((html, i) => (
								<div className="read-code-line" key={previewLineNumbers[i] ?? i}>
									<span className="read-code-num" aria-hidden="true">{previewLineNumbers[i]}</span>
									{/* biome-ignore lint: highlightLines only ever returns hljs's own escaped/span-wrapped output (see hljs-lite.ts), never raw input. */}
									<code className="read-code-text hljs" style={{ "--read-indent": `${readIndentColumns(readCodeLines[i] ?? "")}ch` } as CSSProperties} dangerouslySetInnerHTML={{ __html: html || "\u200b" }} />
								</div>
							))}
						</div>
					) : jsonPreview !== null ? (
						<pre className="tool-card-content"><code className="tool-json-syntax" dangerouslySetInnerHTML={{ __html: highlightLine(visibleOutput, "json") }} /></pre>
					) : (
						<pre className="tool-card-content">{readCodeText}</pre>
					)}
					{block.name !== "bash" && outputLines.length > READ_PREVIEW_LINES && <button type="button" aria-expanded={expanded || zoomed} className="toolcall-output-more tool-card-footer" onClick={() => setExpanded((value) => !value)}>{expanded || zoomed ? <FiChevronUp aria-hidden="true" /> : <FiChevronDown aria-hidden="true" />}{expanded || zoomed ? t("collapseCode") : t("expandAllLines", { n: outputLines.length })}</button>}
				</div>
			))}
		</>
	);
	const bodyContent = (<>{todoArgsBlock ?? argsBlock}{bodyRest}</>);

	return (
		<div data-tool-state={visual} data-tool-call-id={browser || toolRow ? block.id : undefined} className={browser ? "change-card browser-progress" : toolRow ? `change-card transcript-tool generic-tool${search ? " search-tool-card" : ""}${isTodo ? " todo-tool-row" : ""} ${statusClass}${open && !(todoItems || todoEmpty) ? " tool-card" : ""}` : `toolcall ${block.name === "read" ? `toolcall-read${block.skill ? " toolcall-skill" : ""}` : ""} ${statusClass} ${block.name === "bash" ? "toolcall-bash" : ""} ${bashRun ? "toolcall-steps" : ""} ${bashDiagnostics.length ? "toolcall-diagnostics" : ""} ${quietDelegate ? "toolcall-delegate-quiet" : ""}`} onMouseEnter={() => notifyToolHover(block.id)} onMouseLeave={() => notifyToolHover(null)}>
			{browser ? <>
				<button type="button" className="tool-step-head" aria-expanded={open} onClick={() => setOpen(!open)}>
					<FiGlobe className="browser-step-icon" aria-hidden="true" />
					<strong className={activityClass}>{browser}</strong>
					{browserSubject && <span className="browser-progress-target" title={browserSubject}>{browserSubject}</span>}
					{(browserTimeout || statusLabel) && <small className="tool-step-state failed">{browserTimeout ? t("browserResponseTimeout") : statusLabel}</small>}
					<FiChevronRight className={open ? "open" : ""} aria-hidden="true" />
				</button>
				{open && browserTimeout && <p className="browser-progress-update"><strong>{t("browserResponseTimeout")}</strong></p>}
				{running && output.trim() && <div className="browser-progress-update">{output.trim().split("\n").filter(Boolean).at(-1)?.slice(0, 240)}</div>}
			</> : toolRow ? (
				<ToolCardHeader open={open} disabled={todoEmpty} onToggle={() => setOpen(!open)} trailing={<>
					{statusLabel && <span className="toolcall-status">{running && <RunningIndicator />}{statusLabel}{exitHint && <em className="toolcall-exit">{exitHint}</em>}</span>}
					{open && output && !todoItems && !todoEmpty && outputActions}
				</>}>
						<span className={`change-state ${statusClass === "ok" ? "done" : statusClass}`} aria-hidden="true"><span className="change-state-icon">{isTodo ? <UiIcon name="checklist" /> : search ? <UiIcon name="search" /> : toolIcon(block.name)}</span></span>
						<span className={`change-verb ${isTodo ? "todo-action-label" : ""} ${activityClass ?? ""}`} title={isTodo ? rowLabel : block.name}>{rowLabel}</span>
						{search && !open && queryArgs && <span className="search-query-preview" title={queryArgs.query}>{queryArgs.query}</span>}
						{matches && <small className="trace-badge">{matches.length ? t(matches.length === 1 ? "searchOneHit" : "searchHitCount", { n: matches.length }) : t("traceEmpty")}</small>}
						{searchTime !== undefined && <TraceDuration ms={searchTime} />}
						{empty && <small className="trace-badge" title={output.trim()}>{t("traceEmpty")}</small>}
						{todoItems && (groupedTodo || action !== "get") && <TodoProgress done={completedTodos} total={todoItems.length} />}
						{todoEmpty && <small className="todo-row-count">{t("todoNoList")}</small>}
						{!isTodo && action && <code title={action}>{action}</code>}
				</ToolCardHeader>
			) : commandDisplay ? <BashCommandHeader command={commandDisplay.command} original={command!} directory={commandDisplay.directory ?? differentCommandDirectory(block.argumentsText, cwd)} running={isBashRunning} status={bashHeadStatus} full={fullCommand} onFull={() => { setFullCommand((value) => !value); setOpen(true); }}>
				{bashRun && <span className="bash-view-switch"><button type="button" className={bashView === "steps" ? "active" : ""} onClick={() => setBashView("steps")}>{t("bashSteps")}</button><button type="button" className={bashView === "raw" ? "active" : ""} onClick={() => setBashView("raw")}>{t("bashRaw")}</button></span>}
			</BashCommandHeader> : targetPath ? (
			<button type="button" className="toolcall-head toolcall-read-head" aria-expanded={open} aria-label={block.skill ? `${t("skillRead")} ${block.skill.name}` : `${readLabel} ${displayReadPath(targetPath)}`} onClick={() => setOpen(!open)}>
				<span className={`toolcall-read-state ${statusClass}`} aria-hidden="true">
					{statusClass === "run" ? <RunningIndicator /> : statusClass === "err" ? "✗" : readNotExecuted ? "−" : null}
				</span>
				<span className="toolcall-read-icon" aria-hidden="true"><UiIcon name={imageReadNotice ? "image" : "file"} /></span>
				<span className="toolcall-read-title"><span className={activityClass}>{readLabel}</span><code title={block.skill?.name ?? targetPath}>{block.skill && <FiSquare className="skill-badge-icon" aria-hidden="true" />}<span>{block.skill ? block.skill.name : toolPathLabel(displayReadPath(targetPath), displayReadPath(cwd))}</span></code></span>
				{readStats && <span className="toolcall-read-stats">{readStats}</span>}
			</button>
			) : (
			<button type="button" className="toolcall-head" aria-expanded={open} onClick={() => setOpen(!open)}>
				<span className="toolcall-icon" aria-hidden="true">{toolIcon(block.name)}</span>
				{compactBash ? <code className="bash-head-command" title={command ?? ""}>{displayBashCommand(command!, cwd)}</code> : <span className="toolcall-name" title={block.name}><span className={activityClass}>{block.name}</span>{action && <small className="toolcall-action" title={action}>action: {action}</small>}</span>}
				{compactBash && output && <span className="bash-head-count">{t("toolLineCount", { n: outputLines.length })}</span>}
				<span className="toolcall-status">
					{running && !quietDelegate && <RunningIndicator />}
					{quietDelegate && (statusClass === "run" ? <RunningIndicator /> : statusClass === "err" ? <FiX aria-hidden="true" /> : null)}
					{statusLabel}

					{exitHint && <em className="toolcall-exit">{exitHint}</em>}
				</span>
			</button>
			)}
			{open && todoItems && <TodoItems items={todoItems} />}
			{open && todoConflict && (
				<div className="toolcall-body change-card-body tool-card-content todo-conflict">
					<p className="tool-output-error"><FiAlertCircle aria-hidden="true" />{todoConflict.error}{todoConflict.revision !== undefined && <span className="todo-conflict-revision"> · {t("todoCurrentRevision", { revision: todoConflict.revision })}</span>}</p>
					{todoArgsBlock}
					<div className="todo-current-list">
						<span className="toolcall-section-label">{t("todoCurrentList")}</span>
						<TodoItems items={todoConflict.items} />
					</div>
					<details className="todo-raw-output">
						<summary><FiChevronRight aria-hidden="true" />{t("todoRawOutput", { n: outputLines.length })}</summary>
						{bodyRest}
					</details>
				</div>
			)}
			{open && todoPlainError && (
				<div className="toolcall-body change-card-body tool-card-content todo-conflict">
					<p className="tool-output-error"><FiAlertCircle aria-hidden="true" />{todoPlainError}</p>
					{todoArgsBlock}
				</div>
			)}
			{open && !todoEmpty && !todoItems && !todoConflict && !todoPlainError && (
				<div className={`toolcall-body ${toolRow ? "change-card-body tool-card-content" : ""} ${expanded ? "expanded" : ""}`}>
					{browser ? <div className="browser-detail-head">
						{argsBlock}
						<span className="delegate-tool-actions"><button type="button" onClick={copyArgs}><FiCopy />{t(copyError ? "copyFailed" : copied ? "copied" : "copyArgs")}</button><button type="button" onClick={() => setZoomed(true)}><FiMaximize2 />{t("zoomCode")}</button></span>
					</div> : quietDelegate && <div className="delegate-tool-actions"><button type="button" onClick={copyArgs}><FiCopy />{t(copyError ? "copyFailed" : copied ? "copied" : "copyArgs")}</button><button type="button" onClick={() => setZoomed(true)}><FiMaximize2 />{t("zoomCode")}</button></div>}
					{browser ? bodyRest : bodyContent}
				</div>
			)}
			{nestedCalls?.calls.filter(call => call.skill).map(call => <details key={call.id} className="tool-nested-call" data-parent-tool-call-id={block.id}>
				<summary>◇ {t("skillRead")} · {call.skill!.name} · {call.status === "unfinished" ? (view.result || !view.streaming ? t("cancelled") : t("running")) : call.status === "error" ? t("error") : t("done")}</summary>
				<code>{call.skill!.path}</code><pre>{call.argumentsText}</pre>{call.error && <p>{call.error}</p>}
			</details>)}
			{zoomed && (
				// biome-ignore lint/a11y/useKeyWithClickEvents: Esc is handled on window
				<div className="modal-backdrop" onClick={() => setZoomed(false)}>
					{/* biome-ignore lint/a11y/useKeyWithClickEvents: backdrop-only affordance */}
					<div
						className="toolcall-zoom"
						role="dialog"
						aria-modal="true"
						onClick={(e) => e.stopPropagation()}
					>
						<div className="toolcall-zoom-head">
							<span className="toolcall-icon">{toolIcon(block.name)}</span>
							<span className="toolcall-name">{block.name}</span>
							<span className="toolcall-spacer" />
							<button
								type="button"
								className="toolcall-zoom-close"
								title={t("closeZoom")}
								onClick={() => setZoomed(false)}
							>
								<FiX />
							</button>
						</div>
						<div className="toolcall-body toolcall-zoom-body">{bodyContent}</div>
					</div>
				</div>
			)}
		</div>
	);
}

/** Pretty-print a bash tool call's arguments as a terminal line. */
function TerminalCommand({ args, cwd }: { args: string; cwd: string }) {
	let parsed: { command?: string; timeout?: number } | null = null;
	try {
		parsed = JSON.parse(args) as { command?: string; timeout?: number };
	} catch {
		return <pre>{args}</pre>;
	}
	if (typeof parsed.command !== "string") return <pre>{args}</pre>;
	return (
		<div className="termline">
			<span className="termline-icon">$</span>
			<code title={parsed.command}>{displayBashCommand(parsed.command, cwd)}</code>
			{typeof parsed.timeout === "number" && (
				<span className="termline-timeout"><UiIcon name="timer" /> {parsed.timeout}s</span>
			)}
		</div>
	);
}

/** Numbered plain output stays text-only; path styling never interprets HTML. */
function BashSteps({ run, wrap }: { run: BashStepRun; wrap: boolean }) {
	const t = useChatT();
	const [selected, setSelected] = useState<number | null>(() => run.steps.findIndex((step) => step.state === "failed"));
	return <div className="bash-steps">{run.steps.map((step, index) => {
		const visible = selected === index;
		const symbol = step.state === "done" ? "✓" : step.state === "failed" ? "×" : step.state === "running" ? "⋯" : "–";
		return <div key={`${step.label}-${index}`} className={`bash-step ${step.state}`}>
			<button type="button" className="bash-step-head" aria-expanded={visible} onClick={() => setSelected(visible ? null : index)}>
				<span className="bash-step-index">{index + 1}</span><span className="bash-step-icon">{symbol}</span>
				<strong>{step.label}</strong><code title={step.command}>{step.command}</code>
				<span className="bash-step-count">{step.state === "no-match" ? t("bashNoMatch") : step.state === "skipped" ? t("bashSkipped") : step.state === "failed" ? run.exitCode !== undefined ? `exit ${run.exitCode}` : t("bashFailed") : step.state === "running" ? t("running") : t("toolLineCount", { n: step.lineCount })}</span>
				<FiChevronRight className={visible ? "open" : ""} />
			</button>
			{visible && <div className={`bash-step-detail ${wrap ? "wrap" : ""}`}><div className="bash-step-command">$ {step.command}</div><pre>{step.output ? step.output.split("\n").map((line, lineIndex, lines) => <span key={lineIndex} className={isLikelyErrorLine(line) ? "error" : ""}>{line}{lineIndex < lines.length - 1 ? "\n" : ""}</span>) : t(step.state === "no-match" ? "bashNoMatch" : "waitingOutput")}</pre></div>}
		</div>;
	})}</div>;
}

function BashFailure({ diagnostics, output, wrap }: { diagnostics: ReturnType<typeof parseBashDiagnostics>; output: string; wrap: boolean }) {
	const t = useChatT();
	const [raw, setRaw] = useState(false);
	return <div className="bash-failure">
		<div className="bash-failure-list">{diagnostics.map((item, index) => <div key={`${item.path}:${item.line}:${index}`} className="bash-failure-line"><button type="button" onClick={() => window.dispatchEvent(new CustomEvent("pi-harness:open-tool-file", { detail: item }))}>{item.path}:{item.line}{item.column ? `:${item.column}` : ""}</button><span>{item.message}</span></div>)}</div>
		<button type="button" className="bash-failure-toggle" onClick={() => setRaw((value) => !value)}>{raw ? t("collapseCode") : t("bashShowRaw")}</button>
		{raw && <pre className={wrap ? "wrap" : ""}>{output}</pre>}
	</div>;
}

function BashOutput({ output, wrap, cwd, searchOutput, compact = false, command = "" }: { output: string; wrap: boolean; cwd: string; searchOutput: "standalone" | "mixed" | "none"; compact?: boolean; command?: string }) {
	const t = useChatT();
	const [all, setAll] = useState(false);
	const scroller = useRef<HTMLDivElement>(null);
	const [overflow, setOverflow] = useState(false);
	useEffect(() => {
		const node = scroller.current;
		if (!node) return;
		const update = () => setOverflow(!wrap && node.scrollWidth - node.clientWidth - node.scrollLeft > 1);
		const observer = new ResizeObserver(update);
		observer.observe(node); node.addEventListener("scroll", update); update();
		return () => { observer.disconnect(); node.removeEventListener("scroll", update); };
	}, [output, all, wrap]);
	const lines = output.replace(/\r\n/g, "\n").split("\n");
	if (lines.at(-1) === "") lines.pop();
	const gitSummary = gitStatusSummary(command, lines);
	const visible = gitSummary && !all && lines.length > 6 ? [0, 1, 2, lines.length - 3, lines.length - 2, lines.length - 1] : selectVisibleOutputLines(lines, all);
	const errorCount = lines.filter(isLikelyErrorLine).length;
	const hasGap = visible.some((index, position) => position > 0 && index > visible[position - 1] + 1);
	return <div className="bash-output">
		{gitSummary ? <div className="bash-output-label bash-git-summary"><span>git status · {t("bashStatusFiles", { n: gitSummary.files })}</span>{gitSummary.added > 0 && <span className="git-added">· {t("bashStatusAdded", { n: gitSummary.added })}</span>}{gitSummary.modified > 0 && <span className="git-modified">· {t("bashStatusModified", { n: gitSummary.modified })}</span>}{gitSummary.deleted > 0 && <span className="git-deleted">· {t("bashStatusDeleted", { n: gitSummary.deleted })}</span>}{gitSummary.conflicts > 0 && <span className="git-deleted">· {t("bashStatusConflicts", { n: gitSummary.conflicts })}</span>}</div> : !compact && <div className="bash-output-label"><span>{t("output")} · {t("toolLineCount", { n: lines.length })}{errorCount > 0 ? ` · ${t("bashLikelyErrorLines", { n: errorCount })}` : ""}</span>{cwd && <span title={cwd}>{t("toolRelativeTo", { path: cwd })}</span>}</div>}
		<div ref={scroller} className={`bash-output-lines ${wrap ? "wrap" : ""} ${overflow ? "has-overflow" : ""}`}>{visible.map((index, position) => {
			const rawLine = lines[index];
			const { number: lineNumber, text: line } = numberedOutputLine(rawLine, index, searchOutput === "mixed" ? "mixed" : searchOutput === "standalone");
			const path = /^(?:[.~/\w-]+\/)*[.\w-]+(?:\.[\w-]+)$/.test(line);
			const split = path ? line.lastIndexOf("/") + 1 : 0;
			const git = gitSummary ? gitStatusLine(line) : null;
			return <Fragment key={index}>{position > 0 && index > visible[position - 1] + 1 && <button type="button" className="bash-output-gap bash-output-gap-button" onClick={() => setAll(true)}>⋯ {t("toolMoreLines", { n: index - visible[position - 1] - 1 })}</button>}<div className={`bash-output-line${git ? " git-row" : ""}${isLikelyErrorLine(rawLine) ? " error" : ""}`}><span className="bash-line-number">{lineNumber}</span>{git ? <><span className={`bash-git-status git-${git.kind}`}>{git.status}</span><span className="bash-line-text">{git.path}</span></> : <span className="bash-line-text">{path ? <><span className="bash-path-dir">{line.slice(0, split)}</span><span className={split ? "bash-path-file" : "bash-root-file"}>{line.slice(split)}</span></> : <OutputColor text={line || " "} />}</span>}</div></Fragment>;
		})}</div>
		{lines.length > (gitSummary ? 6 : 8) && (all || !hasGap) && <button type="button" className="bash-output-more" onClick={() => setAll((value) => !value)}>{all ? t("collapseCode") : t("toolMoreLines", { n: lines.length - visible.length })}</button>}
	</div>;
}
