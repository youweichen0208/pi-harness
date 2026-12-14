import { memo, useId, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FiCheck, FiEyeOff, FiChevronRight, FiFolder, FiFile, FiSearch, FiMaximize2, FiMoreHorizontal, FiPlus, FiRefreshCw, FiX } from "react-icons/fi";
import type { UiState, PromptResult, ClientMessage, FileEntry, FileListing, ScmFileEntry, UiMessage } from "../types";
import { useT } from "../i18n";
import { mentionedHiddenDirs } from "../conversation-files";
import { CreateFileForm } from "./CreateFileForm";
import type { ActivityTarget } from "../activity-links";
import { WorkspacePanes } from "./WorkspacePanes";
import { ActivityPanel, EmptyTaskPanel } from "./ActivityPanel";

// Icon accents are file categories; filenames and Git status retain their own styling.
function fileIconCategory(name: string): string {
	const lower = name.toLowerCase();
	const extension = lower.split(".").pop() ?? "";
	if (["md", "mdx", "txt", "rst", "pdf"].includes(extension)) return "document";
	if (["json", "jsonc", "yaml", "yml", "toml", "ini", "xml", "env", "lock"].includes(extension) || lower.startsWith(".env.") || ["dockerfile", "makefile", ".gitignore", ".npmrc", ".editorconfig"].includes(lower)) return "config";
	if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "c", "h", "cpp", "cs", "rb", "php", "sh", "bash", "zsh", "sql", "html", "css", "scss", "vue", "svelte"].includes(extension)) return "code";
	if (["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "avif", "mp3", "wav", "mp4", "mov", "webm"].includes(extension)) return "media";
	return "default";
}

type AttachMode = "inline";
interface RightPanelProps {
	filesOnly?: boolean;
	docked?: boolean;
	inlineFilePaths?: ReadonlySet<string>;
	onRemoveInlineFiles?: (path?: string) => void;
	selectedPath?: string;
	activityTarget?: ActivityTarget;
	onTabChange?: (tab: "files" | "task") => void;
	onCloseActivity?: () => void;
	activityState?: UiState | null;
	connected?: boolean;
	promptResult?: PromptResult | null;
	active: boolean;
	onSearchFiles: () => void;
	files: FileListing | null;
	fileChanged: { path: string } | null;
	changed: ScmFileEntry[];
	notRepo: boolean;
	widgets: { key: string; lines: string[] }[];
	messages: UiMessage[];
	streamingMessage: UiMessage | null;
	isStreaming?: boolean;
	conversationId: string;
	cwd: string;
	send: (msg: ClientMessage) => boolean;
	onAttach: (path: string, name: string, mode: AttachMode, isDir?: boolean) => void;
	onPreview: (path: string, name: string) => void;
}

export const RightPanel = memo(function RightPanel({ filesOnly = false, docked = false, inlineFilePaths, onRemoveInlineFiles, selectedPath, activityTarget, onTabChange, activityState, onCloseActivity, connected = false, promptResult = null, onSearchFiles, active, files, fileChanged, changed, notRepo, widgets, messages, streamingMessage, isStreaming, conversationId, cwd, send, onAttach, onPreview }: RightPanelProps) {
	const t = useT();
	const tabId = useId();
	const [selection, setSelection] = useState<{ cwd: string; path: string }>();
	const currentPath = selectedPath ?? (selection?.cwd === cwd ? selection.path : undefined);
	const split = docked && !filesOnly;
	const tab = !filesOnly && activityTarget ? "task" : "files";
	const showTasks = split || tab === "task";
	const closeActivity = useCallback(() => {
		onTabChange?.("files");
		onCloseActivity?.();
	}, [onCloseActivity, onTabChange]);
	const [rootOpen, setRootOpen] = useState(true);
	useEffect(() => setRootOpen(true), [cwd]);
	const [creating, setCreating] = useState(false);
	useEffect(() => setCreating(false), [cwd, conversationId, active]);
	const [expandedWidget, setExpandedWidget] = useState<string | null>(null);
	const [directories, setDirectories] = useState<Record<string, FileListing>>({});
	const [expanded, setExpanded] = useState<Set<string>>(new Set());
	const [showOtherDirectories, setShowOtherDirectories] = useState(false);
	useEffect(() => setShowOtherDirectories(false), [cwd, conversationId]);
	const { fileBadges, changedTopLevel } = useMemo(() => {
		const fileBadges = new Map<string, "A" | "M">();
		const changedTopLevel = new Set<string>();
		for (const { path, x, y } of changed) {
			// A staged deletion can share its path with a new, untracked file.
			if (x === "D" || y === "D") continue;
			fileBadges.set(path, x === "A" || y === "A" || x === "?" ? "A" : "M");
			changedTopLevel.add(path.split("/", 1)[0]);
		}
		return { fileBadges, changedTopLevel };
	}, [changed]);
	const compactTree = isStreaming && !notRepo && changedTopLevel.size > 0 && !showOtherDirectories;
	const [showHidden, setShowHidden] = useState(false);
	const [controlsOpen, setControlsOpen] = useState(false);
	const controlsRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!controlsOpen) return;
		const closeOutside = (event: PointerEvent) => { if (!controlsRef.current?.contains(event.target as Node)) setControlsOpen(false); };
		const closeEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setControlsOpen(false); };
		document.addEventListener("pointerdown", closeOutside, true);
		document.addEventListener("keydown", closeEscape);
		return () => { document.removeEventListener("pointerdown", closeOutside, true); document.removeEventListener("keydown", closeEscape); };
	}, [controlsOpen]);
	const allMessages = streamingMessage ? [...messages, streamingMessage] : messages;
	const hiddenMentioned = mentionedHiddenDirs(allMessages);
	const owner = useRef(cwd);
	const seenFiles = useRef<FileListing | null>(null);
	const queue = useRef<string[]>([]);
	const pending = useRef<string | null>(null);
	const expandedRef = useRef(expanded);
	expandedRef.current = expanded;
	const pump = useCallback(() => {
		if (!active || pending.current !== null) return;
		const path = queue.current.shift();
		if (path === undefined) return;
		pending.current = path;
		if (!send({ type: "list_files", path: path || undefined })) pending.current = null;
	}, [active, send]);
	const request = useCallback((path: string) => {
		if (pending.current !== path && !queue.current.includes(path)) queue.current.push(path);
		pump();
	}, [pump]);
	useEffect(() => {
		if (owner.current !== cwd) {
			owner.current = cwd;
			seenFiles.current = files;
			queue.current = [];
			pending.current = null;
			setDirectories({});
			setExpanded(new Set());
		}
		if (!active || !cwd) return;
		request("");
		const timer = setInterval(() => {
			if (document.visibilityState === "hidden") return;
			// Retry a response lost during a disconnect, then refresh visible nodes.
			pending.current = null;
			request("");
			for (const path of expandedRef.current) request(path);
		}, 10000);
		return () => clearInterval(timer);
	}, [active, cwd, request]);
	useEffect(() => {
		if (!files || files === seenFiles.current || owner.current !== cwd) return;
		seenFiles.current = files;
		setDirectories((previous) => ({ ...previous, [files.path]: files }));
		if (pending.current === files.path) pending.current = null;
		pump();
	}, [files, cwd, pump]);
	useEffect(() => {
		if (active && fileChanged) request(fileChanged.path);
	}, [active, fileChanged, request]);
	const refreshFiles = () => {
		pending.current = null;
		request("");
		for (const path of expandedRef.current) request(path);
	};
	const toggle = (path: string) => {
		setExpanded((previous) => {
			const next = new Set(previous);
			if (next.has(path)) next.delete(path); else next.add(path);
			return next;
		});
		if (!expanded.has(path)) request(path);
	};
	// Git decorates the workspace listing. Deleted paths belong in the Git view.
	const directoryEntries = (path: string) => directories[path]?.entries ?? [];
	const renderEntry = (entry: FileEntry, depth: number) => {
		const dir = entry.type === "dir";
		const attached = inlineFilePaths?.has(entry.path) ?? false;
		const open = expanded.has(entry.path);
		const changeKind = dir ? undefined : fileBadges.get(entry.path);
		if (compactTree && depth === 0 && dir && !changedTopLevel.has(entry.path)) return null;
		const mentioned = dir && entry.name.startsWith(".") && hiddenMentioned.has(entry.name);
		if ((!showHidden && entry.name.startsWith(".")) && !mentioned) return null;
		return <div key={entry.path} role="treeitem" aria-selected={entry.path === currentPath} aria-expanded={dir ? open : undefined}>
			<div className={`file-item ${dir ? "dir" : "file"}`} style={{ paddingLeft: filesOnly ? 26 + depth * 18 : 4 + depth * 14 }}>
				<button type="button" aria-current={entry.path === currentPath ? "page" : undefined} data-tree-node={entry.path} className={dir ? "file-dir-main" : "file-name"} title={entry.path} onClick={() => {
					setSelection({ cwd, path: entry.path });
					if (dir) toggle(entry.path);
					else onPreview(entry.path, entry.name);
				}}>
					<span className={`tree-caret ${open ? "open" : ""}`}>{dir && <FiChevronRight />}</span>
					{dir ? <FiFolder className="tree-entry-icon tree-icon-folder" aria-hidden="true" /> : <FiFile className={`tree-entry-icon tree-icon-${fileIconCategory(entry.name)}`} aria-hidden="true" />}
					<span className={dir ? "file-name" : "file-name-text"}>{entry.name}</span>
				</button>
				{changeKind && <span className={`tree-change-badge ${changeKind.toLowerCase()}`} title={changeKind === "A" ? "Added" : "Modified"}>{changeKind}</span>}
				{!dir && <button type="button" className="file-attach inline" aria-pressed={inlineFilePaths ? attached : undefined} aria-label={t(attached ? "removeAttachment" : "attachInlineTip") + " · " + entry.name} title={t(attached ? "removeAttachment" : "attachInlineTip")} onClick={() => attached ? onRemoveInlineFiles?.(entry.path) : onAttach(entry.path, entry.name, "inline")}>{attached ? <FiCheck /> : <FiPlus />}</button>}
			</div>
			{dir && open && <div role="group">{directories[entry.path] ? renderDirectory(entry.path, depth + 1) : <div className="tree-loading">{t("loading")}</div>}</div>}
		</div>;
	};
	const renderDirectory = (path: string, depth: number): React.ReactNode => <>
		{directories[path]?.error ? <div className="tree-directory-error" role="status" title={directories[path].error?.message}>
			<span>{t(directories[path].error?.code === "missing" ? "directoryMissing" : directories[path].error?.code === "denied" ? "directoryDenied" : directories[path].error?.code === "not_directory" ? "directoryNotFolder" : "directoryUnavailable")}</span>
			{!path && <span>{t("directoryChooseProject")}</span>}
			<button type="button" onClick={() => request(path)}>{t("refreshWorkspaceFiles")}</button>
		</div> : directoryEntries(path).map(entry => renderEntry(entry, depth))}
		{directories[path]?.truncated && <div className="panel-empty files-truncated">{t("filesTruncated")}</div>}
	</>;
	const hiddenRootEntries = directoryEntries("").filter(entry => entry.name.startsWith(".") && !(entry.type === "dir" && hiddenMentioned.has(entry.name)));
	const otherDirectories = compactTree ? directoryEntries("").filter(entry => entry.type === "dir" && !changedTopLevel.has(entry.path) && (showHidden || !entry.name.startsWith("."))).length : 0;
	const filesPane = (
		<div className="right-files-pane" id={`${tabId}-files`} hidden={!split && tab !== "files"}
			role={filesOnly ? undefined : split ? "region" : "tabpanel"}
			aria-label={split ? t("workspaceFiles") : undefined}
			aria-labelledby={filesOnly || split ? undefined : `${tabId}-files-tab`}>
		<div className="panel-title"><span>{t(filesOnly ? "codeWorkspaceExplorer" : "workspaceFiles")}</span><button type="button" className="tree-menu-trigger" aria-label={t("newWorkspaceFile")} title={t("newWorkspaceFile")} disabled={isStreaming || !cwd} onClick={() => setCreating(value => !value)}><FiPlus /></button><button type="button" className="tree-menu-trigger" aria-label={t("refreshWorkspaceFiles")} title={t("refreshWorkspaceFiles")} onClick={refreshFiles}><FiRefreshCw /></button><div className="tree-controls" ref={controlsRef}><button type="button" className="tree-menu-trigger" aria-label={t("more")} aria-expanded={controlsOpen} onClick={() => setControlsOpen(value => !value)}><FiMoreHorizontal /></button>{controlsOpen && <div className="tree-controls-menu"><button type="button" className="tree-hidden-toggle" role="switch" aria-checked={showHidden} onClick={() => setShowHidden(value => !value)}><span>{t("showHiddenFiles")}</span><span className="tree-switch-track" /></button>{onRemoveInlineFiles && <button type="button" className="tree-clear-context" disabled={!inlineFilePaths?.size} onClick={() => { onRemoveInlineFiles(); setControlsOpen(false); controlsRef.current?.querySelector("button")?.focus(); }}>{t("clearFileSelection")}</button>}</div>}</div></div>
		{creating && <CreateFileForm key={`${cwd}:${conversationId}`} cwd={cwd} conversationId={conversationId} disabled={isStreaming} onCancel={() => setCreating(false)} onCreated={path => { setCreating(false); refreshFiles(); onPreview(path, path.split("/").at(-1)!); }} />}
		<button type="button" className="tree-search" onClick={onSearchFiles}><FiSearch aria-hidden="true" /><span>{t("treeSearchFiles")}</span><kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ P" : "Ctrl+P"}</kbd></button>
		<div className="panel-body" role="tree" aria-label={t("workspaceFiles")} onKeyDown={(event) => {
			const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-tree-node]");
			if (!button) return;
			const path = button.dataset.treeNode!;
			const isDirectory = button.classList.contains("file-dir-main");
			if (path === "") {
				if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); setRootOpen(event.key === "ArrowRight"); return; }
			}
			if (event.key === "ArrowRight" && isDirectory && !expanded.has(path)) { event.preventDefault(); toggle(path); }
			if (event.key === "ArrowLeft") {
				event.preventDefault();
				if (isDirectory && expanded.has(path)) toggle(path);
				else {
					const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
					Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-tree-node]")).find((node) => node.dataset.treeNode === parent)?.focus();
				}
			}
			if (event.key === "ArrowDown" || event.key === "ArrowUp") {
				event.preventDefault();
				const nodes = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-tree-node]"));
				nodes[nodes.indexOf(button) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
			}
		}}>
			<div role="treeitem" aria-expanded={rootOpen}>
			<button type="button" className="tree-root file-dir-main" data-tree-node="" title={cwd} onClick={() => setRootOpen(value => !value)}><span className={`tree-caret ${rootOpen ? "open" : ""}`}><FiChevronRight /></span><FiFolder className="tree-entry-icon tree-icon-folder" aria-hidden="true" /><strong>{cwd.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || cwd}</strong></button>
			{rootOpen && <div role="group">
			{directories[""] ? renderDirectory("", 0) : <div className="panel-empty">{t("loading")}</div>}
			{(hiddenRootEntries.length > 0 || (compactTree && otherDirectories > 0)) && <div className="tree-aux-group">
			{hiddenRootEntries.length > 0 && <button type="button" className="tree-hidden-summary" aria-expanded={showHidden} onClick={() => { setShowHidden(!showHidden); if (!showHidden) setShowOtherDirectories(true); }} title={hiddenRootEntries.map(entry => entry.name).join(", ")}><FiEyeOff aria-hidden="true" />{showHidden ? t("collapseHiddenItems") : t("showHiddenCount", { n: hiddenRootEntries.length })}{!showHidden && <FiChevronRight aria-hidden="true" />}</button>}
			{compactTree && otherDirectories > 0 && <button type="button" className="tree-other-directories" onClick={() => setShowOtherDirectories(true)}><FiFolder aria-hidden="true" />{t("otherDirectories", { n: otherDirectories })}</button>}
			</div>}
			</div>}
			</div>
		</div>
		</div>
	);
	const tasksPane = !filesOnly && (
		<div className="panel-lower" role={split ? undefined : "tabpanel"} id={`${tabId}-task`}
			onFocusCapture={() => { if (split && !activityTarget) onTabChange?.("task"); }}
			aria-labelledby={split ? undefined : `${tabId}-task-tab`} hidden={!showTasks}>
			{showTasks && (activityState && !activityState.wiki
				? <ActivityPanel key={activityState.conversationId + ":" + activityState.sessionId} state={activityState} active={active} docked={split}
					connected={connected} promptResult={promptResult} target={activityTarget} send={send} close={closeActivity} />
				: <EmptyTaskPanel docked={split} />)}
		</div>
	);
	return <aside className={`panel panel-right${filesOnly ? "" : " workspace-file-panel"}`}>
		{!filesOnly && !split && <div className="right-panel-tabs" role="tablist" aria-label={t("rightPanelTabs")} onKeyDown={event => {
			if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
			event.preventDefault();
			const next = event.key === "Home" ? "files" : event.key === "End" ? "task" : tab === "files" ? "task" : "files";
			onTabChange?.(next); document.getElementById(`${tabId}-${next}-tab`)?.focus();
		}}>
			{(["files", "task"] as const).map(value => <button type="button" key={value} id={`${tabId}-${value}-tab`} role="tab" aria-selected={tab === value} aria-controls={`${tabId}-${value}`} tabIndex={tab === value ? 0 : -1} onClick={() => onTabChange?.(value)}>{t(value === "files" ? "workspaceFiles" : "rightPanelTask")}</button>)}
		</div>}
		<WorkspacePanes split={split} filesId={`${tabId}-files`} files={filesPane} tasks={tasksPane} />
			{widgets.filter((w) => w.lines.length > 0).length > 0 && (
				<div className="panel-widgets">
					{widgets
						.filter((w) => w.lines.length > 0)
						.map((w) => (
							<div key={w.key} className="widget">
								<button
									type="button"
									className="widget-title widget-title-btn"
									title={t("widgetExpand")}
									onClick={() => setExpandedWidget(w.key)}
								>
									<span>{w.key}</span>
									<FiMaximize2 />
								</button>
								<pre className="widget-lines">{w.lines.join("\n")}</pre>
							</div>
						))}
				</div>
			)}
			{expandedWidget &&
				(() => {
					const w = widgets.find((x) => x.key === expandedWidget);
					if (!w) return null;
					return (
						<div className="modal-backdrop" onClick={() => setExpandedWidget(null)}>
							<div className="widget-expand" onClick={(e) => e.stopPropagation()}>
								<div className="widget-expand-head">
									<span className="widget-expand-title">{w.key}</span>
									<button
										type="button"
										className="btn"
										title={t("close")}
										onClick={() => setExpandedWidget(null)}
									>
										<FiX />
									</button>
								</div>
								<pre className="widget-expand-lines">{w.lines.join("\n")}</pre>
							</div>
						</div>
					);
				})()}
	</aside>;
});
