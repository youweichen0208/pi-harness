import { workspaceFilePath } from "../workspace-file-path";
import { useFileDocument } from "../use-file-document";
import type { FileIdentity } from "../file-document";
import { UiIcon } from "./UiIcon";
import type { CurrentFileContext, ReadCurrentFile, SaveCurrentFile } from "../current-file";
import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, MutableRefObject } from "react";
import {
	FiArrowLeft,
	FiAtSign,
	FiCheck,
	FiCornerDownLeft,
	FiDownload,
	FiEdit2,
	FiEye,
	FiGitPullRequest,
	FiMoreHorizontal,
	FiPaperclip,
	FiPlay,
	FiSave,
	FiZoomIn,
	FiZoomOut,
} from "react-icons/fi";
import type { ClientMessage, FileContent, ServerMessage } from "../types";
import { SqlitePreview } from "./SqlitePreview";
import { CodeFileEditor, lineNumberStyle } from "./CodeFileEditor";
import { RichMarkdownEditor } from "./RichMarkdownEditor";
import { DocumentReading, DocumentToolbarSlot, documentChips, useReadingText } from "./DocumentReading";
import { DocumentHeader, DocumentLayout } from "./WikiDocumentModal";
import { WikiTitleEditor } from "./WikiTitleEditor";
import { UnsavedChangesDialog } from "./UnsavedChangesDialog";
import { wikiMetadata } from "../wiki-document";
import { findWikiHeading, wikiAnchor } from "../wiki-location";
import { Markdown } from "./Markdown";
import { highlightLines, langFromPath } from "../hljs-lite";
import { useT } from "../i18n";
import { getClientId } from "../use-chat";
import { markdownImageUrl } from "../markdown-image";
import { downloadFile } from "../download";
import { withToken } from "../auth-token";
import { CODE_THEME_EVENT, getCodeTheme, setCodeTheme, type CodeTheme } from "../code-appearance";
import { fileDiffMarkers } from "../file-diff-markers";
import { usePlaygroundHost } from "../playground-context";
import { runKey, startRun } from "../playground-run-store";
import { PlaygroundResult } from "./PlaygroundRun";

/** Cap rendered lines so a pathological file can't freeze the panel. */
const MAX_PREVIEW_LINES = 5000;
let filePreviewScmRequestId = -5000;

export type PreviewFile = FileIdentity;

export type FileNavigationGuard = (action: () => void) => void;

interface FilePreviewProps {
	codeWorkspace?: boolean;
	/** Single-document dialogs save on idle and before leaving. */
	autoSave?: boolean;
	/** Single-document dialog: render the shared DocumentReading canvas instead of the preview chrome. */
	dialog?: boolean;
	/** Dialog only: hand an internal link target back to the host, which reopens the dialog there. */
	onOpenTarget?: (path: string) => void;
	contextReader?: MutableRefObject<ReadCurrentFile | null>;
	/** 发送即保存：提交携带当前文件的消息前，把未保存草稿落盘。 */
	contextSaver?: MutableRefObject<SaveCurrentFile | null>;
	onContextChange?: (context: CurrentFileContext | null) => void;
	result: Extract<ServerMessage, { type: "file_result" }> | null;
	guard: MutableRefObject<FileNavigationGuard | null>;
	disabled: boolean;
	connected: boolean;
	file: PreviewFile;
	/** Latest server content, matched by workspace, path and request id. */
	content: FileContent | null;
	send: (msg: ClientMessage) => boolean;
	/** Add the selected line range as a "lines" attachment to the chat input. */
	onAddLines: (path: string, name: string, start: number, end: number) => void;
	/** Attach the whole file (inline content / path reference) like the row buttons. */
	onAttach: (path: string, name: string, mode: "inline" | "reference") => void;
	onClose: () => void;
	fileChanged?: { path: string } | null;
	scmData?: Extract<ServerMessage, { type: "scm_data" }> | null;
	scmDirty?: number;
}

/** 1-based inclusive line range. */
interface Range {
	start: number;
	end: number;
}

export const FilePreviewContent = memo(function FilePreviewContent(props: FilePreviewProps) {
	const t = useT();
	if (props.file.evidence) return <EvidencePreview {...props} />;
	const location = workspaceFilePath(props.file.cwd, props.file.path);
	if (!location.outside) return <WorkspaceFilePreviewContent {...props} />;
	const reason = t("fileOutsideWorkspace");
	return <div className="fp-embedded"><div className="fp">
		<DocumentHeader><div className="fp-title-row">
			{!props.dialog && <button className="fp-back" aria-label={t("backToFiles")} title={t("backToFiles")} onClick={props.onClose}>←</button>}
			<span className="fp-file-path" title={location.fullPath}>{location.fullPath}</span>
			<div className="fp-header-actions">
				<div className="fp-view-switch" role="group" aria-label={t("fileViewMode")} title={reason}>
					<button type="button" disabled title={reason}>{t("fileViewPreview")}</button>
					<button type="button" disabled title={reason}>{t("fileViewSource")}</button>
				</div>
				<button type="button" className="fp-header-action fp-reference" disabled={props.disabled} onClick={() => props.onAttach(props.file.path, props.file.name, "reference")}>@{t("fileReference")}</button>
			</div>
		</div></DocumentHeader>
		<div className="fp-empty" role="status">{reason}</div>
	</div></div>;
});

function EvidencePreview({ file, send, connected, disabled, content, result, onClose }: FilePreviewProps) {
	const t = useT();
	const { document, loaded, loading, error } = useFileDocument(file, send, false, connected, disabled, content, result);
	const evidence = loaded?.evidence;
	const firstLine = loaded?.startLine ?? 1;
	const highlight = useRef<HTMLDivElement>(null);
	const html = useMemo(() => loaded && !loading && !error
		? highlightLines(loaded.text, langFromPath(loaded.name)).slice(0, loaded.lines) : [], [loaded, loading, error]);
	useLayoutEffect(() => { highlight.current?.scrollIntoView({ block: "center" }); }, [html]);
	const path = evidence ? `${evidence.sourceName}/${evidence.path}:${evidence.startLine}${evidence.endLine > evidence.startLine ? "–" + evidence.endLine : ""}` : t("evidencePreview");
	return <div className="fp-embedded fp-evidence"><div className="fp">
		<div className="fp-title-row">
			<button type="button" className="fp-back" aria-label={t("backToFiles")} title={t("backToFiles")} onClick={onClose}>←</button>
			<span className="fp-file-path" title={path}>{path}</span>
			<span className="fp-header-actions">{t("fileReadOnly")}</span>
		</div>
		{error ? <div className="fp-empty" role="alert">
			{t(error.code === "stale_evidence" ? "evidenceStale" : "evidenceUnavailable")}
			<button type="button" className="btn" disabled={!connected || disabled} onClick={document.reload}>{t("fileReload")}</button>
		</div> : !evidence || loading ? <div className="fp-empty" role="status">{t("loading")}</div> :
			<div className="fp-code no-wrap" tabIndex={0} role="region" aria-label={path}>{html.map((line, index) => {
				const n = firstLine + index;
				const cited = n >= evidence.startLine && n <= evidence.endLine;
				return <div key={n} ref={n === (file.evidence?.line ?? evidence.startLine) ? highlight : undefined} data-line={n} className={`fp-line${cited ? " from-tool" : ""}`}>
					<span className="fp-num">{n}</span>
					<span className="fp-code-text hljs" dangerouslySetInnerHTML={{ __html: line || "\u200b" }} />
				</div>;
			})}</div>}
	</div></div>;
}

const WorkspaceFilePreviewContent = memo(function WorkspaceFilePreviewContent({
	result, guard, disabled, connected, contextReader, contextSaver, onContextChange, autoSave = false,
	codeWorkspace = false,
	/** The single-document dialog renders the shared reading canvas instead of the preview chrome. */
	dialog,
	onOpenTarget,
	file,
	content,
	send,
	onAddLines,
	onAttach,
	onClose,
	fileChanged,
	scmData,
	scmDirty,
}: FilePreviewProps) {
	const t = useT();
	const location = workspaceFilePath(file.cwd, file.path);
	const { document, loaded, draft, loading, status, error: documentError, conflict, leave, savedAt, remoteText, readRevision } = useFileDocument(file, send, autoSave, connected, disabled, content, result, fileChanged);
	const [localError, setError] = useState("");
	const error = documentError ? documentError.message ?? t(documentError.kind === "offline" ? "fileOffline" : "fileSaveFailed") : localError;
	const dirty = document.dirty, eligible = document.eligible, externalChanged = remoteText !== null;
	const setDraft = document.edit, requestContent = document.reload, saveEditing = document.save;
	const [sel, setSel] = useState<Range | null>(null);
	const [dragging, setDragging] = useState(false);
	const [added, setAdded] = useState(false);
	// Editable files retain their visual formatting while accepting input.
	const [editing, setEditing] = useState(true);
	// Markdown preview renders the current draft.
	const [markdownPreview, setMarkdownPreview] = useState(true);
	const [diffMode, setDiffMode] = useState<"git" | "external" | null>(null);
	const [gitChanged, setGitChanged] = useState(false);
	const [gitDiff, setGitDiff] = useState("");
	const [gitUntracked, setGitUntracked] = useState(false);
	const [diffLoading, setDiffLoading] = useState(false);
	const [selectionAnchor, setSelectionAnchor] = useState<{ x: number; y: number } | null>(null);
	// Code lines scroll horizontally unless the user enables wrapping.
	const [wrap, setWrap] = useState(false);
	const [codeTheme, setCodeThemeState] = useState(getCodeTheme);
	const [toolbarHost, setToolbarHost] = useState<HTMLElement | null>(null);
	const layout = useContext(DocumentLayout);
	const article = useRef<HTMLElement>(null);
	// A link inside the document saves the draft (or raises the leave prompt) and then hands the
	// target to the host, which closes this dialog and reopens it on that document.
	const openDialogLink = (href: string) => {
		let reference = href;
		try { if (href.startsWith("#wiki=")) reference = decodeURIComponent(href.slice(6)); } catch { return; }
		if (!reference.trim() || /^https?:|^mailto:/i.test(reference)) return;
		const target = resolveRelativePath(file.path, reference.split("#")[0]);
		if (!target || target === file.path) {
			const anchor = wikiAnchor(reference)?.anchor;
			if (article.current && anchor) findWikiHeading(article.current, anchor)?.scrollIntoView({ block: "start" });
			return;
		}
		guard.current?.(() => onOpenTarget?.(target));
	};
	useEffect(() => {
		const sync = () => setCodeThemeState(getCodeTheme());
		window.addEventListener(CODE_THEME_EVENT, sync);
		return () => window.removeEventListener(CODE_THEME_EVENT, sync);
	}, []);
	// Zoom scales code/editor/hex and the rendered Markdown.
	const [zoom, setZoom] = useState(100);
	const anchorRef = useRef(0);
	const draggingRef = useRef(false);
	const addedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	const statusReqId = useRef(0);
	const diffReqId = useRef(0);
	useEffect(() => {
		setSel(null); setEditing(document.canEdit); setMarkdownPreview(true); setDiffMode(null); setError("");
	}, [readRevision]);
	useEffect(() => { setSel(null); }, [savedAt]);
	useLayoutEffect(() => {
		guard.current = document.guard;
		if (contextReader) contextReader.current = document.readContext;
		if (contextSaver) contextSaver.current = document.saveContext;
		return () => { guard.current = null; if (contextReader) contextReader.current = null; if (contextSaver) contextSaver.current = null; };
	}, [document, guard, contextReader, contextSaver]);
	useLayoutEffect(() => { onContextChange?.(document.context); }, [document, eligible, dirty, onContextChange]);
	useLayoutEffect(() => () => onContextChange?.(null), [onContextChange]);
	useEffect(() => {
		if (disabled || !connected) return;
		statusReqId.current = --filePreviewScmRequestId;
		send({ type: "scm_status", reqId: statusReqId.current });
	}, [file.path, file.cwd, scmDirty, fileChanged, disabled, connected, send]);
	useEffect(() => {
		if (scmData?.cwd !== file.cwd) return;
		if (scmData.kind === "status" && scmData.reqId === statusReqId.current) {
			const changed = !!scmData.ok && !!scmData.files?.some((entry) => entry.path.replaceAll("\\", "/") === file.path);
			setGitChanged(changed);
			if (!changed) { setGitDiff(""); setGitUntracked(false); }
		} else if (scmData.kind === "filediff" && scmData.reqId === diffReqId.current) {
			setDiffLoading(false);
			setGitUntracked(!!scmData.ok && !!scmData.untracked && scmData.untrackedKind === "text");
			setGitDiff(scmData.ok ? [scmData.stagedText, scmData.worktreeText, scmData.untrackedText].filter(Boolean).join("\n") : scmData.error ?? "");
		}
	}, [scmData, file.cwd, file.path]);
	useEffect(() => {
		if (!gitChanged || disabled || !connected || !loaded || loaded.kind !== "text") return;
		diffReqId.current = --filePreviewScmRequestId;
		send({ type: "scm_filediff", reqId: diffReqId.current, path: file.path });
	}, [gitChanged, scmDirty, fileChanged, loaded?.version, disabled, connected, file.path, send]);
	const readingText = useReadingText(file.path, dialog ? draft : "", loaded?.text ?? "", dirty);
	const metadata = useMemo(() => dialog ? wikiMetadata(readingText) : undefined, [dialog, readingText]);
	const diffMarkers = useMemo(() => gitUntracked
		? new Map((loaded?.text.split("\n") ?? []).map((_, index) => [index + 1, "added" as const]))
		: fileDiffMarkers(gitDiff), [gitDiff, gitUntracked, loaded?.text]);

	// End drag selection on mouseup anywhere.
	useEffect(() => {
		const up = () => {
			draggingRef.current = false;
			setDragging(false);
		};
		window.addEventListener("mouseup", up);
		return () => {
			window.removeEventListener("mouseup", up);
			if (addedTimer.current) clearTimeout(addedTimer.current);
		};
	}, []);

	const lines = useMemo(() => {
		if (!loaded) return [];
		const parts = loaded.text.split("\n");
		// Trailing newline → empty phantom line; drop it so line numbers match
		// what the server counts.
		if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
		return parts.slice(0, MAX_PREVIEW_LINES);
	}, [loaded]);

	// Syntax colors for the plain-text view. Highlighting the file in one
	// pass (rather than per line) keeps block comments and multi-line strings
	// colored across every line they span — see highlightLines(). Memoized
	// because this runs over up to MAX_PREVIEW_LINES lines and the panel
	// re-renders on every line-selection drag.
	const codeHtml = useMemo(() => {
		const lang = langFromPath(file.name);
		if (!lang || lines.length === 0) return null;
		return highlightLines(lines.join("\n"), lang);
	}, [lines, file.name]);

	const lineCount = loaded?.lines ?? 0;
	const truncatedLines = lineCount > MAX_PREVIEW_LINES;

	const selectLine = (line: number, extend: boolean) => {
		if (extend) {
			const anchor = anchorRef.current > 0 ? anchorRef.current : line;
			setSel({
				start: Math.min(anchor, line),
				end: Math.max(anchor, line),
			});
		} else {
			anchorRef.current = line;
			setSel({ start: line, end: line });
		}
	};

	const addToChat = () => {
		if (!sel) return;
		onAddLines(file.path, file.name, sel.start, sel.end);
		setAdded(true);
		if (addedTimer.current) clearTimeout(addedTimer.current);
		addedTimer.current = setTimeout(() => setAdded(false), 1400);
	};
	const requestGitDiff = () => {
		if (!gitChanged || disabled) return;
		setDiffMode("git");
		setDiffLoading(true);
		diffReqId.current = --filePreviewScmRequestId;
		if (!send({ type: "scm_filediff", reqId: diffReqId.current, path: file.path })) setDiffLoading(false);
	};
	const captureMarkdownSelection = (target: EventTarget, root: HTMLElement) => {
		if (!(target instanceof Element) || !target.closest(".fp-markdown")) return;
		const selection = window.getSelection();
		if (!selection || selection.isCollapsed || !selection.anchorNode || !root.contains(selection.anchorNode)) return;
		const sourceRange = (node: Node | null) => {
			const element = node instanceof Element ? node : node?.parentElement;
			const block = element?.closest<HTMLElement>("[data-source-start]");
			const start = Number(block?.dataset.sourceStart);
			const end = Number(block?.dataset.sourceEnd);
			return start > 0 && end >= start ? { start, end } : null;
		};
		const first = sourceRange(selection.anchorNode);
		const last = sourceRange(selection.focusNode);
		const range = first && last ? { start: Math.min(first.start, last.start), end: Math.max(first.end, last.end) } : findSelectedLineRange(draft, selection.toString());
		if (!range) return;
		setSel(range);
		const rect = selection.getRangeAt(0).getBoundingClientRect();
		const panel = root.getBoundingClientRect();
		setSelectionAnchor({ x: Math.max(12, Math.min(panel.width - 260, rect.left - panel.left)), y: Math.max(54, Math.min(panel.height - 42, rect.bottom - panel.top + 8)) });
	};

	const canEdit =
		loaded !== null && loaded.kind === "text" && !loaded.binary && !loaded.truncated;

	const toggleEditing = () => {
		if (!canEdit) return;
		setEditing((value) => !value);
		setSel(null);
	};

	const handleClose = () => guard.current?.(onClose);

	const setZoomLevel = (next: number) => {
		setZoom(Math.min(200, Math.max(50, next)));
	};

	const isBinary = loaded?.binary ?? false;
	const truncated = loaded?.truncated ?? false;
	// Preview category from the server ("text" while loading). Media kinds are
	// streamed over the /api/file HTTP endpoint; "none" is never previewable.
	const kind = loaded?.kind ?? "text";
	// A Run from the file preview uses the editor buffer, not the file on disk: what
	// you see is what runs, and running never saves. Keyed by path and source, and
	// reset on file change, so switching files cannot show a stale result.
	const { status: playground } = usePlaygroundHost();
	const [lastRun, setLastRun] = useState<{ code: string; key: string } | null>(null);
	useEffect(() => { setLastRun(null); }, [file.cwd, file.path]);
	const canRunFile = kind === "text" && /\.py$/i.test(file.path) && !!playground?.enabled && !!playground.python.available;
	const runEditorBuffer = () => {
		const code = draft;
		const key = runKey(`file:${file.cwd}:${file.path}`, code);
		setLastRun({ code, key });
		void startRun(key, code);
	};
	const isMarkdown = isMarkdownFile(file.name);
	const showMarkdown =
		isMarkdown && markdownPreview && kind === "text" && !isBinary;
	const reading = dialog && showMarkdown && canEdit && diffMode === null;
	const initialized = useRef(false);
	const setOutlineEnabled = layout?.setOutlineEnabled;
	useLayoutEffect(() => {
		// The rich editor has already mounted its parsed blocks. Avoid a second
		// index for documents with a TOC, or a sidebar with only the title.
		if (!reading || !article.current || !setOutlineEnabled || initialized.current) return;
		initialized.current = true;
		const body = article.current.querySelector(".fp-rich-document");
		const sections = body?.querySelector(".rich-block:not([hidden]) > :is(h1,h2,h3,h4,h5,h6)");
		setOutlineEnabled(!!sections && !body?.querySelector("[data-rich-toc]"));
	}, [reading, loading, setOutlineEnabled]);
	const saveLabel = status === "saving" ? t("fileSaving") : status === "failed" ? t("fileSaveFailed") : dirty ? t("fileUnsaved") : t("fileSaved");
	const changesLabel = t("fileChangesCount", { n: 1 });
	const compact = layout?.compact;
	const showIcons = dialog || codeWorkspace;
	const fileActions = <>
		{gitChanged && <button type="button" className={compact ? "btn" : "fp-header-action"} title={changesLabel} aria-label={changesLabel}
			aria-pressed={diffMode === "git"} onClick={() => diffMode === "git" ? setDiffMode(null) : requestGitDiff()}>
			{showIcons && <FiGitPullRequest />}{(!dialog || compact) && <span>{changesLabel}</span>}
		</button>}
		{canRunFile && <button type="button" className="fp-header-action" title={t("playgroundRunEditorBuffer")} aria-label={t("playgroundRunEditorBuffer")} onClick={runEditorBuffer}><FiPlay /> <span>{t("playgroundRun")}</span></button>}
		<button type="button" className={compact ? "btn fp-reference" : "fp-header-action fp-reference"} title={t("fileReference")}
			aria-label={showIcons ? t("fileReference") : undefined} disabled={disabled} onClick={() => onAttach(file.path, file.name, "reference")}>
			{showIcons ? <><FiAtSign /><span>{t("fileReference")}</span></> : `@${t("fileReference")}`}
		</button>
	</>;
	// /api/file resolves against the requesting client's workspace (the opened
	// project), not the server's startup cwd — pass clientId so they can differ.
	const mediaUrl = (p: string) =>
		withToken(
			`/api/file?clientId=${encodeURIComponent(getClientId())}&path=${encodeURIComponent(p)}`,
		);

	return (
		<div
			className="fp-embedded"
			data-code-theme={codeWorkspace || codeTheme !== "workspace" ? codeTheme : "light"}
			onKeyDown={(event) => {
				if (!event.nativeEvent.isComposing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
					event.preventDefault();
					event.stopPropagation();
					saveEditing();
				}
			}}
		>
			<div
				className={`fp ${dialog ? "wiki-main" : ""} ${diffMode ? "show-diff" : ""}`}
				style={{ "--fp-zoom": zoom / 100 } as CSSProperties}
				onMouseUp={(event) => captureMarkdownSelection(event.target, event.currentTarget)}
			>

				<DocumentHeader reading={reading}><div className="fp-title-row">
					{!dialog && <button className="fp-back" aria-label={t("backToFiles")} title={t("backToFiles")} onClick={handleClose} disabled={status === "saving"}>{codeWorkspace ? <FiArrowLeft /> : "←"}</button>}
					{dialog ? <div className="wiki-breadcrumb">
						<span className="fp-file-path" title={location.fullPath}>
							<span className="wiki-path-parent">{file.cwd.split(/[\\/]/).filter(Boolean).at(-1)} / {location.relativePath.split("/").slice(0, -1).map(part => `${part} / `)}</span>
							<b>{file.name}</b>
						</span>
						{canEdit && <span className={`fp-header-status wiki-save-status ${status === "failed" ? "failed" : dirty ? "saving" : status}`}
							role="status" title={saveLabel} aria-label={saveLabel}><i aria-hidden="true" />{saveLabel}</span>}
					</div> : <>
						<span className="fp-file-path" title={location.fullPath}>
							<span className="fp-project-name">{file.cwd.split(/[\\/]/).filter(Boolean).at(-1)}{codeWorkspace && location.relativePath.split("/").slice(0, -1).map(part => ` / ${part}`)}</span>
							<span className="fp-path-separator"> / </span>
							<span className="fp-file-name">{codeWorkspace ? file.name : location.relativePath.split("/").join(" / ")}</span>
						</span>
						{canEdit && <span className="fp-header-status" role="status" data-state={status === "failed" ? "failed" : dirty ? "dirty" : status}>
							{codeWorkspace && !dirty && status === "saved" && <FiCheck aria-hidden="true" />}
							{saveLabel}
							{!dirty && status === "saved" && <time> · {savedAt.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</time>}
						</span>}
					</>}
					<div className="fp-header-actions">
						{/* 弹窗里 Markdown 只有富文本编辑，源码切换已移除；右栏预览保留自己的「预览／源码」分段控件。 */}
						{isMarkdown && kind === "text" && !dialog && <div className="fp-view-switch" role="group" aria-label={t("fileViewMode")}><button type="button" aria-pressed={!diffMode && markdownPreview} onClick={() => { setDiffMode(null); setMarkdownPreview(true); setEditing(true); setSel(null); }}>{t("fileViewPreview")}</button><button type="button" aria-pressed={!diffMode && !markdownPreview} disabled={!canEdit} onClick={() => { setDiffMode(null); setMarkdownPreview(false); setEditing(true); setSel(null); }}>{t("fileViewSource")}</button></div>}
						{!isMarkdown && canEdit && <div className="fp-view-switch" role="group" aria-label={t("fileEditMode")}><button type="button" aria-pressed={!editing} onClick={() => { setDiffMode(null); setEditing(false); }}>{t("fileReadOnly")}</button><button type="button" aria-pressed={editing} onClick={() => { setDiffMode(null); setEditing(true); }}>{t("fileEditShort")}</button></div>}
						{!compact && fileActions}
						<details className="fp-more"><summary aria-label={t("fileMoreActions")} title={t("fileMoreActions")}><FiMoreHorizontal /></summary><div className="fp-more-actions" onClick={(event) => { if (event.target instanceof Element && event.target.closest("button")) event.currentTarget.closest("details")?.removeAttribute("open"); }}>
							{compact && fileActions}
							<button className="btn" disabled={disabled} onClick={() => { void downloadFile(file.path, file.name).then((r) => { if (!r.ok && !r.cancelled) setError(r.error); }); }}>{showIcons && <FiDownload />}{t("downloadFile")}</button>
							{isMarkdown && canEdit && <button className="btn" onClick={() => {
								setDiffMode(null); setMarkdownPreview(true); setEditing(true);
								if (dialog) requestAnimationFrame(() => article.current?.querySelector<HTMLElement>(".fp-rich-document")?.focus({ preventScroll: true }));
							}}>{dialog && <FiEdit2 />}{t("editFile")}</button>}
							{!isMarkdown && canEdit && <button className="btn" onClick={toggleEditing}>{codeWorkspace && (editing ? <FiEye /> : <FiEdit2 />)}{editing ? t("exitEditFile") : t("editFile")}</button>}
							{kind === "text" && !reading && <button className="btn" onClick={() => setWrap((value) => !value)}>{codeWorkspace && <FiCornerDownLeft />}{wrap ? t("disableWrap") : t("enableWrap")}</button>}
							{kind === "text" && !dialog && <button className="btn" onClick={() => setZoomLevel(zoom - 10)} disabled={zoom <= 50}><FiZoomOut /> {t("zoomOut")}</button>}
							{kind === "text" && !dialog && <button className="btn" onClick={() => setZoomLevel(zoom + 10)} disabled={zoom >= 200}><FiZoomIn /> {t("zoomIn")}</button>}
							{kind !== "video" && kind !== "none" && kind !== "sqlite" && <button className="btn" onClick={() => onAttach(file.path, file.name, "inline")}>{showIcons && <FiPaperclip />}{t("attachInlineTip")}</button>}
							{codeWorkspace && <label className="fp-code-theme">{t("settingsCodeTheme")}
								<select value={codeTheme} onChange={event => setCodeTheme(event.currentTarget.value as CodeTheme)}>
									<option value="workspace">{t("codeThemeWorkspace")}</option>
									<option value="light">{t("codeThemeLight")}</option>
									<option value="dark">{t("codeThemeDark")}</option>
									<option value="system">{t("codeThemeSystem")}</option>
								</select>
							</label>}
						</div></details>
						{canEdit && dirty && status !== "saving" && <button className="btn primary fp-header-save" title={t("saveFile")} aria-label={t("saveFile")} disabled={disabled} onClick={() => saveEditing()}><FiSave /> {!dialog && <span>{t("saveFile")}</span>}</button>}
					</div>
				</div></DocumentHeader>
				{dialog && showMarkdown && loaded && !diffMode && <div className="fp-format-bar wiki-document-toolbar">
					<DocumentToolbarSlot onHost={setToolbarHost} />
					{layout?.zoom.controls}
				</div>}
				{lastRun && <PlaygroundResult runKey={lastRun.key} stale={!draft.includes(lastRun.code)} />}
				{externalChanged && dirty && <div className="fp-external-banner" role="alert">{t("fileExternalChanged")}<button type="button" onClick={() => guard.current?.(requestContent)}>{t("fileReload")}</button><button type="button" disabled={remoteText === null} onClick={() => setDiffMode("external")}>{t("fileCompare")}</button></div>}
				{truncated && kind === "text" && !isBinary && (
					<div className="fp-notice"><UiIcon name="warning" /> {t("previewTruncated")}</div>
				)}

				{error && <div className="fp-notice" role="alert">{error}
					<button className="btn" disabled={disabled || status === "saving"} onClick={() => guard.current?.(requestContent)}>{t("fileReload")}</button>
					{conflict && <button className="btn" disabled={disabled} onClick={() => { if (window.confirm(t("fileOverwriteConfirm"))) saveEditing(true); }}>{t("fileOverwrite")}</button>}
				</div>}
				{leave && <div className="fp-leave" role="alertdialog" aria-label={t("fileUnsaved")}>
					<UnsavedChangesDialog title={t("fileUnsaved")} hint={t("fileLeavePrompt")} saving={disabled} busy={status === "saving"} onCancel={() => document.resolveLeave("cancel")} onDiscard={() => document.resolveLeave("discard")} onSave={() => document.resolveLeave("save")} />
				</div>}
				{loading && !loaded && <div className="fp-empty">{t("loading")}</div>}

				{!loading && kind === "none" && !isBinary && (
					<div className="fp-empty">{t("previewNotSupported")}</div>
				)}

				{!loading && kind === "sqlite" && <SqlitePreview file={file} disabled={disabled || !connected} />}

				{!loading && kind === "image" && (
					<div className="fp-media-wrap">
						<img
							className="fp-media"
							src={mediaUrl(file.path)}
							alt={file.name}
						/>
					</div>
				)}

				{!loading && kind === "video" && (
					<div className="fp-media-wrap">
						<video
							className="fp-media"
							src={mediaUrl(file.path)}
							controls
							preload="metadata"
						/>
					</div>
				)}

				{!loading && showMarkdown && loaded && (dialog && canEdit ?
					<div className="wiki-scroll"><div className="wiki-reading-layout" style={layout?.zoom.style}>
					<DocumentReading
						articleRef={article}
						title={metadata?.title?.trim() || file.name.replace(/\.(md|markdown)$/i, "") || file.name}
						titleAction={reading && <WikiTitleEditor name={file.name} draft={draft} disabled={disabled || status === "saving" || conflict} onChange={setDraft} />}
						chips={documentChips({ minutes: metadata?.minutes, tags: metadata?.tags }, { minutes: minutes => t("wikiReadingTime", { minutes }) })}
						source={diffMode !== null}
						sourceLabel={""}
						editor={<div className="wiki-prose md"><RichMarkdownEditor file={file} value={draft} readOnly={disabled || status === "saving"} onChange={setDraft} documentHost={{ toolbar: toolbarHost ? { host: toolbarHost, variant: "wiki" } : undefined, width: layout?.width, links: { open: openDialogLink } }} /></div>}
						sourceEditor={<CodeFileEditor name={file.name} value={draft} readOnly={disabled || status === "saving"} onChange={setDraft} onSelectLines={(start, end) => { setSel({ start, end }); setSelectionAnchor(null); }} wrap={wrap} markers={dirty ? undefined : diffMarkers} />}
					/>
					{reading && layout?.outline}
					</div></div> : editing && canEdit ?
					<RichMarkdownEditor file={file} value={draft} readOnly={disabled || status === "saving"} onChange={setDraft} /> : (
					<div className="fp-markdown msg-text">
						<div className="fp-markdown-zoom" style={layout?.zoom.style}>
						<Markdown text={canEdit ? draft : loaded.text} imageSrc={(source) => markdownImageUrl(source, file)} sourceLines />
						</div>
					</div>
				))}

				{!loading &&
					isBinary &&
					kind !== "image" &&
					kind !== "sqlite" &&
					kind !== "video" &&
					loaded && (
						<div className="fp-hex-wrap">
							<div className="fp-notice">
								{t("binaryFile")}
								{loaded.truncated && t("binaryHexTruncated")}
							</div>
							<pre className="fp-hex">{loaded.text}</pre>
						</div>
					)}

				{!loading && editing && !showMarkdown && kind === "text" && !isBinary && loaded && (
					<CodeFileEditor
						name={file.name}
						value={draft}
						readOnly={disabled || status === "saving"}
						onChange={setDraft}
						onSelectLines={(start, end) => { setSel({ start, end }); setSelectionAnchor(null); }}
						wrap={wrap}
						markers={dirty ? undefined : diffMarkers}
					/>
				)}

				{!loading &&
					!showMarkdown &&
					!editing &&
					kind === "text" &&
					!isBinary &&
					loaded &&
					lines.length === 0 && (
						<div className="fp-empty">{t("emptyFile")}</div>
					)}

				{!loading &&
					!showMarkdown &&
					!editing &&
					kind === "text" &&
					!isBinary &&
					lines.length > 0 && (
					<div
						className={`fp-code ${dragging ? "dragging" : ""} ${
							wrap ? "" : "no-wrap"
						}`}
						style={lineNumberStyle(lines.length)}
						onMouseDown={(e) => {
							// Block native text selection so click/drag maps to line ranges.
							if (e.button === 0) e.preventDefault();
						}}
					>
						{lines.map((text, i) => {
							const n = i + 1;
							const active = sel !== null && n >= sel.start && n <= sel.end;
							return (
								<div
									key={n}
									data-line={n}
									className={`fp-line ${active ? "sel" : ""}`}
									onMouseDown={(e) => {
										if (e.button !== 0) return;
										selectLine(n, e.shiftKey);
										draggingRef.current = true;
										setDragging(true);
									}}
									onMouseEnter={() => {
										if (draggingRef.current) selectLine(n, true);
									}}
								>
									<span className={`fp-num ${dirty ? "" : diffMarkers.get(n) ?? ""}`}>{n}</span>
									{codeHtml ? (
										<span
											className="fp-code-text hljs"
											// biome-ignore lint: highlightLines only ever returns
											// hljs's own escaped/span-wrapped output, never raw input.
											dangerouslySetInnerHTML={{
												__html: codeHtml[i] || "\u200b",
											}}
										/>
									) : (
										<span className="fp-code-text">{text}</span>
									)}
								</div>
							);
						})}
						{truncatedLines && (
							<div className="fp-lines-note">
								{t("previewLinesTruncated", { n: MAX_PREVIEW_LINES })}
							</div>
						)}
					</div>
				)}
				{sel && !diffMode && <button type="button" className={`fp-quote-selection${selectionAnchor ? " at-selection" : ""}`} style={selectionAnchor ? { left: selectionAnchor.x, top: selectionAnchor.y } : undefined} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={addToChat}>{added ? <FiCheck /> : null}{added ? t("addedToChat") : t("quoteSelection", { name: file.name, start: sel.start, end: sel.end })}</button>}
				{diffMode === "git" && <div className="fp-diff-view" role="region" aria-label={t("fileViewChanges")}>{diffLoading ? <span className="fp-empty">{t("loading")}</span> : gitDiff ? <pre>{gitDiff.split("\n").map((line, index) => <span key={index} className={line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : line.startsWith("@@") ? "hunk" : ""}>{line}{"\n"}</span>)}</pre> : <div className="fp-empty">{t("fileNoChanges")}</div>}</div>}
				{diffMode === "external" && <div className="fp-diff-view fp-external-comparison" role="region" aria-label={t("fileCompare")}><section><h3>{t("fileLocalDraft")}</h3><pre>{draft}</pre></section><section><h3>{t("fileDiskVersion")}</h3><pre>{remoteText}</pre></section></div>}

			</div>
		</div>
	);
});

/** Optional modal shell for consumers outside the sidebar. */
export function FilePreview(props: FilePreviewProps) {
	return props.dialog
		? <div className="single-document-editor"><FilePreviewContent {...props} dialog /></div>
		: <div className="fp-overlay"><FilePreviewContent {...props} /></div>;
}

/** Resolve a link inside `from` to a workspace path; absolute-looking targets pass through. */
function resolveRelativePath(from: string, target: string): string {
	const clean = target.replace(/\\/g, "/").replace(/^\.\//, "");
	if (!clean || clean.startsWith("/")) return clean;
	const base = from.split("/").slice(0, -1);
	for (const part of clean.split("/")) {
		if (part === "..") base.pop();
		else if (part !== "." && part) base.push(part);
	}
	return base.join("/");
}

function isMarkdownFile(name: string): boolean {
	const lower = name.toLowerCase();
	return lower.endsWith(".md") || lower.endsWith(".markdown");
}

/** Match a browser text selection to its source lines without guessing if the
 * rendered text differs from the Markdown source (e.g. bold markup). */
export function findSelectedLineRange(source: string, selected: string): Range | null {
	const text = selected.trim();
	if (!text) return null;
	let start = source.indexOf(text);
	let end = start + text.length;
	if (start < 0) {
		let normalized = "";
		const offsets: number[] = [];
		for (let i = 0; i < source.length; i++) {
			const char = source[i];
			if (/\s/.test(char)) {
				if (normalized.endsWith(" ")) continue;
				normalized += " ";
			} else normalized += char;
			offsets.push(i);
		}
		const needle = text.replace(/\s+/g, " ");
		const at = normalized.indexOf(needle);
		if (at < 0) return null;
		start = offsets[at];
		end = offsets[at + needle.length - 1] + 1;
	}
	return { start: source.slice(0, start).split("\n").length, end: source.slice(0, end).split("\n").length };
}
