import { readUploadBase64 } from "./file-upload";
import { MAX_UPLOAD_BYTES } from "../../server/upload-types.js";
import { LoadingIndicator } from "./components/LoadingIndicator";
import { CodeWorkspace } from "./components/CodeWorkspace";
import { langFromPath } from "./hljs-lite";
import { useWikiCoordinator } from "./use-wiki-coordinator";
import { WikiCoordinationError, type WikiOperation } from "./wiki-coordinator";
import type { WikiProjectReference } from "./types";
import { FluidDrawer } from "./components/FluidDrawer";
import { UiIcon } from "./components/UiIcon";
import { isMissingWorkingDirectoryNotice } from "./notices";
import { ChangesProvider } from "./changes-context";
import { reviewTurns } from "./changes";
import { ChangesPanel } from "./components/ChangesPanel";
import { randomUuid } from "./uuid";
import { PROJECT_WORKSPACE_SELECTION_EVENT } from "./project-workspaces";
import { SessionTreeWorkbench } from "./components/SessionTreeWorkbench";
import { openActivity, type ActivityTarget } from "./activity-links";
import { startsTaskList } from "./task-list";
import { activityStatus } from "./activity-labels";
import { LinkedText } from "./components/LinkedText";
import { WikiWorkbench } from "./components/WikiWorkbench";
import { useWikiWindowSession } from "./use-wiki-window-session";
import { FolderPickerModal } from "./components/FolderPickerModal";
import { WikiWindowShell } from "./components/WikiWindowShell";
import { ChatDock } from "./components/ChatDock";
import { WikiDocumentModal } from "./components/WikiDocumentModal";
import { useWikiPanelWidth } from "./components/WikiResizeHandle";
import { wikiRequest } from "./wiki-api";
import type { WikiLocation } from "./wiki-location";
import { isWikiDocumentPath, wikiRestrictedPath } from "./wiki-document";
import { isKnowledgeLibraryWindow, openKnowledgeLibrary, isWikiWindow, wikiWindowClient, wikiWindowParams } from "./wiki-window";
import type { ChatReferenceRequest } from "./chat-reference";

import { ChatTransportContext, WorkspacePathContext } from "./workspace-context";
import {
	lazy,
	Suspense,
	useCallback,
	useLayoutEffect,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
	type CSSProperties,
	type PointerEvent as ReactPointerEvent,
} from "react";
import { useWorkspaceScm } from "./use-workspace-scm";
import { BrowserPanel } from "./components/BrowserPanel";
import { TopBar } from "./components/TopBar";
import { desktopAPI, flushWindowSaves } from "./desktop";
import { useNotes } from "./use-notes";
import { usePlayground } from "./use-playground";
import { PlaygroundProvider } from "./playground-context";
import { appendComposerText } from "./composer-text";
import { NotesList, NotesEditor } from "./components/Notes";
import { PlaygroundScratch } from "./components/PlaygroundScratch";
import { PaneErrorBoundary } from "./components/PaneErrorBoundary";
import { LeftPanel } from "./components/LeftPanel";
import { RightPanel } from "./components/RightPanel";
import { TaskOverview } from "./components/WorkspaceOverview";
import { SubagentPanel } from "./components/SubagentPanel";
import { useSubagentTabs } from "./use-subagents";
import { ActivityDialog, type ActivityControl } from "./components/ActivityDialog";
import { usePanelHost, useWorkspacePane, WorkspaceTasks } from "./components/WorkspacePanes";
import { MessageList } from "./components/MessageList";
import { ChatInput } from "./components/ChatInput";
import type { CurrentFileContext, ReadCurrentFile, SaveCurrentFile } from "./current-file";

import { FooterBar } from "./components/FooterBar";
import { WorkspaceTools, type ToolKind } from "./components/WorkspaceTools";
import { fetchRequestMonitor, requestExportUrl } from "./request-monitor";
import { Dialog } from "./components/Dialog";
const NodeWorkbench = lazy(() => import("./components/NodeWorkbench").then((m) => ({ default: m.NodeWorkbench })));
import {
	syncPluginViews,
	subscribeLoadedPluginViews,
	type LoadedPluginView,
} from "./plugin-loader";
import { PiTui } from "./components/PiTui";
import { ProviderAuthModal } from "./components/ProviderAuthModal";
import { PiSetupModal } from "./components/PiSetupModal";

import { SettingsModal } from "./components/SettingsModal";
import { GlobalSearchModal } from "./components/GlobalSearchModal";
import { CodeSearchModal } from "./components/CodeSearchModal";
import { FilePreviewContent, type FileNavigationGuard, type PreviewFile } from "./components/FilePreview";
import { useChat, type ChatAction } from "./use-chat";
import type {
	CommandDef,
	PromptAttachment,
} from "./types";
import { useT } from "./i18n";
import { FiAlertCircle, FiAlertTriangle, FiInfo, FiX } from "react-icons/fi";
import type { Notice } from "./use-chat";
import { fileToProcessedImage, isRasterImage, type ProcessedImage } from "./image-paste";
import { keepNonPreviewAttachments } from "./preview-attachments";
import {
	loadSoundSettings,
	playSound,
	saveSoundSettings,
	type SoundKind,
	type SoundSettings,
} from "./sounds";

export interface PendingAttachment extends PromptAttachment {
	marker?: string;
	pasteState?: "reading" | "failed";
	path: string;
	name: string;
	mode: "inline" | "reference" | "lines";
	/** Folder path link (always reference mode). */
	isDir?: boolean;
	/** 1-based inclusive line range (mode "lines" only). */
	lines?: { start: number; end: number };
	/** Raw pasted/dropped/uploaded image (no workspace path — `path` is ""). */
	imageData?: string;
	mimeType?: string;
	/** Raw uploaded file bytes (no workspace path — `path` is ""). */
	fileData?: string;
	size?: number;
	/** Stable dedupe/removal key for pasted images. */
	key?: string;
}

/** A single notice toast. Auto-dismisses after a level-dependent delay, but
 *  hovering PAUSES the timer (stays visible as long as the pointer is over it),
 *  resuming when the pointer leaves. Clicking the toast body does NOT hide it —
 *  only the × button dismisses (and the auto timer). */
function AppBanner({ children, warning = false }: { children: React.ReactNode; warning?: boolean }) {
	const t = useT();
	const [visible, setVisible] = useState(true);
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	useEffect(() => {
		if (!visible || hovered || focused) return;
		const timer = window.setTimeout(() => setVisible(false), 5000);
		return () => window.clearTimeout(timer);
	}, [visible, hovered, focused]);
	if (!visible) return null;
	const Icon = warning ? FiAlertTriangle : FiInfo;
	return <div className="protocol-banner" role={warning ? "alert" : "status"}
		onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
		onFocus={() => setFocused(true)} onBlur={event => setFocused(event.currentTarget.contains(event.relatedTarget))}>
		<Icon className="app-banner-icon" aria-hidden="true" />
		<div className="app-banner-message">{children}</div>
		<button type="button" className="app-banner-close" aria-label={t("close")} title={t("close")} onClick={() => setVisible(false)}><FiX aria-hidden="true" /></button>
	</div>;
}

function NoticeToast({
	notice,
	onDismiss,
	onSelectDirectory,
}: {
	notice: Notice;
	onDismiss: (id: number) => void;
	onSelectDirectory: () => void;
}) {
	const t = useT();
	const [paused, setPaused] = useState(false);
	const missingDirectory = notice.level === "error" && isMissingWorkingDirectoryNotice(notice.text);
	useEffect(() => {
		if (paused || notice.level !== "info") return;
		const t = setTimeout(
			() => onDismiss(notice.id),
			3000,
		);
		return () => clearTimeout(t);
	}, [paused, notice.id, notice.level, notice.count, onDismiss]);
	const Icon =
		notice.level === "error"
			? FiAlertCircle
			: notice.level === "warning"
				? FiAlertTriangle
				: FiInfo;
	return (
		<div
			className={`notice notice-${notice.level}${paused ? " paused" : ""}`}
			role="status"
			onMouseEnter={() => setPaused(notice.level === "info")}
			onMouseLeave={() => setPaused(false)}
		>
			<Icon className="notice-icon" />
			<div className="notice-text">{missingDirectory ? <div className="notice-directory">
				<div className="notice-directory-copy"><strong>{t("cwdMissingTitle")}</strong><p>{t("cwdMissingHint")}</p></div>
				<details className="notice-technical"><summary>{t("noticeTechnicalDetails")}</summary><pre>{notice.text}</pre></details>
				<button type="button" className="notice-directory-action" onClick={onSelectDirectory}>{t("cwdSelectAgain")}</button>
			</div> : <LinkedText text={notice.text} />}</div>
			{(notice.count ?? 1) > 1 && <span className="notice-count">×{notice.count}</span>}
			<button
				type="button"
				className="notice-close"
				title={t("close")}
				onClick={() => onDismiss(notice.id)}
			>
				<FiX />
			</button>
		</div>
	);
}
/** Stable empty messages array — keeps the memoized ChatInput prop comparison
 *  cheap before the first snapshot arrives. */

function isInlineFile(item: PendingAttachment) {
	return item.mode === "inline" && !!item.path && !item.isDir && !item.nativeRef && !item.fileData && !item.imageData && !item.uploadPath;
}

// ---- 可拖拽面板宽度（桌面端；≤768px 抽屉模式固定宽度不受影响）----
const PANEL_MIN = 180;
const LEFT_PANEL_MIN = 220;
const PANEL_MAX = 520;
const PANEL_DEFAULT = 232;
const FILE_PANEL_DEFAULT = 340;
const AGENT_PANEL_MIN = 300;
const AGENT_PANEL_MAX = 760;
// Keep the file tree docked on compact desktop windows (e.g. 960px).
const MIN_WORKSPACE_CHAT_WIDTH = 360;
const browserDefaultWidth = () => Math.round(Math.min(720, Math.max(320, window.innerWidth * 0.38)));
const TOOL_PANEL_MIN = 320;
const CATALOG_MIN = 280;
type PanelSide = "browser" | "left" | "right" | "editor" | "agent" | "tools";
const panelWidthKey = (side: PanelSide) => `pi-harness:${side}-panel-width`;

// CSS zoom can change layout width without a window resize. Read the latest
// width during keyboard resizing too, before the next observer notification.
function observeWorkspaceWidth(onChange: () => void) {
	const observer = new ResizeObserver(onChange);
	observer.observe(document.body);
	return () => observer.disconnect();
}

function readPanelWidth(side: PanelSide): number {
	let v = Number(localStorage.getItem(panelWidthKey(side)));
	if (side === "left" && !localStorage.getItem("pi-harness:balanced-sidebar-width-v1")) {
		// Adopt the balanced default once; preserve other user-resized widths.
		if (v === 204 || v === 240 || v === 256) {
			v = PANEL_DEFAULT;
			localStorage.setItem(panelWidthKey(side), String(v));
		}
		localStorage.setItem("pi-harness:balanced-sidebar-width-v1", "1");
	}
	if (side === "left" && Number.isFinite(v) && v >= PANEL_MIN && v <= PANEL_MAX) return Math.max(LEFT_PANEL_MIN, v);
	if (side === "agent") return v >= AGENT_PANEL_MIN && v <= AGENT_PANEL_MAX ? v : 0;
	if (side === "tools") return Number.isFinite(v) && v >= TOOL_PANEL_MIN ? v : 0;
	if (side === "browser") return Number.isFinite(v) && v >= PANEL_MIN ? v : browserDefaultWidth();
	return Number.isFinite(v) && v >= PANEL_MIN && v <= PANEL_MAX ? v : side === "editor" ? 480 : side === "right" ? FILE_PANEL_DEFAULT : PANEL_DEFAULT;
}

/** 面板与主区之间的拖拽分隔条：拖动改宽度，双击复位。 */
function ResizeHandle({
	side,
	width,
	minWidth,
	onResize,
	onReset,
}: {
	side: PanelSide;
	width: number;
	minWidth?: number;
	onResize: (w: number) => void;
	onReset?: () => void;
}) {
	const t = useT();
	const minimum = minWidth ?? (side === "left" ? LEFT_PANEL_MIN : side === "agent" ? AGENT_PANEL_MIN : side === "tools" ? TOOL_PANEL_MIN : PANEL_MIN);
	const cleanup = useRef<() => void>(() => {});
	useEffect(() => () => cleanup.current(), []);
	function dimensions(handle: HTMLDivElement) {
		const current = side === "editor" || side === "browser" ? handle.nextElementSibling?.getBoundingClientRect().width ?? width : width;
		if (side === "editor") {
			// Other (hidden) workbench views can sit between chat and the handle.
			const chat = handle.parentElement?.querySelector(":scope > .view-pane.preview-open:not(.hidden) .main");
			return { current, maximum: Math.max(PANEL_MIN, current + (chat?.getBoundingClientRect().width ?? 0) - 180) };
		}
		if (side === "browser") return { current, maximum: Math.floor((handle.parentElement?.clientWidth ?? window.innerWidth) * 0.85) };
		if (side === "tools") return { current, maximum: Math.max(minimum, (handle.parentElement?.clientWidth ?? window.innerWidth) - MIN_WORKSPACE_CHAT_WIDTH - 12) };
		if (side === "agent") return { current, maximum: Math.min(AGENT_PANEL_MAX, Math.max(minimum, (handle.parentElement?.clientWidth ?? window.innerWidth) - MIN_WORKSPACE_CHAT_WIDTH - 12)) };
		return { current, maximum: PANEL_MAX };
	}
	const onPointerDown = useCallback(
		(e: ReactPointerEvent<HTMLDivElement>) => {
			if (e.button !== 0) return;
			cleanup.current();
			e.preventDefault();
			const handle = e.currentTarget;
			handle.setPointerCapture(e.pointerId);
			const startX = e.clientX;
			const { current: startW, maximum: maxWidth } = dimensions(handle);
			let last = startW;
			const move = (ev: PointerEvent) => {
				if (ev.pointerId !== e.pointerId) return;
				// 左侧手柄向右拖变宽，右侧相反
				const delta = side === "left" ? ev.clientX - startX : startX - ev.clientX;
				last = Math.min(maxWidth, Math.max(minimum, Math.round(startW + delta)));
				onResize(last);
			};
			const up = (event?: PointerEvent) => {
				if (event && event.pointerId !== e.pointerId) return;
				window.removeEventListener("pointermove", move);
				window.removeEventListener("pointerup", up);
				window.removeEventListener("pointercancel", up);
				handle.removeEventListener("lostpointercapture", up);
				if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
				document.body.classList.remove("panel-resizing");
				localStorage.setItem(panelWidthKey(side), String(last));
				cleanup.current = () => {};
			};
			window.addEventListener("pointermove", move);
			window.addEventListener("pointerup", up);
			window.addEventListener("pointercancel", up);
			handle.addEventListener("lostpointercapture", up);
			cleanup.current = up;
			document.body.classList.add("panel-resizing");
		},
		[side, width, onResize, minimum],
	);
	return (
		<div
			className={`resize-handle resize-${side === "editor" || side === "agent" || side === "tools" ? "right" : side}`}
			title={t("dragToResize")}
			role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t("dragToResize")}
			aria-valuenow={width} aria-valuemin={minimum}
			onKeyDown={event => {
				if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
				event.preventDefault();
				const { current, maximum } = dimensions(event.currentTarget);
				const delta = (event.key === "ArrowRight" ? 16 : -16) * (side === "left" ? 1 : -1);
				const next = Math.max(minimum, Math.min(maximum, current + delta));
				onResize(next); localStorage.setItem(panelWidthKey(side), String(next));
			}}
			onPointerDown={onPointerDown}
			onDoubleClick={() => {
				if (onReset) { onReset(); return; }
				const value = side === "browser" ? browserDefaultWidth() : side === "agent" || side === "tools" ? 0 : side === "editor" ? 480 : side === "right" ? FILE_PANEL_DEFAULT : PANEL_DEFAULT;
				onResize(value);
				localStorage.setItem(panelWidthKey(side), String(value));
			}}
		/>
	);
}


type ViewName = "chat" | "wiki" | "nodes";
type Drawer = "left" | "files" | "tasks" | "agent" | ToolKind | null;

/** Wiki 聊天展开状态（随标签页）。 */
const WIKI_CHAT_KEY = "pi-wiki-chat-open";
/** 上次 Wiki 的工作区与文档（存 localStorage，跨退出保留，顶栏重进用）。 */
const WIKI_WORKSPACE_KEY = "pi-wiki-workspace";

export function App() {
	const [browserOwner, setBrowserOwner] = useState<string>();
	const beforeClose = useRef(flushWindowSaves);
	useEffect(() => desktopAPI?.onBeforeClose?.(() => beforeClose.current()), []);
	const t = useT();
	const { chat, send: rawSend, dismissNotice, pushNotice, setPendingEcho, terminal, switching, switchError } = useChat();
	// Conversation selection can arrive before its snapshot. Never present the
	// previous conversation's transcript or usage under the new selection.
	const conversationState = chat.state?.conversationId === chat.activeConversationId ? chat.state : null;
	const activeBrowserOwner = conversationState?.runtime?.hostId ? conversationState.conversationId + "/" + conversationState.runtime.hostId : undefined;
	useEffect(() => {
		if (browserOwner && browserOwner !== activeBrowserOwner) setBrowserOwner(undefined);
	}, [browserOwner, activeBrowserOwner]);
	const [reviewRevision, setReviewRevision] = useState(0);
	const scmRevision = chat.scmDirty + reviewRevision;
	const refreshReview = useCallback(() => {
		setReviewRevision(value => value + 1);
		rawSend({ type: "get_git_branch" });
	}, [rawSend]);
	const workspaceScm = useWorkspaceScm(chat.state?.cwd ?? "", chat.ready && !switching, scmRevision, chat.scmPanelResults.status ?? null, rawSend);
	const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
	const attachmentDrafts = useRef(new Map<string, PendingAttachment[]>());
	const attachmentKey = useRef(chat.activeConversationId);
	const skillInputRef = useRef<((command: string) => boolean) | null>(null);
	const browserInputRef = useRef<((owner: string, screenshot?: File) => boolean) | null>(null);
	useLayoutEffect(() => {
		if (attachmentKey.current !== chat.activeConversationId) {
			if (attachments.length) attachmentDrafts.current.set(attachmentKey.current, attachments);
			else attachmentDrafts.current.delete(attachmentKey.current);
			attachmentKey.current = chat.activeConversationId;
			setAttachments(attachmentDrafts.current.get(chat.activeConversationId) ?? []);
			attachmentDrafts.current.delete(chat.activeConversationId);
		}
	}, [chat.activeConversationId, attachments]);
	const [previewFile, setPreviewFile] = useState<PreviewFile | null>(null);
	const documentPreview = !!previewFile && !previewFile.evidence && /\.(md|markdown)$/i.test(previewFile.path);
	const codePreview = !!previewFile && !previewFile.evidence && !isWikiWindow && !documentPreview && !/\.svg$/i.test(previewFile.name) && !!langFromPath(previewFile.name);
	const inlinePreview = !!previewFile && !documentPreview && !codePreview;
	const previousPreview = useRef<PreviewFile | null>(null);
	useLayoutEffect(() => {
		const previous = previousPreview.current;
		if (previous && !previous.evidence && (previous.cwd !== previewFile?.cwd || previous.path !== previewFile?.path)) {
			setAttachments(keepNonPreviewAttachments);
			for (const [id, draft] of attachmentDrafts.current) {
				attachmentDrafts.current.set(id, keepNonPreviewAttachments(draft));
			}
		}
		previousPreview.current = previewFile;
	}, [previewFile]);
	// 当前文件（0.50.0 语义）：预览面板的严格镜像 — chip 跟随打开的文件，
	// 发送时经 contextReader 取编辑器快照（含未保存修改）。
	const contextReader = useRef<ReadCurrentFile | null>(null);
	// 发送即保存：脏草稿先经编辑器落盘，再发送携带快照的消息。
	const contextSaver = useRef<SaveCurrentFile | null>(null);
	const [currentFile, setCurrentFile] = useState<CurrentFileContext | null>(null);
	const wikiContextReader = useRef<ReadCurrentFile | null>(null);
	const wikiContextSaver = useRef<SaveCurrentFile | null>(null);
	const [wikiCurrentFile, setWikiCurrentFile] = useState<CurrentFileContext | null>(null);
	useLayoutEffect(() => {
		if (!previewFile) return;
		const evidence = previewFile.evidence;
		if (evidence && (switching || evidence.conversationId !== chat.activeConversationId || evidence.sessionId !== conversationState?.sessionId)
			|| !switching && chat.state?.cwd && previewFile.cwd !== chat.state.cwd) setPreviewFile(null);
	}, [switching, chat.state?.cwd, chat.activeConversationId, conversationState?.sessionId, previewFile]);
	useEffect(() => {
		const closeEvidence = () => setPreviewFile(current => current?.evidence ? null : current);
		window.addEventListener(PROJECT_WORKSPACE_SELECTION_EVENT, closeEvidence);
		return () => window.removeEventListener(PROJECT_WORKSPACE_SELECTION_EVENT, closeEvidence);
	}, []);
	const fileGuard = useRef<FileNavigationGuard | null>(null);
	const wikiGuard = useRef<((next: () => void, cancel?: () => void) => void) | null>(null);
	const { coordinator: wikiCoordinator, busy: wikiBusy } = useWikiCoordinator(chat.state?.conversationId ?? "", !!chat.state?.isStreaming, chat.ready && !switching, chat.state?.sessionId);
	const guardWiki = () => new Promise<boolean>(resolve => { if (wikiGuard.current) wikiGuard.current(() => resolve(true), () => resolve(false)); else resolve(true); });
	const wikiSave = useRef<(() => Promise<boolean>) | null>(null);
	const [welcomeKey, setWelcomeKey] = useState(0);
	const send = useCallback((message: ChatAction) => {
		const navigation = message.type === "switch_conversation" || message.type === "new_chat" || message.type === "set_cwd" || message.type === "switch_session" ||
			(message.type === "prompt" && /^\/cwd(?:\s|$)/.test(message.text));
		if (navigation && message.type !== "prompt" && wikiCoordinator.busy()) return false;
		if (navigation && wikiGuard.current) { const operation = wikiCoordinator.begin(); if (operation) void guardWiki().then(ok => { if (ok) rawSend(message); }).finally(operation.release); return false; }
		if (navigation && fileGuard.current) {
			setView("chat");
			fileGuard.current(() => { if (rawSend(message) && message.type !== "switch_session") setPreviewFile(null); });
			return false;
		}
		const sent = rawSend(message);
		// New Chat can reuse the same empty session. Replay only the welcome,
		// without remounting the composer or discarding its draft.
		if (sent && message.type === "new_chat") setWelcomeKey(key => key + 1);
		return sent;
	}, [rawSend]);
	/** Full-window file drag in progress (issue #19) — shows the app-wide
	 *  drop overlay; drop anywhere attaches, the input bar keeps priority via
	 *  its own stopPropagation handlers. */
	const [appDragOver, setAppDragOver] = useState(false);
	useEffect(() => {
		const clear = () => setAppDragOver(false);
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") clear(); };
		// Capture also sees drops consumed by child upload/editor handlers.
		window.addEventListener("drop", clear, true);
		window.addEventListener("dragend", clear, true);
		window.addEventListener("blur", clear);
		window.addEventListener("keydown", onKey, true);
		return () => {
			window.removeEventListener("drop", clear, true);
			window.removeEventListener("dragend", clear, true);
			window.removeEventListener("blur", clear);
			window.removeEventListener("keydown", onKey, true);
		};
	}, []);
	const [contentMode, setContentMode] = useState<"workspace" | "notes" | "playground">("workspace");
	const notesOpen = contentMode === "notes";
	const scratchOpen = contentMode === "playground";
	const [manageModelsOpen, setManageModelsOpen] = useState(false);
	const [manageProvider, setManageProvider] = useState<string>();
	const openManageModels = useCallback((provider?: string) => {
		setManageProvider(provider);
		setManageModelsOpen(true);
	}, []);
	const manageModels = chat.ready && chat.state?.runtime ? openManageModels : undefined;
	const notes = useNotes(notesOpen, chat.status === "open");
	// Where execution is allowed is a server answer, so it is fetched once and
	// refreshed on focus/online/reconnect rather than derived from local state.
	const playground = usePlayground(chat.status === "open");
	const sendToPi = useCallback((text: string) => appendComposerText(chat.activeConversationId, text), [chat.activeConversationId]);
	const playgroundHost = useMemo(() => ({
		status: playground.status, thinkingWrap: chat.settings?.thinkingWrap ?? false,
		conversationId: chat.activeConversationId, sendToPi, manageModels,
	}), [playground.status, chat.settings?.thinkingWrap, chat.activeConversationId, sendToPi, manageModels]);
	const [view, setView] = useState<ViewName>(isWikiWindow ? "wiki" : "chat");
	const browserOpen = !!browserOwner && browserOwner === activeBrowserOwner && view === "chat" && !switching && chat.ready;
	const [wikiFileRequest, setWikiFileRequest] = useState<{ cwd: string; conversationId: string; path: string; token: string; location?: WikiLocation; previewOnly?: boolean } | null>(null);
	// 媒体/代码预览（issue #119）：无文本上下文、不产生当前文件 chip，但不禁用聊天输入。
	const wikiMediaPreview = !!wikiFileRequest?.path && !isWikiDocumentPath(wikiFileRequest.path);
	const [wikiCurrentIncluded, setWikiCurrentIncluded] = useState(false);
	const [wikiReferences, setWikiReferences] = useState<string[]>([]);
	const [wikiContext, setWikiContext] = useState<{ sessionId: string; documentPath?: string } | null>(null);
	const wikiContextSession = wikiContext?.sessionId;
	const wikiBoundPath = wikiContextSession === chat.state?.sessionId ? wikiContext?.documentPath : undefined;
	const [wikiContextFailed, setWikiContextFailed] = useState(false);
	const [wikiContextAttempt, setWikiContextAttempt] = useState(0);
	const [wikiSelection, setWikiSelection] = useState<{ token: string; sessionId: string; project: WikiProjectReference } | null>(null);
	const wikiProject = wikiSelection && wikiSelection.token === wikiFileRequest?.token && wikiSelection.sessionId === chat.state?.sessionId ? wikiSelection.project : null;
	const wikiProjectRef = useRef(wikiProject);
	wikiProjectRef.current = wikiProject;
	const [wikiChatHost, setWikiChatHost] = useState<HTMLElement | null>(null);
	const [wikiChatOpen, setWikiChatOpen] = useState(() => {
		try { return sessionStorage.getItem(WIKI_CHAT_KEY) === "true"; } catch { return false; }
	});
	useEffect(() => {
		if (!isWikiWindow) return;
		try { sessionStorage.setItem(WIKI_CHAT_KEY, String(wikiChatOpen)); } catch { /* Optional preference. */ }
	}, [wikiChatOpen]);
	const [wikiChatWidth, resizeWikiChat] = useWikiPanelWidth("chat");
	const wikiRequestRef = useRef(wikiFileRequest);
	wikiRequestRef.current = wikiFileRequest;
	const [chatReference, setChatReference] = useState<ChatReferenceRequest | null>(null);
	const wikiCurrent = useRef({ cwd: chat.state?.cwd, conversationId: chat.state?.conversationId ?? chat.activeConversationId, sessionId: chat.state?.sessionId });
	wikiCurrent.current = { cwd: chat.state?.cwd, conversationId: chat.state?.conversationId ?? chat.activeConversationId, sessionId: chat.state?.sessionId };
	// —— Wiki mode（独立窗口 + 持久化 Wiki 会话，ADR-0003）——
	// 进入 Wiki mode 前的普通对话锚点：退出时切回它（Q16）。
	const wikiNormalAnchor = useRef<{ cwd: string; conversationId: string } | null>(null);
	// 运行中任务的中断确认（Q13：取消 / 中断并继续）。
	const [cwdNoticePicker, setCwdNoticePicker] = useState<number | null>(null);
	const [wikiFolderPicker, setWikiFolderPicker] = useState(false);
	const [wikiFolderError, setWikiFolderError] = useState<string>();
	const [wikiFolderPending, setWikiFolderPending] = useState<{ path: string } | null>(null);
	const wikiFolderOpening = useRef(false);
	const [wikiInterrupt, setWikiInterrupt] = useState<{ run: (operation: WikiOperation) => Promise<unknown>; operation: WikiOperation; conversationId: string; sessionId?: string } | null>(null);
	const runWikiOperation = (run: (operation: WikiOperation) => Promise<unknown>, interruptible = false) => {
		const operation = wikiCoordinator.begin();
		if (!operation) return;
		const source = wikiCurrent.current;
		void (async () => {
			let handedToDialog = false;
			try {
				if (interruptible && source.cwd && chat.state?.wiki) {
					const activity = await wikiRequest<{ sessionId: string; isStreaming: boolean }>(source.cwd, "chat-context", { conversationId: source.conversationId }, AbortSignal.timeout(30000));
					if (activity.sessionId !== source.sessionId || !operation.accepts(wikiCurrent.current, source)) return;
					wikiCoordinator.observe(source.conversationId, activity.isStreaming, true, activity.sessionId);
					if (activity.isStreaming) {
						handedToDialog = true;
						setWikiInterrupt({ run, operation, conversationId: source.conversationId, sessionId: source.sessionId });
						return;
					}
				}
				await run(operation);
			} catch (error) { pushNotice("error", (error as Error).message); }
			finally { if (!handedToDialog) operation.release(); }
		})();
	};
	const folderOperation = useRef<WikiOperation | null>(null);
	const folderComplete = useRef<(() => void) | null>(null);
	const library = useWikiWindowSession({
		chat, switching: !!switching, switchError: !!switchError, opened: !!wikiFileRequest,
		send: rawSend,
		enter: (path, reuse) => enterWiki(path, reuse),
		restore: stored => {
			wikiNormalAnchor.current = stored.anchor ?? null;
			setWikiFileRequest({ cwd: stored.cwd, conversationId: stored.conversationId, path: stored.path ?? "", token: randomUuid() });
			setView("wiki");
		},
		changeFolder: path => pickWikiFolder(path),
		warn: message => pushNotice("warning", message),
	});
	const wikiPersist = library.session.persist;
	const libraryReady = library.ready, librarySaving = library.saving;
	/** 进入时恢复当前文档的独立 Wiki 历史，
	 * 携带当前文档的当前文件 chip。调用方已处理运行中任务的确认。 */
	const enterWiki = useCallback(async (path: string | null, reuseInitial = false, held?: WikiOperation, location?: WikiLocation) => {
		const current = wikiCurrent.current;
		// Destructured locals keep the non-undefined narrowing inside the closure below.
		const wikiCwd = current.cwd, activeId = current.conversationId;
		if (!wikiCwd || !activeId || switching) return false;
		const operation = held ?? wikiCoordinator.begin();
		if (!operation) return false;
		// 媒体/代码等只读预览不绑定文档会话（issue #119）：沿用当前 Wiki 会话，
		// 仅切换正文预览；当前不是 Wiki 会话时（如刷新后直接打开媒体）先建空白会话。
		const restricted = !!path && wikiRestrictedPath(path);
		const media = path !== null && !isWikiDocumentPath(path);
		const create = (conversationId: string) => wikiRequest<{ conversationId: string }>(wikiCwd, path && !media ? "chat-document" : "new-conversation", { path: media ? undefined : (path ?? undefined), conversationId });
		try {
			// The exit/switch snapshot can lag behind a fast re-entry: the cached
			// conversation id may already be gone server-side. One retry with the
			// (by then settled) current id covers that race.
			let result: { conversationId: string; sessionId?: string };
			try {
				result = restricted || (!wikiFileRequest?.previewOnly && wikiFileRequest?.cwd === wikiCwd && wikiFileRequest.conversationId === activeId && wikiFileRequest.path === (path ?? "")) || (media && chat.state?.wiki === true)
					? { conversationId: activeId, sessionId: chat.state?.sessionId }
					: media
						? await create(activeId)
						: await wikiRequest<{ conversationId: string; sessionId: string }>(wikiCwd, path ? "chat-document" : "chat-resume", { conversationId: activeId, path: path ?? undefined }).catch(error => {
							if (!reuseInitial || path) throw error;
							pushNotice("warning", (error as Error).message);
							return { conversationId: activeId, sessionId: chat.state?.sessionId };
						});
			} catch (error) {
				if (!(error instanceof Error) || !/Conversation unavailable/.test(error.message)) throw error;
				const refreshed = wikiCurrent.current;
				if (refreshed.cwd !== wikiCwd || !refreshed.conversationId || refreshed.conversationId === activeId) throw error;
				result = await create(refreshed.conversationId);
			}
			if (!operation.accepts(wikiCurrent.current, current, { cwd: wikiCwd, conversationId: result.conversationId, sessionId: result.sessionId })) return false;
			// Wiki 独立窗口没有可回切的普通对话锚点——退出即关窗。
			const anchor = isWikiWindow ? null : view === "wiki" && wikiFileRequest ? wikiNormalAnchor.current : { cwd: wikiCwd, conversationId: activeId };
			wikiNormalAnchor.current = anchor;
			try { localStorage.setItem(WIKI_WORKSPACE_KEY, JSON.stringify({ cwd: wikiCwd, path })); } catch { /* best effort */ }
			setWikiSelection(null);
			setDrawer(null);
			// URL 即窗口契约（ADR-0003）：Wiki 独立窗口内切换文档时同步 doc 参数，
			// 刷新的自举与恢复据此判断是否同一文档，复用窗口导航也以它为准。
			if (isWikiWindow) {
				try {
					const url = new URL(window.location.href);
					url.searchParams.set("cwd", wikiCwd);
					if (path) url.searchParams.set("doc", path); else url.searchParams.delete("doc");
					window.history.replaceState(null, "", url);
				} catch { /* replaceState 不可用（异常 origin 等）时跳过，仅影响刷新恢复 */ }
			}
			setWikiFileRequest({ cwd: wikiCwd, conversationId: result.conversationId, path: path ?? "", token: randomUuid(), location, previewOnly: restricted });
			if (!restricted) wikiPersist({ client: wikiWindowClient(), cwd: wikiCwd, conversationId: result.conversationId, sessionId: result.sessionId, path, anchor });
			setView("wiki");
			return true;
		} catch (e) {
			// File reads have separate workspace authorization. No assistant, draft attachment or
			// persisted session may use the unrelated conversation while the binding is unavailable.
			if (isWikiWindow && (!wikiFileRequest || wikiFileRequest.previewOnly) && operation.accepts(wikiCurrent.current, current)) {
				setWikiFileRequest({ cwd: wikiCwd, conversationId: activeId, path: path ?? "", token: randomUuid(), previewOnly: true });
				setView("wiki");
			} else pushNotice("error", (e as Error).message);
			return false;
		}
		finally { if (!held) operation.release(); }
	}, [switching, view, wikiFileRequest, pushNotice, wikiPersist, chat.state?.sessionId, wikiCoordinator]);
	useEffect(() => {
		setWikiContext(null); setWikiContextFailed(false); setWikiReferences([]);
		if (!chat.ready || !wikiFileRequest || wikiFileRequest.previewOnly || !chat.state?.wiki || chat.activeConversationId !== wikiFileRequest.conversationId) return;
		const controller = new AbortController();
		void wikiRequest<{ sessionId: string; references: string[]; documentPath?: string }>(wikiFileRequest.cwd, "chat-context", { conversationId: wikiFileRequest.conversationId },
			AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])).then(result => {
			if (controller.signal.aborted) return;
			if (result.sessionId !== chat.state?.sessionId) { setWikiContextFailed(true); return; }
			setWikiReferences(result.references);
			setWikiContext({ sessionId: result.sessionId, documentPath: result.documentPath });
		}).catch(() => { if (!controller.signal.aborted) setWikiContextFailed(true); });
		return () => controller.abort();
	}, [wikiFileRequest?.cwd, wikiFileRequest?.conversationId, wikiFileRequest?.previewOnly, chat.ready, chat.state?.wiki, chat.state?.sessionId, chat.activeConversationId, wikiContextAttempt]);
	const updateWikiReferences = async (references: string[]) => {
		const current = wikiRequestRef.current;
		if (!current) return;
		const result = await wikiRequest<{ references: string[] }>(current.cwd, "chat-references", { conversationId: current.conversationId, references });
		if (wikiRequestRef.current?.conversationId === current.conversationId && wikiCurrent.current.cwd === current.cwd) setWikiReferences(result.references);
	};
	const wikiChatAction = (action: string, id?: string) => {
		const current = wikiRequestRef.current;
		const source = wikiCurrent.current;
		if (!current || current.previewOnly || wikiContextSession !== source.sessionId || (wikiMediaPreview && !wikiBoundPath)) return;
		runWikiOperation(async operation => {
			if (wikiRequestRef.current?.token !== current.token || !await wikiSave.current?.()) return;
			if (!operation.current() || wikiRequestRef.current?.token !== current.token) return;
			const result = await wikiRequest<{ conversationId: string; sessionId: string }>(current.cwd, action, { conversationId: current.conversationId, id, path: wikiBoundPath });
			if (!operation.accepts(wikiCurrent.current, source, { cwd: current.cwd, conversationId: result.conversationId, sessionId: result.sessionId })) return;
			setWikiSelection(null);
			if (action === "chat-new") setWikiChatOpen(true);
			setWikiFileRequest({ ...current, conversationId: result.conversationId, token: randomUuid() });
			wikiPersist({ client: wikiWindowClient(), cwd: current.cwd, conversationId: result.conversationId, sessionId: result.sessionId, path: current.path, anchor: wikiNormalAnchor.current });
		}, true);
	};
	const wikiAction = useRef(wikiChatAction);
	wikiAction.current = wikiChatAction;
	const openWikiDocument = async (path: string | null, location?: WikiLocation) => {
		if (switching) return;
		const source = wikiCurrent.current;
		runWikiOperation(async operation => {
			if (await guardWiki() && operation.accepts(wikiCurrent.current, source)) await enterWiki(path, false, operation, location);
		}, path === null || (!wikiRestrictedPath(path) && isWikiDocumentPath(path)));
	};
	const pickWikiFolder = (path: string) => {
		if (!chat.ready || switching || wikiFolderPending) return;
		const source = wikiCurrent.current;
		runWikiOperation(async operation => {
			if (!await guardWiki() || !operation.accepts(wikiCurrent.current, source)) return;
			setWikiFolderError(undefined); setWikiFolderPicker(true);
			if (!rawSend({ type: "set_cwd", path, source: "ui" })) { setWikiFolderError(t("wikiFolderOpenFailed")); return; }
			folderOperation.current = operation;
			setWikiFolderPending({ path });
			await new Promise<void>(resolve => {
				const timer = setTimeout(() => { wikiFolderOpening.current = false; setWikiFolderPending(null); setWikiFolderError(t("wikiFolderOpenFailed")); resolve(); }, 30000);
				folderComplete.current = () => { clearTimeout(timer); resolve(); };
			});
		}, true);
	};
	// useChat clears switching only after the request acknowledgement AND the
	// authoritative target snapshot. Never create a Wiki chat on a cached preview.
	useEffect(() => {
		if (!wikiFolderPending || switching || !chat.ready || wikiFolderOpening.current || !folderOperation.current?.current()) return;
		if (switchError) {
			setWikiFolderPending(null); folderComplete.current?.();
			setWikiFolderError(t("wikiFolderOpenFailed"));
			return;
		}
		if (wikiFileRequest && wikiFileRequest.cwd === chat.state?.cwd && wikiFileRequest.conversationId === chat.activeConversationId) {
			wikiFolderOpening.current = true;
			void library.session.folderOpened(wikiFileRequest.cwd).then(ok => { if (ok) setWikiFolderPicker(false); }).finally(() => {
				wikiFolderOpening.current = false; setWikiFolderPending(null); folderComplete.current?.();
			});
			return; // Same folder.
		}
		wikiFolderOpening.current = true;
		const operation = folderOperation.current, complete = folderComplete.current;
		void enterWiki(null, false, operation).then(async ok => {
			if (!operation.current()) return;
			setWikiFolderPending(null);
			if (ok) {
				if (wikiCurrent.current.cwd && !await library.session.folderOpened(wikiCurrent.current.cwd)) return;
				setWikiFolderPicker(false);
			}
			else setWikiFolderError(t("wikiFolderOpenFailed"));
		}).finally(() => {
			if (folderOperation.current !== operation) return;
			wikiFolderOpening.current = false; complete?.(); folderOperation.current = null;
		});
	}, [wikiFolderPending, switching, chat.ready, chat.state?.cwd, chat.activeConversationId, switchError, wikiFileRequest, enterWiki, t]);

	/** 退出 Wiki mode：脏草稿先保存；运行中任务确认中断；切回进入前的普通对话，
	 * 运行实例可回收，独立 Wiki 历史继续保留。 */
	const exitWiki = useCallback(() => {
		const source = wikiCurrent.current;
		const leave = () => {
			// Wiki 独立窗口：退出即关窗，客户端断开后由服务端逐出清理运行实例。
			if (isWikiWindow) {
				wikiPersist(null);
				wikiNormalAnchor.current = null;
				setWikiFileRequest(null);
				setView("chat");
				window.close(); // 脚本打开的窗口可关闭；被浏览器拒绝时停在 normal 视图兜底
				return;
			}
			const anchor = wikiNormalAnchor.current;
			const finish = () => {
				wikiPersist(null);
				wikiNormalAnchor.current = null;
				setWikiFileRequest(null);
				setView("chat");
			};
			if (anchor && chat.conversations.some(item => item.id === anchor.conversationId)) {
				if (rawSend({ type: "switch_conversation", id: anchor.conversationId })) finish();
			} else if (anchor) {
				// 锚点会话已被清理（如超出并发上限）：回到它所在的 workspace。
				if (rawSend({ type: "set_cwd", path: anchor.cwd, source: "ui" })) finish();
			} else finish();
		};
		runWikiOperation(async operation => { if (await guardWiki() && operation.accepts(wikiCurrent.current, source)) leave(); }, true);
	}, [chat.conversations, conversationState, wikiFileRequest, rawSend, wikiCoordinator]);
	const confirmWikiInterrupt = async () => {
		const pending = wikiInterrupt;
		setWikiInterrupt(null);
		if (!pending) return;
		try {
			if (wikiCurrent.current.conversationId !== pending.conversationId || wikiCurrent.current.sessionId !== pending.sessionId || !chat.ready || !rawSend({ type: "abort" })) throw new Error(t("stopUnavailable"));
			await wikiCoordinator.waitSettled(pending.conversationId, 30000, pending.sessionId);
			await pending.run(pending.operation);
		} catch (error) { pushNotice("error", error instanceof WikiCoordinationError ? t(error.reason === "timeout" ? "wikiInterruptTimeout" : "wikiInterruptChanged") : (error as Error).message); }
		finally { pending.operation.release(); }
	};
	const desktopCloseApproved = useRef(false);
	beforeClose.current = async () => {
		if (!isWikiWindow || (isKnowledgeLibraryWindow && !libraryReady && !wikiFileRequest)) return flushWindowSaves();
		if (desktopCloseApproved.current) { desktopCloseApproved.current = false; return true; }
		const operation = wikiCoordinator.begin();
		if (!operation) return false;
		const source = wikiCurrent.current;
		let handedToDialog = false;
		try {
			if (!source.cwd || !chat.ready) return false;
			const activity = await wikiRequest<{ sessionId: string; isStreaming: boolean }>(source.cwd, "chat-context", { conversationId: source.conversationId }, AbortSignal.timeout(30000));
			if (activity.sessionId !== source.sessionId || !operation.accepts(wikiCurrent.current, source)) return false;
			wikiCoordinator.observe(source.conversationId, activity.isStreaming, true, activity.sessionId);
			if (activity.isStreaming) {
				handedToDialog = true;
				setWikiInterrupt({ operation, conversationId: source.conversationId, sessionId: source.sessionId, run: async held => {
					if (await flushWindowSaves() && held.accepts(wikiCurrent.current, source)) {
						held.release(); desktopCloseApproved.current = true; desktopAPI?.windowAction("close");
					}
				} });
				return false;
			}
			return await flushWindowSaves() && operation.accepts(wikiCurrent.current, source);
		} catch (error) { pushNotice("error", (error as Error).message); return false; }
		finally { if (!handedToDialog) operation.release(); }
	};
	const enterWikiMode = useCallback(() => {
		if (view === "wiki") return;
		const wikiClientId = randomUuid();
		if (chat.activeConversationId) send({ type: "prepare_wiki", conversationId: chat.activeConversationId, wikiClientId });
		openKnowledgeLibrary(wikiClientId);
	}, [view, send, chat.activeConversationId]);
	useEffect(() => {
		if (!wikiFileRequest || wikiFileRequest.previewOnly || wikiFileRequest.conversationId !== chat.activeConversationId || wikiFileRequest.cwd !== chat.state?.cwd || !chat.state.sessionId) return;
		library.session.documentOpened({ client: wikiWindowClient(), cwd: wikiFileRequest.cwd, conversationId: wikiFileRequest.conversationId, sessionId: chat.state.sessionId, path: wikiFileRequest.path, anchor: wikiNormalAnchor.current });
	}, [wikiFileRequest, chat.activeConversationId, chat.state?.cwd, chat.state?.sessionId, wikiPersist]);
	const receiveWikiReference = useCallback((request: ChatReferenceRequest) => {
		const current = wikiCurrent.current;
		if (request.cwd !== current.cwd || request.conversationId !== current.conversationId) return;
		setChatReference(request);
		setWikiChatOpen(true);
	}, []);
	useEffect(() => {
		// 切换目录时 useChat 暂时展示缓存或 pending 会话。等目录回执和
		// 正式快照到齐再清理绑定，选错目录时仍能恢复原文档。
		if (switching) return;
		setChatReference(null);
		// 进入 Wiki 会改变 activeConversationId：只要新会话就是这个临时 Wiki 会话就保留；
		// 退出（切回锚点）时自然清理。
		setWikiFileRequest(current => current && current.conversationId === chat.activeConversationId ? current : null);
	}, [switching, chat.state?.cwd, chat.activeConversationId]);
	const saveWikiBeforePrompt = useCallback(async () => {
		const request = wikiFileRequest;
		if (!request) return true;
		if (wikiRequestRef.current?.token !== request.token) return false;
		const saved = await wikiSave.current?.();
		return !!saved && wikiRequestRef.current?.token === request.token && wikiCurrent.current.cwd === request.cwd && wikiCurrent.current.conversationId === request.conversationId;
	}, [wikiFileRequest, documentPreview]);
	const selectWikiProject = (project: WikiProjectReference | null) => {
		const current = wikiCurrent.current;
		if (!wikiFileRequest || wikiRequestRef.current?.token !== wikiFileRequest.token || current.cwd !== wikiFileRequest.cwd ||
			current.conversationId !== wikiFileRequest.conversationId || !current.sessionId || current.sessionId !== chat.state?.sessionId) return;
		wikiProjectRef.current = project;
		setWikiSelection(project ? { token: wikiFileRequest.token, sessionId: current.sessionId, project } : null);
	};
	const prepareChatPrompt = async (project?: WikiProjectReference | null) => {
		const current = wikiCurrent.current;
		if (!(await saveWikiBeforePrompt())) return false;
		if (wikiFileRequest) {
			const validSelection = () => wikiRequestRef.current?.token === wikiFileRequest.token && wikiProjectRef.current === (project ?? null) && current.sessionId === wikiCurrent.current.sessionId;
			if (!validSelection()) return false;
			if (project) await wikiRequest(wikiFileRequest.cwd, "chat-validate-project", { conversationId: current.conversationId, workspaceId: project.workspaceId, path: project.path });
			if (!validSelection()) return false;
			if (wikiContextSession !== chat.state?.sessionId) { pushNotice("warning", t("loadingSession")); return false; }
		}
		return current.cwd === wikiCurrent.current.cwd && current.conversationId === wikiCurrent.current.conversationId && (!wikiFileRequest || wikiRequestRef.current?.token === wikiFileRequest.token);
	};
	const visited = useRef(new Set<ViewName>(["chat"]));
	visited.current.add(view);
	// 已安装且未在设置面板禁用的插件（决定顶部菜单与视图加载）。
	const enabledPlugins = useMemo(
		() =>
			chat.plugins.filter(
				(p) => !chat.settings?.disabledPlugins?.includes(p.id),
			),
		[chat.plugins, chat.settings?.disabledPlugins],
	);
	// 已加载的插件视图（bundle 动态 import 完成后出现）。
	const [pluginViews, setPluginViews] = useState<LoadedPluginView[]>([]);
	const menuPlugins = useMemo(() => enabledPlugins.map(plugin => {
		if (plugin.error || pluginViews.some(entry => entry.info.id === plugin.id)) return plugin;
		return { ...plugin, error: t(plugin.hasClient ? "pluginViewUnavailable" : "pluginWithoutView") };
	}), [enabledPlugins, pluginViews, t]);
	useEffect(
		() => subscribeLoadedPluginViews(setPluginViews),
		[],
	);
	// 目录清单/禁用集合/epoch 变化 → 同步注册表：新增的拉取、消失的清理
	// （React 卸载对应 PluginView 时调用插件的 cleanup）、服务端 reload 后重拉。
	useEffect(() => {
		void syncPluginViews(enabledPlugins, chat.pluginsEpoch);
	}, [enabledPlugins, chat.pluginsEpoch]);
	// 左右面板可拖拽宽度（桌面端）：localStorage 持久化，双击手柄复位。
	const [leftCollapsed, setLeftCollapsed] = useState(false);
	useLayoutEffect(() => {
		setLeftCollapsed(view !== "chat");
		setDrawer(null);
	}, [view]);
	const [changesOpen, setChangesOpen] = useState(false);
	const changesLeftRestore = useRef<boolean | null>(null);
	const onChangesOpen = useCallback((open: boolean) => {
		setChangesOpen(open);
		if (open) setDrawer(null);
		if (open) setLeftCollapsed(previous => { changesLeftRestore.current = previous; return true; });
		else if (changesLeftRestore.current !== null) { setLeftCollapsed(changesLeftRestore.current); changesLeftRestore.current = null; }
	}, []);
	const collapseNavigationForTab = useCallback(() => {
		setLeftCollapsed(true);
		setDrawer(null);
		// Explicit top-bar navigation wins over temporary panel restoration.
		changesLeftRestore.current = null;
	}, []);
	const turns = useMemo(() => reviewTurns(conversationState?.messages ?? [], conversationState?.cwd ?? ""), [conversationState?.messages, conversationState?.cwd]);
	const [browserWidth, setBrowserWidth] = useState(() => readPanelWidth("browser"));
	const [leftWidth, setLeftWidth] = useState(() => readPanelWidth("left"));
	const [rightWidth, setRightWidth] = useState(() => readPanelWidth("right"));
	const resizeLeft = useCallback((w: number) => setLeftWidth(w), []);
	const [editorShare, setEditorShare] = useState(() => {
		const stored = Number(localStorage.getItem("pi-harness:editor-share"));
		return Number.isFinite(stored) && stored >= 0.15 && stored <= 0.85 ? stored : 0.45;
	});
	const resizeRight = useCallback((w: number) => setRightWidth(w), []);
	const resizeEditor = useCallback((w: number) => {
		const pane = document.querySelector(".view-pane.preview-open:not(.hidden)");
		const main = pane?.querySelector(".main");
		// The file column is a sibling of the panes now, not a child of the preview pane.
		const editor = document.querySelector(".layout > .drawer-right.preview-open");
		const available = (main?.getBoundingClientRect().width ?? 0) + (editor?.getBoundingClientRect().width ?? 0);
		if (available > 0) {
			const share = Math.min(0.85, Math.max(0.15, w / available));
			setEditorShare(share);
			localStorage.setItem("pi-harness:editor-share", String(share));
		}
	}, []);
	// All workbench tools use a single optional column. Only the selected
	// tool owns the width and the splitter, including across width changes.
	const [drawer, setDrawer] = useState<Drawer>(null);
	const tool = drawer === "plugins" || drawer === "skills" || drawer === "terminal" || drawer === "requests" ? drawer : null;
	const [pluginId, setPluginId] = useState<string>();
	const plugin = tool === "plugins" ? menuPlugins.find(item => item.id === pluginId && !item.error) : undefined;
	const [toolWidth, setToolWidth] = useState(() => readPanelWidth("tools"));
	const [expandedTool, setExpandedTool] = useState(false);
	const largeTool = tool === "terminal" || tool === "requests" || !!plugin;
	const [requestMonitorSummary, setRequestMonitorSummary] = useState<{ conversationId: string; errorCount: number; warnCount: number; totalRequests: number } | null>(null);
	const activeRequestSummary = requestMonitorSummary?.conversationId === chat.activeConversationId ? requestMonitorSummary : null;
	const openRequestMonitor = useCallback(() => {
		setDrawer(current => current === "requests" ? null : "requests");
	}, []);
	const showRequestMonitor = useCallback(() => {
		setDrawer("requests");
	}, []);
	const exportRequestTrace = useCallback(async () => {
		const clientId = conversationState?.clientId;
		const cid = conversationState?.conversationId;
		if (!clientId || !cid) return;
		try {
			const res = await fetch(requestExportUrl(clientId, cid), { method: "GET", credentials: "same-origin", cache: "no-store" });
			if (res.status === 404) {
				pushNotice("warning", t("rmUnavailable"));
				return;
			}
			if (!res.ok) {
				pushNotice("error", `${t("rmLoadError")}: HTTP ${res.status}`);
				return;
			}
			const blob = await res.blob();
			const match = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "");
			const objectUrl = URL.createObjectURL(blob);
			const link = document.createElement("a");
			link.href = objectUrl;
			link.download = match?.[1] ?? `pi-requests-${cid.slice(0, 12)}.json`;
			document.body.appendChild(link);
			link.click();
			link.remove();
			window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
		} catch (error) {
			pushNotice("error", `${t("rmLoadError")}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}, [conversationState?.clientId, conversationState?.conversationId, pushNotice, t]);
	const handleExportRequests = useCallback(() => { void exportRequestTrace(); }, [exportRequestTrace]);
	useEffect(() => {
		const clientId = conversationState?.clientId;
		const cid = conversationState?.conversationId;
		if (!chat.ready || !clientId || !cid || conversationState?.isStreaming || tool === "requests") return;
		const ac = new AbortController();
		void fetchRequestMonitor(clientId, cid, undefined, ac.signal).then(res => {
			if (ac.signal.aborted) return;
			if (res.status === "ok") {
				setRequestMonitorSummary({
					conversationId: res.snapshot.conversationId,
					errorCount: res.snapshot.summary.alertCounts.error,
					warnCount: res.snapshot.summary.alertCounts.warn,
					totalRequests: res.snapshot.summary.totalRequests,
				});
			} else if (res.status === "unavailable") {
				setRequestMonitorSummary(null);
			}
		});
		return () => ac.abort();
	}, [chat.ready, conversationState?.clientId, conversationState?.conversationId, conversationState?.stats?.totalMessages, conversationState?.isStreaming, tool]);
	useLayoutEffect(() => {
		if (!plugin) setPluginId(undefined);
		setExpandedTool(false);
	}, [tool, plugin?.id]);
	const returnFromTool = useRef<ToolKind | null>(null);
	const closeTool = useCallback(() => {
		returnFromTool.current = tool;
		setDrawer(null);
	}, [tool]);
	useLayoutEffect(() => {
		// The titlebar is inert until React commits the overlay's dismissal.
		const closed = returnFromTool.current;
		returnFromTool.current = null;
		if (!closed || tool) return;
		const trigger = document.querySelector<HTMLButtonElement>(`.unified-nav [data-nav-id="${closed}"]`);
		const fallback = closed === "requests" ? ".nav-settings" : ".nav-more";
		const restore = trigger?.getClientRects().length ? trigger : document.querySelector<HTMLButtonElement>(`.unified-nav ${fallback}`);
		restore?.focus({ preventScroll: true });
	}, [tool]);
	const [isMobile, setIsMobile] = useState(
		() => window.matchMedia("(max-width: 768px)").matches,
	);
	const [isNarrow, setIsNarrow] = useState(
		() => window.matchMedia("(max-width: 900px)").matches,
	);
	const viewportWidth = useSyncExternalStore(observeWorkspaceWidth, () => document.body.clientWidth);
	useEffect(() => {
		const mq = window.matchMedia("(max-width: 900px)");
		const onChange = (e: MediaQueryListEvent) => {
			setIsNarrow(e.matches);
			setDrawer(current => current === "left" ? null : current);
		};
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, []);
	useEffect(() => {
		const mq = window.matchMedia("(max-width: 768px)");
		const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, []);
	// Preserve readable navigation; the file column becomes an overlay when space runs out.
	const visibleLeftWidth = leftWidth;
	const roster = useSubagentTabs(conversationState);
	const [agentWidth, setAgentWidth] = useState(() => readPanelWidth("agent"));
	const showAgentTabs = !!roster.tabs.length && view === "chat" && !notesOpen && !scratchOpen && !browserOpen;
	const agentHere = showAgentTabs && !!roster.selected && drawer !== "tasks" && !tool;
	const workspaceWidth = viewportWidth - (leftCollapsed ? 56 : visibleLeftWidth);
	const dockSpace = workspaceWidth - MIN_WORKSPACE_CHAT_WIDTH;
	const agentOverlay = isNarrow || dockSpace < AGENT_PANEL_MIN + 12;
	const nodesOpen = view === "nodes";
	const modelProfile = nodesOpen ? "ssh" : scratchOpen ? "playground" : undefined;
	const compactRight = !inlinePreview && !isNarrow;
	const treeWidth = compactRight ? Math.min(rightWidth, Math.max(220, viewportWidth * 0.25)) : rightWidth;
	const visibleRightWidth = agentHere ? Math.min(agentWidth || Math.round(workspaceWidth * .46),
		AGENT_PANEL_MAX, Math.max(AGENT_PANEL_MIN, dockSpace - 12)) : treeWidth;
	const panelOverlay = isNarrow || dockSpace <= treeWidth;
	// A preview or agent tab owns its own space and never implicitly opens Files.
	const inlinePreviewHere = inlinePreview && view === "chat" && !agentHere && !changesOpen;
	const filesOverlay = !nodesOpen && !inlinePreviewHere && (agentHere ? agentOverlay : panelOverlay);
	type PanelTarget = ActivityTarget | { conversationId: string; section: "files" };
	const [panelTarget, setPanelTarget] = useState<PanelTarget>();
	const [control, setControl] = useState<ActivityControl>();
	const filesPane = useWorkspacePane("files");
	const tasksPane = useWorkspacePane("tasks", () => setPanelTarget(current => current?.section === "files" ? current : undefined));
	const showFiles = filesPane.show, showTasks = tasksPane.show;
	const activityId = conversationState?.conversationId;
	const activeTask = panelTarget?.conversationId === activityId && panelTarget?.section !== "files" && !panelTarget?.agentId ? panelTarget : undefined;
	const panelVisible = drawer === "files" && !nodesOpen && !agentHere && !notesOpen && !scratchOpen && !browserOpen && !inlinePreviewHere && !changesOpen;
	const rightOpen = agentHere ? !agentOverlay || drawer === "agent" : inlinePreviewHere || panelVisible;
	const panelHost = usePanelHost();
	const tasksOverlay = panelOverlay || nodesOpen || notesOpen || scratchOpen || browserOpen || inlinePreviewHere;
	const minToolWidth = largeTool ? TOOL_PANEL_MIN : CATALOG_MIN;
	const toolsOverlay = !!tool && (tasksOverlay || changesOpen || dockSpace < minToolWidth + 12);
	const toolExpanded = largeTool && expandedTool && !toolsOverlay;
	const chatPane = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (chatPane.current) chatPane.current.inert = toolExpanded;
	}, [toolExpanded]);
	const preferredToolWidth = largeTool ? toolWidth || Math.round(workspaceWidth * 0.5) : rightWidth;
	const visibleToolWidth = Math.max(minToolWidth, Math.min(preferredToolWidth, dockSpace - 12));
	const tasksVisible = drawer === "tasks";
	const closeTasks = useCallback(() => {
		setPanelTarget(current => current?.section === "files" ? current : undefined);
		setDrawer(current => current === "tasks" ? null : current);
	}, []);
	useLayoutEffect(() => {
		if (agentHere && agentOverlay) setDrawer("agent");
		else if (!agentHere) setDrawer(current => current === "agent" ? null : current);
	}, [agentHere, agentOverlay]);
	useEffect(() => {
		setPanelTarget(undefined);
		setControl(undefined);
	}, [activityId]);
	const closeAgent = (id: string) => {
		roster.close(id);
		if (roster.tabs.length === 1) {
			const returnToTasks = roster.tabs[0].opener?.closest('[data-pane="tasks"]');
			setDrawer(returnToTasks ? "tasks" : null);
		}
	};
	const visitPanel = useCallback((target: PanelTarget) => {
		if (target.section === "session") {
			setControl(target.section);
			return;
		}
		if (target.section === "agents" && target.agentId) {
			const agent = roster.byId.get(target.agentId);
			if (!agent) return;
			setContentMode("workspace");
			setView("chat");
			setBrowserOwner(undefined);
			setPanelTarget(target);
			setDrawer("agent");
			roster.open(agent);
			return;
		}
		if (target.section !== "files") {
			// A task visit must not navigate away from the file currently being edited.
			showTasks();
			setDrawer("tasks");
			setPanelTarget(target);
			return;
		}
		const show = () => {
			roster.select(undefined);
			setContentMode("workspace");
			setBrowserOwner(undefined);
			if (view === "chat") setPreviewFile(null);
			setDrawer("files");
			showFiles();
			setPanelTarget(target);
		};
		if (view === "chat" && fileGuard.current) fileGuard.current(show);
		else show();
	}, [showFiles, showTasks, view, roster.open, roster.select, roster.byId]);
	useEffect(() => {
		if (switching || !activityId || conversationState?.wiki || isWikiWindow || view === "wiki") return;
		const showActivity = (event: Event) => {
			const target = (event as CustomEvent<ActivityTarget>).detail;
			if (target?.conversationId && target.conversationId !== activityId) return;
			visitPanel({ conversationId: activityId, section: target?.section ?? "session", agentId: target?.agentId, jobId: target?.jobId });
		};
		window.addEventListener("pi_activity_open", showActivity);
		return () => window.removeEventListener("pi_activity_open", showActivity);
	}, [activityId, switching, conversationState?.wiki, isWikiWindow, view, visitPanel]);
	useLayoutEffect(() => {
		if (panelTarget?.section !== "files" || panelTarget.conversationId !== activityId || !panelVisible || filesOverlay) return;
		const tree = document.querySelector(".workspace-file-panel [role=tree]");
		const top = tree?.getBoundingClientRect().top ?? 0;
		// Focusing the root after every visit would reset a scrolled file list.
		const row = tree?.querySelector<HTMLButtonElement>('[aria-current="page"]') ??
			(tree?.scrollTop ? Array.from(tree.querySelectorAll<HTMLButtonElement>("button[data-tree-node]"))
				.find(item => item.getBoundingClientRect().top >= top) : tree?.querySelector<HTMLButtonElement>(".tree-root"));
		row?.focus({ preventScroll: true });
		row?.scrollIntoView({ block: "nearest" });
		setPanelTarget(undefined);
	}, [activityId, panelTarget, panelVisible, filesOverlay]);
	const attach = useCallback((
		path: string,
		name: string,
		mode: "inline" | "reference" | "lines",
		isDir = false,
		lines?: { start: number; end: number },
	) => {
		// Dedupe on path + mode + line range so the same file can be attached
		// multiple ways (e.g. full content AND a line range) without doubling.
		const key = `${path}|${mode}|${lines ? `${lines.start}-${lines.end}` : ""}`;
		setAttachments((prev) =>
			prev.some(
				(a) =>
					`${a.path}|${a.mode}|${a.lines ? `${a.lines.start}-${a.lines.end}` : ""}` ===
					key,
			)
				? prev
				: [...prev, { path, name, mode, isDir, ...(lines ? { lines } : {}) }],
		);
	}, []);
	const openPreview = useCallback((path: string, name: string) => {
		if (switching || !chat.state?.cwd) return;
		const cwd = chat.state.cwd;
		const open = () => {
			roster.select(undefined);
			setBrowserOwner(undefined);
			if (/\.(md|markdown)$/i.test(path)) {
				// Wiki 内部切文档；普通模式使用单文件弹窗和原聊天。
				if (view === "wiki") void openWikiDocument(path);
				else {
					setView("chat");
					// In the overlay layout an open chat covers the document itself.
					setWikiChatOpen(!window.matchMedia("(max-width: 900px)").matches);
					setPreviewFile({ path, name, cwd });
				}
			} else {
				// The inline editor lives in the conversation layout, so a file opened
				// from Review/Nodes brings the conversation back.
				setView("chat");
				setPreviewFile({ path, name, cwd });
			}
		};
		if (wikiGuard.current) { wikiGuard.current(open); return; }
		if (fileGuard.current) {
			// Reveal the existing draft before asking whether to leave it.
			setView("chat");
			fileGuard.current(open);
		} else open();
	}, [switching, chat.state?.cwd, chat.state?.model?.provider, chat.state?.model?.id, chat.state?.thinkingLevel, view, openWikiDocument, roster.select]);
	useEffect(() => {
		const onEvidence = (event: Event) => {
			const { id, line } = (event as CustomEvent<{ id?: unknown; line?: unknown }>).detail ?? {};
			if (view !== "chat" || isWikiWindow || switching || !conversationState || !chat.ready || typeof id !== "string" || !/^ev_[a-f0-9]{32}$/.test(id)) return;
			if (line !== undefined && (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1)) return;
			const { cwd, conversationId, sessionId } = conversationState;
			const open = () => {
				setBrowserOwner(undefined);
				setPreviewFile({ cwd, path: "", name: "", evidence: { id, line, conversationId, sessionId, openId: randomUuid() } });
			};
			if (fileGuard.current) fileGuard.current(open);
			else open();
		};
		window.addEventListener("pi-harness:open-evidence", onEvidence);
		return () => window.removeEventListener("pi-harness:open-evidence", onEvidence);
	}, [view, switching, conversationState, chat.ready]);
	useEffect(() => {
		const onToolFile = (event: Event) => {
			const detail = (event as CustomEvent<{ path?: string; line?: number }>).detail;
			const cwd = chat.state?.cwd?.replaceAll("\\", "/").replace(/\/$/, "");
			if (!cwd || typeof detail?.path !== "string") return;
			const path = detail.path.replaceAll("\\", "/");
			const relative = path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path;
			if (relative.startsWith("/") || /^[A-Za-z]:\//.test(relative) || relative.split("/").includes("..")) return;
			// Wiki owns its document sessions and read-only media previews. Its
			// navigation coordinator also handles interrupts and unsaved edits.
			if (view === "wiki") { void openWikiDocument(relative); return; }
			openPreview(relative, relative.split("/").at(-1) ?? relative);
			const line = detail.line;
			if (!Number.isInteger(line) || !line || line < 1) return;
			let attempts = 0;
			const reveal = () => {
				const openedPath = document.querySelector<HTMLElement>(".fp-file-path")?.title.replaceAll("\\", "/");
				if (openedPath !== `${cwd}/${relative}`) {
					if (++attempts < 40) window.setTimeout(reveal, 100);
					return;
				}
				const row = document.querySelector<HTMLElement>(`.fp-line[data-line="${line}"], .fp-edit-line[data-line="${line}"], .fp-markdown [data-source-start="${line}"]`) ??
					Array.from(document.querySelectorAll<HTMLElement>(".fp-markdown [data-source-start][data-source-end]")).find((element) =>
						Number(element.dataset.sourceStart) <= line && Number(element.dataset.sourceEnd) >= line);
				if (row) {
					const editor = row.closest(".fp-code-editor")?.querySelector<HTMLTextAreaElement>(".fp-editor");
					if (editor) {
						const lineHeight = Number.parseFloat(getComputedStyle(editor).lineHeight) || 22;
						editor.scrollTop = Math.max(0, (line - 1) * lineHeight - editor.clientHeight / 2);
						editor.dispatchEvent(new Event("scroll", { bubbles: true }));
					} else row.scrollIntoView({ block: "center" });
					row.classList.add("from-tool");
					window.setTimeout(() => row.classList.remove("from-tool"), 2000);
				} else if (++attempts < 40) window.setTimeout(reveal, 100);
			};
			window.setTimeout(reveal, 100);
		};
		window.addEventListener("pi-harness:open-tool-file", onToolFile);
		return () => window.removeEventListener("pi-harness:open-tool-file", onToolFile);
	}, [openPreview, openWikiDocument, view, chat.state?.cwd]);
	// Setup modal: one-time prompt when the pi agent config is missing.
	const [setupDismissed, setSetupDismissed] = useState(false);
	// Settings panel (system prompt / skills / extensions / presets).
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [settingsInitialTab, setSettingsInitialTab] = useState<"prompt" | "runtime" | "appearance">("runtime");
	// Background-task panel (AI-started servers — stop individually or all).
	// Global search panel (sessions / projects / workspace files).
	const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
	const [globalSearchFilesOnly, setGlobalSearchFilesOnly] = useState(false);
	// Seed from the first snapshot after navigation or reconnect. A live plan
	// gets one reveal, without moving focus from the prompt or the terminal.
	const previousTasks = useRef<typeof conversationState>(null);
	useEffect(() => {
		const current = chat.ready && !switching && !conversationState?.wiki ? conversationState : null;
		const previous = previousTasks.current;
		previousTasks.current = current;
		if (!current || !previous || !startsTaskList(previous, current)) return;
		if (view !== "chat" || notesOpen || scratchOpen || browserOpen || agentHere || previewFile || changesOpen) return;
		if ((drawer && drawer !== "files" && drawer !== "terminal") || settingsOpen || globalSearchOpen) return;
		if (drawer === "terminal" && document.querySelector(".terminal-view:focus-within")) return;
		if (drawer === "files" && document.querySelector(".file-list-host :is(.create-file-form, .tree-controls-menu)")) return;
		visitPanel({ conversationId: current.conversationId, section: "todos", revealOnly: true });
	}, [chat.ready, switching, conversationState, view, notesOpen, scratchOpen, browserOpen, agentHere, previewFile, changesOpen, drawer, settingsOpen, globalSearchOpen, visitPanel]);
	const openGlobalSearch = useCallback(() => { setGlobalSearchFilesOnly(false); setGlobalSearchOpen(true); }, []);
	const openFileSearch = useCallback(() => { setGlobalSearchFilesOnly(true); setGlobalSearchOpen(true); }, []);

	const [terminalFocus, setTerminalFocus] = useState<{ id: string }>();
	// 插件视图桥：插件无 chat 上下文，通过窗口事件请求在可见终端执行命令
	// 已有同名 tab 原地重跑，否则新建并自动切到终端视图。
	useEffect(() => {
		const onPluginRunCommand = (e: Event) => {
			const detail = (e as CustomEvent<{ title?: string; command?: string }>).detail;
			const title = detail?.title || "插件命令";
			const command = detail?.command;
			const workspace = chat.state;
			if (!command || !chat.ready || switching || !workspace?.workspaceId || workspace.conversationId !== chat.activeConversationId) return;
			const def: CommandDef = { name: title, command, cwd: "${pwd}" };
			// Only an explicit plugin request can run (or restart) a command. The
			// server publishes the tab and its output even if xterm is still loading.
			const existing = chat.terminals.find(tm => tm.command && tm.title === title);
			const id = existing?.id ?? randomUuid();
			if (!send({
				type: "run_command", workspaceId: workspace.workspaceId, terminalId: id,
				command: def, cols: existing?.cols ?? 80, rows: existing?.rows ?? 24,
			})) return;
			if (existing) terminal.restart(existing.id);
			else terminal.create({
				id, workspaceId: workspace.workspaceId, title, cwd: workspace.cwd,
				cols: 80, rows: 24, running: true, exitCode: null, command: def,
			});
			setTerminalFocus({ id });
			setDrawer("terminal");
		};
		window.addEventListener("pi-harness:plugin-run-command", onPluginRunCommand);
		return () => window.removeEventListener("pi-harness:plugin-run-command", onPluginRunCommand);
	}, [chat, terminal, send, switching]);

	// Ctrl+K / Cmd+K opens global search (also reachable via the topbar button).
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (wikiFileRequest || documentPreview || !(e.ctrlKey || e.metaKey) || !["k", "p"].includes(e.key.toLowerCase())) return;
			e.preventDefault();
			if (e.key.toLowerCase() === "p") openFileSearch();
			else openGlobalSearch();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [wikiFileRequest, documentPreview, openFileSearch, openGlobalSearch]);

	// -- sound notifications --------------------------------------------------
	const [sound, setSound] = useState<SoundSettings>(loadSoundSettings);
	const prevStreaming = useRef<boolean | null>(null);
	const prevDialogId = useRef<string | null>(null);
	const lastErrorNotice = useRef(0);
	// Remembers a terminal-view click made before the WebSocket is ready.
	const terminalOpenRequested = useRef(false);
	// Previous terminal list — drives the uninstall-finished watcher below.
	const prevTerminalsRef = useRef(chat.terminals);

	useEffect(() => {
		saveSoundSettings(sound);
	}, [sound]);

	useEffect(() => {
		const prev = prevTerminalsRef.current;
		prevTerminalsRef.current = chat.terminals;
		for (const tm of chat.terminals) {
			const cmd = tm.command?.command ?? "";
			const before = prev.find((p) => p.id === tm.id);
			if (!before?.running || tm.running) continue;
			if (
				cmd.startsWith("pi-harness install ") ||
				cmd.startsWith("pi-harness uninstall ")
			) {
				send({ type: "plugins_reload" });
			}
		}
	}, [chat.terminals, send]);

	// Run start / end cues (streaming edge transitions).
	useEffect(() => {
		const streaming = chat.state?.isStreaming ?? false;
		const prev = prevStreaming.current;
		prevStreaming.current = streaming;
		if (prev === null) return; // first observation — don't cue
		if (!prev && streaming) playSound("start", sound);
		else if (prev && !streaming) playSound("done", sound);
	}, [chat.state?.isStreaming, sound]);

	// Questionnaire cue — each new dialog id.
	useEffect(() => {
		const id = chat.dialog?.id ?? null;
		if (id !== null && id !== prevDialogId.current) {
			playSound("question", sound);
		}
		prevDialogId.current = id;
	}, [chat.dialog, sound]);

	// Error cue — new error notices only.
	useEffect(() => {
		const err = [...chat.notices].reverse().find((n) => n.level === "error");
		if (err && err.id !== lastErrorNotice.current) {
			lastErrorNotice.current = err.id;
			playSound("error", sound);
		}
	}, [chat.notices, sound]);

	const closePreview = useCallback(() => setPreviewFile(null), []);
	const attachPreviewLines = useCallback((path: string, name: string, start: number, end: number) => {
		attach(path, name, "lines", false, { start, end });
	}, [attach]);
	const inlineFilePaths = useMemo(() => new Set(attachments.filter(isInlineFile).map(item => item.path)), [attachments]);
	const removeInlineFiles = (path?: string) => setAttachments(current => current.filter(item => !isInlineFile(item) || (path !== undefined && item.path !== path)));
	const removeAttachment = (pathOrKey: string) =>
		setAttachments((prev) =>
			prev.filter((a) => (a.key ? a.key !== pathOrKey : a.path !== pathOrKey)),
		);
	const restoreAttachments = useCallback((items: PromptAttachment[]) => {
		const restored = items.map(item => ({ ...item, name: item.name || item.path.split(/[\\/]/).pop() || item.uploadPath?.split(/[\\/]/).pop() || t("attachment"),
			mode: item.mode ?? "inline", ...(item.path ? {} : { key: randomUuid() }) }));
		setAttachments(previous => {
			const next = [...previous];
			for (const item of restored) {
				if (!next.some(a => a.path === item.path && a.mode === item.mode && a.lines?.start === item.lines?.start && a.lines?.end === item.lines?.end
					&& a.imageData === item.imageData && a.fileData === item.fileData && a.uploadPath === item.uploadPath
					&& a.nativeRef?.entryId === item.nativeRef?.entryId && a.nativeRef?.index === item.nativeRef?.index && a.name === item.name)) next.push(item);
			}
			return next;
		});
	}, [t]);

	// Side panels live in mobile drawers — any action inside them (session
	// switch, cwd change, file list…) should close the drawer. Stable wrapper
	// so RightPanel's polling effect doesn't churn (send is stable).
	const panelSend = useCallback(
		(msg: ChatAction) => {
			// Only close the mobile drawer on an explicit navigation/action. Mounting
			// LeftPanel fires read-only list_* probes that must NOT collapse the
			// freshly-opened drawer (they run through panelSend too). Otherwise the
			// drawer opens and immediately snaps shut.
			if (
				!msg.type.startsWith("list_") &&
				!msg.type.startsWith("get_") && msg.type !== "project_workspace_action" && msg.type !== "browse_dirs"
			) {
				// The docked terminal follows the main project picker. On mobile
				// the picker owns the left drawer and still closes on navigation.
				const navigateProject = msg.type === "set_cwd" || msg.type === "switch_conversation" || msg.type === "switch_session";
				setDrawer(current => current === "terminal" && navigateProject ? current : null);
			}
			return send(msg);
		},
		[send],
	);

	const [newChatFocus, setNewChatFocus] = useState<string>();
	const startNewChat = useCallback((projectPath?: string) => {
		setContentMode("workspace");
		setView("chat");
		if (!panelSend(projectPath ? { type: "new_chat", projectPath } : { type: "new_chat" })) return;
		setNewChatFocus(projectPath ?? chat.state?.cwd);
	}, [panelSend, chat.state?.cwd]);
	// During a project change the cached composer is disabled. Focus only the
	// destination after the mobile drawer and the switch have both settled.
	useLayoutEffect(() => {
		if (!newChatFocus || switching === newChatFocus) return;
		if (!switching && chat.ready && conversationState?.cwd === newChatFocus && view === "chat") {
			document.querySelector<HTMLTextAreaElement>(".chat-home .chat-prompt-field")?.focus({ preventScroll: true });
		}
		setNewChatFocus(undefined);
	}, [newChatFocus, switching, chat.ready, conversationState?.cwd, view]);

	useEffect(() => {
		const onNewChat = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open], [aria-modal=true][role=dialog]")) return;
			if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "n") {
				event.preventDefault();
				if (isWikiWindow || wikiRequestRef.current) { wikiAction.current("chat-new"); return; }
				if (notesOpen || scratchOpen) return;
				if (wikiGuard.current) { wikiGuard.current(() => { setView("chat"); rawSend({ type: "new_chat" }); }); return; }
				startNewChat();
			}
		};
		window.addEventListener("keydown", onNewChat);
		return () => window.removeEventListener("keydown", onNewChat);
	}, [startNewChat, rawSend, notesOpen, scratchOpen]);

	// -- pasted / dropped / uploaded images (no workspace path) ---------------
	const pasteImageId = useRef(0);
	const lastVisionWarn = useRef(0);
	const updateAttachmentDraft = (owner: string, update: (items: PendingAttachment[]) => PendingAttachment[]) => {
		if (owner === attachmentKey.current) setAttachments(update);
		else attachmentDrafts.current.set(owner, update(attachmentDrafts.current.get(owner) ?? []));
	};
	const appendAttachment = (attachment: PendingAttachment, owner: string, reservedKey?: string) => {
		updateAttachmentDraft(owner, items => reservedKey
			? items.map(item => item.key === reservedKey ? { ...item, ...attachment, key: reservedKey, pasteState: undefined } : item)
			: [...items, attachment]);
	};
	const attachImage = (img: ProcessedImage, owner: string, reservedKey?: string) => {
		// Warn when the current model can't see images — the image would still
		// be attached but silently ignored by the provider. Throttled so adding
		// several images at once produces one notice, not a stack.
		const now = Date.now();
		if (chat.state?.model && !chat.state.model.vision) {
			if (now - lastVisionWarn.current > 10000) {
				lastVisionWarn.current = now;
				pushNotice("warning", t("imageNotSupported"));
			}
		}
		const key = `paste-${++pasteImageId.current}`;
		appendAttachment({
				path: "",
				key,
				name: img.name,
				mode: "inline",
				imageData: img.data,
				mimeType: img.mimeType,
			}, owner, reservedKey);
	};
	const addImageFiles = async (files: File[], owner = attachmentKey.current) => {
		for (const f of files) {
			const img = await fileToProcessedImage(f);
			if (!img) {
				pushNotice("error", t("imageLoadFailed", { name: f.name }));
				continue;
			}
			attachImage(img, owner);
		}
	};

	// -- dropped / uploaded files (any type, no workspace path) ---------------
	const uploadId = useRef(0);
	const attachLocalFile = async (f: File, owner: string, reservedKey?: string) => {
		if (f.size > MAX_UPLOAD_BYTES) {
			pushNotice(
				"warning",
				t("fileTooLarge", { name: f.name, size: MAX_UPLOAD_BYTES / 1024 / 1024 }),
			);
			return;
		}
		let base64: string;
		try {
			base64 = await readUploadBase64(f);
		} catch {
			pushNotice("error", t("fileLoadFailed", { name: f.name }));
			return;
		}
		const key = `upload-${++uploadId.current}`;
		appendAttachment({
				path: "",
				key,
				name: f.name,
				mode: "inline",
				fileData: base64,
				size: f.size,
				mimeType: f.type || undefined,
			}, owner, reservedKey);
		return true;
	};
	const addLocalFiles = async (files: File[]) => {
		const owner = attachmentKey.current;
		for (const f of files) {
			// Raster images go through the resize/encode pipeline (vision content);
			// everything else — including SVG — is uploaded raw and attached by path.
			if (isRasterImage(f.type)) {
				await addImageFiles([f], owner);
			} else {
				await attachLocalFile(f, owner);
			}
		}
	};

	const addPastedFile = async (file: File, marker: string) => {
		const owner = attachmentKey.current;
		const key = randomUuid();
		appendAttachment({ key, marker, pasteState: "reading", name: file.name, path: "", mode: "inline" }, owner);
		try {
			if (isRasterImage(file.type)) {
				const image = await fileToProcessedImage(file);
				if (!image || image.size > 2 * 1024 * 1024) throw new Error();
				attachImage(image, owner, key);
				return;
			}
			if (file.size && await attachLocalFile(file, owner, key)) return;
		} catch { /* The chip keeps the failed file identifiable and removable. */ }
		updateAttachmentDraft(owner, items => items.map(item => item.key === key ? { ...item, pasteState: "failed" } : item));
	};

	// Edit-and-re-ask: the server branches at that message and re-asks
	// the edited text there (stable callback — Message is memoized). Attachments
	// carry the question's original images (branching drops their aside cards) plus
	// any newly pasted/dropped ones — same pipeline as a normal prompt.
	const onEditMessage = useCallback(
		(messageId: string, text: string, attachments?: PromptAttachment[], options?: { entryId?: string; newSession?: boolean }) => {
			send({ type: "edit_message", conversationId: chat.activeConversationId, messageId, text, attachments, ...options });
		},
		[send, chat.activeConversationId],
	);

	// Stable callbacks for memoized panels (LeftPanel/RightPanel/ChatInput/
	// chat controls skip re-render while tokens stream in — inline closures here
	// would break their shallow prop comparison every render).
	const clearAttachments = useCallback((conversationId: string, sent: PendingAttachment[]) => {
		const remaining = (items: PendingAttachment[]) => items.filter((item) => !sent.includes(item));
		if (attachmentKey.current === conversationId) setAttachments(remaining);
		else attachmentDrafts.current.set(conversationId, remaining(attachmentDrafts.current.get(conversationId) ?? []));
	}, []);
	const removeAttachmentCb = useCallback(removeAttachment, []);
	const addImageFilesCb = useCallback(addImageFiles, [addImageFiles]);
	const addLocalFilesCb = useCallback(addLocalFiles, [addLocalFiles]);


	// Narrow snapshot of the model fields for the memoized ChatInput →
	// ModelPicker chain; identity is stable while tokens stream in.
	const model = chat.state?.model;
	const modelState = useMemo(
		() =>
			conversationState
				? {
						model: model ?? null,
						conversationId: conversationState.conversationId,
						runSettings: conversationState.runSettings,
						thinkingStatus: conversationState.thinkingStatus,
						thinkingLevel: conversationState.thinkingLevel,
						availableThinkingLevels: conversationState.availableThinkingLevels,
						wiki: conversationState.wiki,
				  }
				: null,
		// Deps are the STABLE inner refs (server reuses them across snapshots),
		// so the object identity survives token deltas and ChatInput's memo holds.
		[model, conversationState?.wiki, conversationState?.thinkingLevel, conversationState?.availableThinkingLevels, conversationState?.thinkingStatus?.mode, conversationState?.thinkingStatus?.level, conversationState?.conversationId, conversationState?.runSettings?.autoCompaction, conversationState?.runSettings?.autoRetry, conversationState?.runSettings?.cacheWarming, conversationState?.runSettings?.steeringMode, conversationState?.runSettings?.followUpMode],
	);
	// Terminals belong to the workspace, so a history switch inside one project
	// must not create a second default shell — the list simply stays.
	const terminalWorkspaceId = conversationState?.workspaceId;
	const terminalCwd = conversationState?.cwd;
	const createShell = useCallback(() => {
		if (switching || !chat.ready || !terminalWorkspaceId || !terminalCwd || chat.terminals.length !== 0) return false;
		terminal.create({
			id: randomUuid(),
			workspaceId: terminalWorkspaceId,
			title: t("terminalTitle", { n: 1 }),
			cwd: terminalCwd ?? "",
			cols: 80,
			rows: 24,
			running: true,
			exitCode: null,
		});
		return true;
	}, [chat.ready, switching, terminalWorkspaceId, terminalCwd, chat.terminals.length, t, terminal]);

	// If the user clicked Terminal while the initial connection was still
	// loading, complete that request as soon as the session becomes ready.
	useEffect(() => {
		if (!terminalOpenRequested.current) return;
		if (tool !== "terminal" || chat.terminals.length !== 0) {
			terminalOpenRequested.current = false;
			return;
		}
		if (createShell()) terminalOpenRequested.current = false;
	}, [chat.terminals.length, createShell, tool]);

	const openTool = (next: ToolKind) => {
		if (tool === next) { closeTool(); return; }
		setBrowserOwner(undefined);
		if (changesOpen) setPanelTarget({ conversationId: activityId ?? "" });
		terminalOpenRequested.current = next === "terminal" && !chat.terminals.length && !createShell();
		setDrawer(next);
	};

	const changeWorkspaceView = (v: ViewName) => {
		collapseNavigationForTab();
		setLeftCollapsed(v !== "chat");
		if (v === "chat") setBrowserOwner(undefined);
		setContentMode("workspace");
		if (v === "wiki") { enterWikiMode(); return; }
		setView(v);
		setDrawer(null);
	};

	const overviewReady = tasksVisible && chat.ready && !switching && !conversationState?.wiki;
	const showTaskChat = () => { if (view !== "chat") changeWorkspaceView("chat"); };
	const taskOverview = <TaskOverview key={roster.scope} roster={roster}
		state={conversationState} send={send} checked={chat.conversationFilesChecked} changed={chat.fileChanged}
		active={overviewReady && tasksPane.mode === "overview"}
		onShowChat={showTaskChat}
		onTask={visitPanel} onPreview={openPreview} />;

	const filePreview = previewFile && <FilePreviewContent autoSave={documentPreview}
		dialog={documentPreview}
		codeWorkspace={codePreview}
		onOpenTarget={path => { if (documentPreview) setPreviewFile({ path, name: path.split("/").at(-1) ?? path, cwd: previewFile.cwd }); }}
		key={previewFile.evidence?.openId ?? `${previewFile.cwd}:${previewFile.path}`}
		file={previewFile}
		contextReader={contextReader}
		contextSaver={contextSaver}
		onContextChange={setCurrentFile}
		guard={fileGuard}
		result={chat.fileResult}
		disabled={!!switching || previewFile.cwd !== chat.state?.cwd}
		connected={chat.status === "open"}
		content={chat.fileContent}
		fileChanged={chat.fileChanged}
		scmData={chat.scmData?.type === "scm_data" ? chat.scmData : null}
		scmDirty={chat.scmDirty}
		send={send}
		onAddLines={attachPreviewLines}
		onAttach={attach}
		onClose={closePreview}
		/>;
	const searchOverlay = <>			{globalSearchOpen && globalSearchFilesOnly && (
				<CodeSearchModal
					send={send}
					cwd={chat.state?.cwd ?? ""}
					fileSearch={chat.fileSearch}
					onClose={() => setGlobalSearchOpen(false)}
					onPreviewFile={openPreview}
				/>
			)}
			{globalSearchOpen && !globalSearchFilesOnly && (
				<GlobalSearchModal
					key={String(globalSearchFilesOnly)}
					filesOnly={globalSearchFilesOnly}
					send={send}
					sessions={chat.sessions}
					projects={chat.projects}
					cwd={chat.state?.cwd ?? ""}
					fileSearch={chat.fileSearch}
					onClose={() => setGlobalSearchOpen(false)}
					onSwitchSession={(path) => {
						panelSend({ type: "switch_session", path });
					}}
					onSwitchProject={(path) => {
						panelSend({ type: "set_cwd", path, source: "ui" });
					}}
					onPreviewFile={openPreview}
				/>
			)}</>;

	return (
		// Whole window is a drop target (issue #19): dragover highlights + any
		// drop attaches. The plain preventDefault used to merely stop the browser
		// navigating away; children with their own handlers (input bar / edit
		// composer) call stopPropagation and keep priority.
		<ChangesProvider panelTarget={panelTarget} conversationId={conversationState?.conversationId ?? ""} turns={turns} active={view === "chat" && contentMode === "workspace" && !browserOpen} onOpenChange={onChangesOpen}><PlaygroundProvider value={playgroundHost}><div
			className={`app design-workspace dual-navigation ${notesOpen || scratchOpen ? "notes-open" : ""} ${view === "wiki" ? "wiki-mode" : ""} ${isWikiWindow ? "is-wiki-window" : ""} ${nodesOpen ? "nodes-open" : ""} ${changesOpen && view === "chat" ? "changes-open" : ""} ${leftCollapsed ? "left-collapsed" : ""} ${inlinePreviewHere ? "document-open" : ""}`}
			style={{ "--left-w": `${visibleLeftWidth}px`, "--right-w": `${visibleRightWidth}px` } as CSSProperties}
			onDragOver={(e) => {
				if (notesOpen || scratchOpen) { e.preventDefault(); return; }
				if (!Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
				e.preventDefault();
				setAppDragOver(true);
			}}
			onDragLeave={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node))
					setAppDragOver(false);
			}}
			onDrop={(e) => {
				if (notesOpen || scratchOpen) { e.preventDefault(); return; }
				setAppDragOver(false);
				if (!Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
				e.preventDefault();
				const files = Array.from(e.dataTransfer?.files ?? []);
				if (files.length === 0) {
					pushNotice("warning", t("foldersNotSupported"));
					return;
				}
				// Same split as ChatInput.handleFiles: raster images go through
				// the vision pipeline, everything else uploads as a raw file.
				const images = files.filter((f) => isRasterImage(f.type));
				const others = files.filter((f) => !isRasterImage(f.type));
				if (images.length > 0) void addImageFiles(images);
				if (others.length > 0) void addLocalFiles(others);
			}}
		>
			{view !== "wiki" && <a className="skip-to-content" href="#main-content">{t("skipToContent")}</a>}
			{appDragOver && (
				<div className="app-drop-overlay" aria-hidden>
					<span><UiIcon name="paperclip" /> {t("dropHereToAttach")}</span>
				</div>
			)}
			<WorkspaceTools host={panelHost.host} tool={tool} plugin={plugin} plugins={menuPlugins} views={pluginViews}
				chat={chat} send={send} terminal={terminal} focusRequest={terminalFocus} switching={!!switching}
				overlay={toolsOverlay} expanded={toolExpanded} width={visibleToolWidth}
				close={closeTool} onExpand={() => setExpandedTool(value => !value)} onPlugin={setPluginId}
				onRequestSummary={setRequestMonitorSummary}
				onSkill={command => {
					setDrawer(null);
					if (switching || !skillInputRef.current?.(command)) {
						pushNotice("warning", t("skillDraftUnavailable"));
						return;
					}
					if (view !== "chat" || contentMode !== "workspace") changeWorkspaceView("chat");
				}} />
			{view !== "wiki" && <>
				{tasksOverlay && panelHost.slot}
				{tool && toolsOverlay && <div className="drawer-backdrop tool-backdrop" onClick={closeTool} />}
				{isNarrow && tasksVisible && <div className="drawer-backdrop task-backdrop" onClick={closeTasks} />}
				<WorkspaceTasks host={panelHost.host} pane={tasksPane} overview={taskOverview}
					overlay={tasksOverlay} open={tasksVisible} active={tasksVisible && !switching}
					connected={chat.ready && !switching} state={conversationState} target={activeTask}
					send={send} close={closeTasks} onShowChat={showTaskChat} />
				{conversationState && !conversationState.wiki && <ActivityDialog key={conversationState.conversationId + ":" + conversationState.sessionId}
					state={conversationState} section={control} select={setControl} connected={chat.ready && !switching}
					promptResult={chat.promptResult} send={send} />}
			</>}
			{!nodesOpen && view !== "wiki" && <FluidDrawer side="left" onOpen={() => setDrawer("left")} open={drawer === "left"} overlay={isNarrow} label={t("workspaceProjects")} onClose={() => setDrawer(null)}
				className={`panel-drawer drawer-left ${drawer === "left" ? "open" : ""}`}
			>
				<LeftPanel
					directoryCollapsed={leftCollapsed}
					onToggleDirectory={() => setLeftCollapsed(value => !value)}
					notesOpen={notesOpen}
					scratchOpen={scratchOpen}
					notesList={<NotesList notes={notes} />}
					onNavigate={target => { if (target === "knowledge") { enterWikiMode(); return; } setContentMode(target === "notes" ? "notes" : target === "playground" ? "playground" : "workspace"); setLeftCollapsed(false); setView("chat"); }}
					onNewChat={startNewChat}
					pendingCwd={switching}
					send={panelSend}
					active={!isMobile || drawer === "left"}
					ready={chat.ready && !!conversationState && (!wikiFileRequest || (!wikiFileRequest.previewOnly && wikiContextSession === chat.state?.sessionId && (!wikiFileRequest.path || wikiMediaPreview || wikiCurrentFile?.id === wikiFileRequest.token)))}
					status={chat.status}
					cwd={chat.state?.cwd ?? ""}
					sessionFile={conversationState?.sessionFile ?? null}
					conversations={chat.conversations}
					sessions={chat.sessions}
					projects={chat.projects}
					projectWorkspaces={chat.projectWorkspaces}
					projectWorkspaceResult={chat.projectWorkspaceResult}
					dirBrowse={chat.dirBrowse}
					activeConversationId={chat.activeConversationId}
				/>
			</FluidDrawer>}
			{!nodesOpen && view !== "wiki" && !isMobile && !leftCollapsed && (
				<ResizeHandle side="left" width={visibleLeftWidth} onResize={resizeLeft} />
			)}

			<div className="workspace-column" {...(((isNarrow && drawer === "left") || (tasksOverlay && (tasksVisible || toolsOverlay))) ? { inert: "" } as Record<string, string> : {})}>
				{view !== "wiki" && <TopBar
					contentMode={contentMode}
					onNavigate={target => { if (target === "knowledge") { enterWikiMode(); return; } setContentMode(target); setView("chat"); setLeftCollapsed(false); setDrawer(null); }}
					onBrowser={window.electronAPI?.browser && activeBrowserOwner ? () => {
						setContentMode("workspace");
						if (browserOpen) { setDrawer(null); setBrowserOwner(undefined); return; }
						// The browser replaces the file column, including a draft hidden
						// while another view is active. Reveal it for the leave dialog.
						setView("chat");
						const open = () => {
							setDrawer(null);
							if (inlinePreview) closePreview();
							setBrowserOwner(activeBrowserOwner);
						};
						if (inlinePreview && fileGuard.current) {
							fileGuard.current(open);
						} else open();
					} : undefined}
					leftCollapsed={leftCollapsed}
					browserOpen={browserOpen}
					filesOpen={panelVisible}
					tasksOpen={tasksVisible}
					gitChangeCount={workspaceScm.files.length}
					chat={chat}
					send={send}
					view={view}
					tool={tool}
					onViewChange={changeWorkspaceView}
					onOpenPanel={(side, action) => {
						if (side === "tasks") {
							if (tasksVisible && action !== "open") closeTasks();
							else visitPanel({ conversationId: activityId ?? "", section: "todos" });
							return;
						}
						if (side === "right") {
							if (panelVisible && action !== "open") setDrawer(null);
							else visitPanel({ conversationId: activityId ?? "", section: "files" });
							return;
						}
						if (side !== "left") { openTool(side); return; }
						if (isNarrow) setDrawer(value => value === "left" ? null : "left");
						else {
							changesLeftRestore.current = null;
							setLeftCollapsed(value => { localStorage.setItem("pi-left-collapsed", String(!value)); return !value; });
						}
					}}
					onManageModels={openManageModels}
					onOpenSettings={() => { setSettingsInitialTab("prompt"); setSettingsOpen(true); }}
					onOpenGlobalSearch={openGlobalSearch}
					sound={sound}
					onSoundChange={setSound}
					onSoundPreview={(kind: SoundKind) => playSound(kind, sound)}
				/>}
				<div className="app-banners">
				{chat.pendingDialogs.filter(d => d.conversationId !== chat.activeConversationId).map(d => <AppBanner key={d.id}><button className="background-request-banner" title={`${t("pluginRequest")} · ${d.source} · ${d.title}`} onClick={() => {
					const navigate = () => { if (rawSend({ type: "switch_conversation", id: d.conversationId })) setView("chat"); };
					if (wikiGuard.current) wikiGuard.current(navigate);
					else if (fileGuard.current) fileGuard.current(navigate);
					else navigate();
				}}><span>{t("pluginRequest")} · {d.source} · {d.title}</span></button></AppBanner>)}
				{switchError && <AppBanner warning key={switchError}><button onClick={() => send({ type: "set_cwd", path: switchError, source: "ui" })}>{t("retryProjectSwitch")}</button> {switchError}</AppBanner>}
				{switching && <AppBanner key={switching}>{t("switchingProject")} {switching}</AppBanner>}
				{chat.protocolMismatch && <AppBanner warning>{t("protocolMismatch")}</AppBanner>}
				{chat.state?.runtime?.legacyData && <AppBanner>{t("legacyData")}</AppBanner>}
				</div>
				{view !== "chat" && view !== "wiki" && chat.notices.length > 0 && <div className="notices notices-overlay">
					{chat.notices.map((n) => <NoticeToast key={n.id} notice={n} onDismiss={dismissNotice} onSelectDirectory={() => setCwdNoticePicker(n.id)} />)}
				</div>}
				{(notesOpen || scratchOpen) && drawer === "left" && isNarrow && <div className="drawer-backdrop" onClick={() => setDrawer(null)} />}
				{notesOpen && <PaneErrorBoundary name={t("notesTitle")}><NotesEditor notes={notes} /></PaneErrorBoundary>}
				{scratchOpen && <PaneErrorBoundary name="Playground"><PlaygroundScratch /></PaneErrorBoundary>}
				<div
					className={`layout ${notesOpen || scratchOpen ? "notes-chat-hidden" : ""}`}
					style={{ "--left-w": `${visibleLeftWidth}px`, "--right-w": `${visibleRightWidth}px`, "--browser-w": `${browserWidth}px`, "--editor-share": editorShare } as CSSProperties}
				>
					{drawer && ((drawer === "left" && (isNarrow || !!previewFile)) || (rightOpen && filesOverlay)) && (
						<div className="drawer-backdrop" onClick={() => setDrawer(null)} />
					)}
					<div ref={chatPane} id="main-content" role={view === "chat" && !notesOpen && !scratchOpen ? "main" : undefined} className={`view-pane ${inlinePreviewHere ? "preview-open" : ""} ${view === "chat" ? "" : "hidden"}`}>
						<ChatDock target={wikiFileRequest || documentPreview ? wikiChatHost : null}>
							{conversationState ? (
								<WorkspacePathContext.Provider value={conversationState.cwd}>
									<ChatTransportContext.Provider value={send}>
										<MessageList
											welcomeKey={welcomeKey}
											active={!notesOpen && !scratchOpen && (view === "chat" || view === "wiki")}
											connected={chat.ready}
											key={conversationState.conversationId}
											state={conversationState}
											liveOutputs={chat.liveOutputs}
											toolStatuses={chat.toolStatuses}
											onEdit={onEditMessage}
											onStop={() => send({ type: "abort" })}
											thinkingWrap={chat.settings?.thinkingWrap ?? false}
											toolsWrap={chat.settings?.toolsWrap ?? false}
											pendingEcho={chat.pendingEcho}
											reloadEvents={chat.reloadEvents}
										/>
									</ChatTransportContext.Provider>
								</WorkspacePathContext.Provider>
							) : (
								<div className="boot-wait">
									<LoadingIndicator label={chat.ready ? t("loadingSession") : t("connectingServer")} />
								</div>
							)}

							{view !== "wiki" && chat.notices.length > 0 && <div className="notices">
								{chat.notices.map((n) => <NoticeToast key={n.id} notice={n} onDismiss={dismissNotice} onSelectDirectory={() => setCwdNoticePicker(n.id)} />)}
							</div>}
							{/* 扩展问卷：非模态内联面板，插在输入框上方，对话内容保持可见 */}
							{chat.dialog && <Dialog dialog={chat.dialog} send={send} />}
							<ChatInput
								skillInputRef={skillInputRef}
								browserInputRef={browserInputRef}
								hostId={conversationState?.runtime?.hostId}
								sessions={chat.sessions}
								sessionFile={conversationState?.sessionFile}
								interactive={conversationState?.plan}
								bashRunning={conversationState?.runtime?.bashRunning}
								piReady={!!conversationState?.runtime?.ready && !conversationState.runtime.tui && !switching}
								wikiNeedsModel={!!conversationState?.wiki && !!conversationState.runtime?.needsModel}
								tokensPerSecond={conversationState?.runtime?.tokensPerSecond}
								remoteNode={view === "chat" && !switching && !wikiFileRequest && !chat.state?.wiki
									&& chat.state?.runtime?.ready && !chat.state.runtime.tui && !chat.state.plan && chat.state.conversationId === chat.activeConversationId
									&& conversationState?.sessionId === chat.state.sessionId ? {
										revision: chat.reloadEvents.findLast(event => event.conversationId === chat.activeConversationId)?.timestamp,
										onOpenWorkbench: () => changeWorkspaceView("nodes"),
									} : undefined}
								key={wikiFileRequest ? chat.state?.sessionId : "main"}
								draftOnly={!!wikiFileRequest && wikiContextFailed}
								wikiReferences={wikiFileRequest ? [] : undefined}
								wikiProject={wikiFileRequest ? wikiProject : null}
								onRemoveWikiProject={() => selectWikiProject(null)}
								onCurrentFileIncluded={wikiFileRequest ? setWikiCurrentIncluded : undefined}
								onRemoveWikiReference={path => void updateWikiReferences(wikiReferences.filter(item => item !== path)).catch(error => pushNotice("error", error.message))}
								draftStorageKey={wikiFileRequest && chat.state?.sessionId ? `pi-wiki-draft:${wikiFileRequest.cwd}:${chat.state.sessionId}` : undefined}
								active={!notesOpen && (view === "chat" || view === "wiki")}
								beforeSend={prepareChatPrompt}
								coordinator={wikiCoordinator}
								sessionId={conversationState?.sessionId}
								cwd={chat.state?.cwd ?? ""}
								referenceRequest={chatReference}
								currentFile={switching ? null : wikiFileRequest ? (wikiCurrentFile?.id === wikiFileRequest.token ? wikiCurrentFile : null) : currentFile?.cwd === chat.state?.cwd ? currentFile : null}
								contextReader={wikiFileRequest ? wikiContextReader : contextReader}
								contextSaver={wikiFileRequest ? wikiContextSaver : contextSaver}
								stats={conversationState?.stats}
								usageMessages={conversationState?.messages}
								requestMonitor={activeRequestSummary}
								onOpenRequests={chat.ready && conversationState ? openRequestMonitor : undefined}
								onShowRequests={chat.ready && conversationState ? showRequestMonitor : undefined}
								onExportRequests={chat.ready && conversationState?.clientId ? handleExportRequests : undefined}
								promptResult={chat.promptResult}
								verifying={conversationState?.tree?.verifying}
								queue={conversationState?.queue}
								pendingCount={(conversationState?.queue.steering.length ?? 0) + (conversationState?.queue.followUp.length ?? 0)}
								send={send}
								ready={chat.ready && !!conversationState && (!wikiFileRequest || (!wikiFileRequest.previewOnly && wikiContextSession === chat.state?.sessionId && (!wikiFileRequest.path || wikiMediaPreview || wikiCurrentFile?.id === wikiFileRequest.token)))}
								streaming={!!conversationState?.isStreaming}
								slashCommands={chat.slashCommands}
								modelState={modelState}
								models={chat.models}
								accounts={chat.accounts} modelsLoading={chat.modelsLoading}
								activeConversationId={chat.activeConversationId}
								setPendingEcho={setPendingEcho}
								attachments={attachments}
								onRemoveAttachment={removeAttachmentCb}
								onAddImageFiles={addImageFilesCb}
								onAddLocalFiles={addLocalFilesCb}
								onAddPastedFile={addPastedFile}
								onNotice={pushNotice}
								onManageModels={openManageModels}
								onRuntimeSettings={() => { setSettingsInitialTab("runtime"); setSettingsOpen(true); }}
								onSent={clearAttachments}
								onRestoreAttachments={restoreAttachments}
							/>
						</ChatDock>
						<ChangesPanel key={`${conversationState?.cwd}\0${conversationState?.conversationId}`} cwd={conversationState?.cwd ?? ""}
							conversationId={conversationState?.conversationId ?? ""} data={chat.scmDiffData} results={chat.scmPanelResults}
							send={send} ready={chat.ready && !switching && !!conversationState} notRepo={workspaceScm.notRepo}
							branch={workspaceScm.branch} defaultBase={workspaceScm.base} branches={workspaceScm.branches}
							dirty={scmRevision} refresh={refreshReview} onTerminal={() => openTool("terminal")} />
						{browserOpen && browserOwner && <>
							<ResizeHandle side="browser" width={browserWidth} onResize={setBrowserWidth} />
							<BrowserPanel key={browserOwner} owner={browserOwner} close={() => setBrowserOwner(undefined)}
								vision={!!conversationState?.model?.vision}
								onDraft={file => {
									if (!browserInputRef.current?.(browserOwner, file)) pushNotice("warning", t("browserDraftUnavailable"));
								}} />
						</>}
					</div>

					<div className={`view-pane wiki-view ${view === "wiki" ? "" : "hidden"}`}>
						{visited.current.has("wiki") && (wikiFileRequest ? <WikiWindowShell
							documentPath={wikiFileRequest.path}
							boundPath={wikiBoundPath}
							contextReady={!!wikiContextSession && wikiContextSession === chat.state?.sessionId}
							onBackToDocument={wikiMediaPreview && wikiBoundPath ? () => void openWikiDocument(wikiBoundPath) : undefined}
							project={wikiProject}
							onProject={selectWikiProject}
							cwd={wikiFileRequest.cwd}
							conversationId={wikiFileRequest.conversationId}
							references={wikiReferences}
							currentIncluded={wikiCurrentIncluded}
							onReferences={updateWikiReferences}
							onChatAction={wikiChatAction}
							empty={!conversationState?.messages.some(message => message.role === "user") && !conversationState?.isStreaming}
							notices={chat.notices.length > 0 && <div className="notices wiki-status-notices">{chat.notices.map(n => <NoticeToast key={n.id} notice={n} onDismiss={dismissNotice} onSelectDirectory={() => setCwdNoticePicker(n.id)} />)}</div>}
							assistantDisabled={wikiFileRequest.previewOnly}
							onRetryContext={wikiContextFailed ? () => setWikiContextAttempt(n => n + 1) : undefined}
							chatOpen={wikiChatOpen && !wikiFileRequest.previewOnly}
							chatWidth={wikiChatWidth}
							onChatOpen={setWikiChatOpen}
							onChatResize={resizeWikiChat}
							onClose={exitWiki}
							chatHost={setWikiChatHost}
						>
							{wikiFileRequest.cwd === chat.state?.cwd && wikiFileRequest.conversationId === chat.activeConversationId ? <WikiWorkbench coordinator={wikiCoordinator} navigating={wikiBusy} key={wikiFileRequest.cwd} cwd={wikiFileRequest.cwd} conversationId={wikiFileRequest.conversationId} fileRequest={wikiFileRequest} streaming={!!conversationState?.isStreaming} active={view === "wiki"} ready={chat.ready && !switching} writingBlocked={!!switching || !!conversationState?.isStreaming || !!wikiFileRequest.previewOnly} onRetryOpen={wikiFileRequest.previewOnly ? () => void enterWiki(wikiFileRequest.path || null) : undefined} openDocument={openWikiDocument} onOpenFolder={() => { setWikiFolderError(undefined); setWikiFolderPicker(true); }} folderBusy={!chat.ready || !!switching || !!wikiFolderPending || wikiBusy} connected={chat.ready} guard={wikiGuard} saveBeforePrompt={wikiSave} contextReader={wikiContextReader} contextSaver={wikiContextSaver} onContextChange={setWikiCurrentFile} onReference={receiveWikiReference} /> : <div className="boot-wait"><LoadingIndicator label={chat.ready ? t("loadingSession") : t("connectingServer")} /></div>}
						</WikiWindowShell> : <WikiWindowShell notices={chat.notices.length > 0 && <div className="notices wiki-status-notices">{chat.notices.map(n => <NoticeToast key={n.id} notice={n} onDismiss={dismissNotice} onSelectDirectory={() => setCwdNoticePicker(n.id)} />)}</div>} documentPath={wikiWindowParams().doc ?? ""} loading chatOpen={false} chatWidth={wikiChatWidth} onChatOpen={setWikiChatOpen} onChatResize={resizeWikiChat} onClose={exitWiki} chatHost={setWikiChatHost}><div className="boot-wait"><LoadingIndicator label={chat.ready ? t("loadingSession") : t("connectingServer")} /></div></WikiWindowShell>)}
					</div>
					<div className={`view-pane ${nodesOpen ? "" : "hidden"}`}>
						<Suspense fallback={null}>{visited.current.has("nodes") && <NodeWorkbench active={nodesOpen} send={send} dirBrowse={chat.dirBrowse} thinkingWrap={chat.settings?.thinkingWrap ?? false} manageModels={manageModels} />}</Suspense>
					</div>
					{/* Keep the tree and editor mounted while Nodes or Review hides the column
					    so expanded folders, draft text, selection and undo history survive. */}
					{view !== "wiki" && !(browserOpen && browserOwner) && <>
						{!isMobile && !filesOverlay && (rightOpen || (tasksVisible && !tasksOverlay)) && (
							<ResizeHandle side={agentHere ? "agent" : inlinePreviewHere ? "editor" : "right"} width={inlinePreviewHere ? 480 : visibleRightWidth} onResize={agentHere ? setAgentWidth : inlinePreviewHere ? resizeEditor : resizeRight} onReset={inlinePreviewHere ? () => { setEditorShare(0.45); localStorage.setItem("pi-harness:editor-share", "0.45"); } : undefined} />
						)}
						{tool && !toolsOverlay && !toolExpanded && <ResizeHandle side={largeTool ? "tools" : "right"}
							width={visibleToolWidth} minWidth={minToolWidth} onResize={largeTool ? setToolWidth : setRightWidth} />}
						{!tasksOverlay && panelHost.slot}
						<FluidDrawer side="right" onOpen={() => setDrawer(agentHere ? "agent" : "files")} open={rightOpen} overlay={filesOverlay} label={t(agentHere ? "agentTabs" : "workspaceFiles")}
							onClose={() => {
								if (agentHere && roster.selected && roster.tabs.length === 1) return closeAgent(roster.selected);
								roster.select(undefined);
								setDrawer(null);
							}}
							className={`panel-drawer drawer-right ${showAgentTabs ? "has-agent-tabs" : ""} ${agentHere ? "has-agent" : ""} ${!filesOverlay && !inlinePreviewHere && !agentHere ? "has-file-tree" : ""} ${inlinePreviewHere ? "preview-open" : ""} ${rightOpen ? "open" : ""}`}
						>
							{!!roster.tabs.length && conversationState && <SubagentPanel key={roster.scope} roster={roster} overlay={filesOverlay}
								state={conversationState} send={send} connected={chat.ready && !switching && !conversationState.runtime?.tui}
								visible={agentHere && !changesOpen && !codePreview && !documentPreview && rightOpen}
								onFiles={() => visitPanel({ conversationId: activityId ?? "", section: "files" })} onClose={closeAgent} />}
							<div className="file-list-host" id="agent-files-pane" hidden={inlinePreviewHere || agentHere}
								onKeyDown={event => {
									if (filesOverlay || event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
									if (event.currentTarget.querySelector(".tree-controls-menu, .create-file-form")) return;
									setDrawer(null);
									document.querySelector<HTMLButtonElement>(".workspace-files-toggle")?.focus({ preventScroll: true });
								}}
								role={showAgentTabs ? "tabpanel" : undefined} aria-labelledby={showAgentTabs ? "agent-files-tab" : undefined}>
								<RightPanel
									inlineFilePaths={inlineFilePaths}
									onRemoveInlineFiles={removeInlineFiles}
									onSearchFiles={openFileSearch}
									pane={filesOverlay ? undefined : filesPane}
									onReview={filesOverlay ? undefined : () => { if (view !== "chat") changeWorkspaceView("chat"); }}
									active={!codePreview && panelVisible && !switching}
									send={send}
									files={chat.files}
									changed={workspaceScm.files}
									notRepo={!workspaceScm.loaded || workspaceScm.notRepo}
									fileChanged={chat.fileChanged}
									widgets={chat.widgets}
									messages={conversationState?.messages ?? []}
									streamingMessage={conversationState?.streamingMessage ?? null}
									isStreaming={conversationState?.isStreaming}
									conversationId={chat.activeConversationId}
									cwd={chat.state?.cwd ?? ""}
									onAttach={(path, name, mode, isDir) => {
										if (filesOverlay) setDrawer(null);
										attach(path, name, mode, isDir);
									}}
									onPreview={openPreview}
								/>
							</div>
							{inlinePreview && <div className="inline-editor-host" hidden={!inlinePreviewHere}>{filePreview}</div>}
						</FluidDrawer>
					</>}
				</div>
			</div>
			{view !== "wiki" && <FooterBar chat={chat} send={send} />}
			{codePreview && previewFile && <CodeWorkspace key={previewFile.cwd} file={previewFile} search={globalSearchOpen ? searchOverlay : null} onPick={openPreview}
				onClose={() => { if (fileGuard.current) fileGuard.current(closePreview); else closePreview(); }}
				navigation={<RightPanel codeWorkspace selectedPath={previewFile.path} active={!switching && chat.ready} onSearchFiles={openFileSearch} send={send} files={chat.files} fileChanged={chat.fileChanged} changed={workspaceScm.files} notRepo={!workspaceScm.loaded || workspaceScm.notRepo} widgets={[]} messages={[]} streamingMessage={null} conversationId={chat.activeConversationId} cwd={previewFile.cwd} onAttach={attach} onPreview={openPreview} />}>
				{filePreview}
			</CodeWorkspace>}
			{documentPreview && previewFile && <WikiDocumentModal title={previewFile.name} onClose={() => { if (fileGuard.current) fileGuard.current(closePreview); else closePreview(); }} chatHost={setWikiChatHost} chatOpen={wikiChatOpen} onChatOpen={setWikiChatOpen}>
				{filePreview}
			</WikiDocumentModal>}
			{cwdNoticePicker !== null && <FolderPickerModal dirBrowse={chat.dirBrowse}
				onBrowse={path => { rawSend({ type: "browse_dirs", path }); }}
				onPick={path => {
					setCwdNoticePicker(null);
					if (send({ type: "set_cwd", path, source: "ui" })) dismissNotice(cwdNoticePicker);
				}}
				onClose={() => setCwdNoticePicker(null)} busy={!chat.ready || !!switching} pickLabel={t("cwdSelectAgain")} />}
			{(wikiFolderPicker || library.needsFolder) && <FolderPickerModal dirBrowse={chat.dirBrowse} initialPath={chat.state?.cwd}
				onBrowse={path => { rawSend({ type: "browse_dirs", path }); }} onPick={isKnowledgeLibraryWindow ? library.session.chooseFolder : pickWikiFolder}
				onClose={() => { if (librarySaving || wikiFolderPending) return; if (isKnowledgeLibraryWindow && !libraryReady) window.close(); else { setWikiFolderPicker(false); library.session.dismissFolder(); } }}
				busy={!chat.ready || !!switching || !!wikiFolderPending || librarySaving} error={library.error ?? (library.unavailable ? t("knowledgeUnavailable") : wikiFolderError)} pickLabel={t(isKnowledgeLibraryWindow ? libraryReady ? "knowledgeChangeFolder" : "knowledgeChooseFolder" : "wikiOpenFolder")} />}
			{wikiInterrupt && <div className="wiki-modal-backdrop"><section className="wiki-confirm" role="dialog" aria-modal="true" aria-label={t("wikiInterruptTitle")}>
				<h2>{t("wikiInterruptTitle")}</h2>
				<p>{t("wikiInterruptHint")}</p>
				<div><button onClick={() => { wikiInterrupt.operation.release(); setWikiInterrupt(null); }}>{t("cancel")}</button><button onClick={() => void confirmWikiInterrupt()}>{t("wikiInterruptConfirm")}</button></div>
			</section></div>}

			{chat.state?.runtime?.tui && chat.state.runtime.runtimeId && <PiTui generation={chat.state.runtime.runtimeId} id={chat.state.conversationId} send={send} />}
			{chat.ready && chat.state?.runtime && (manageModelsOpen || !isWikiWindow && !chat.state.wiki && chat.state.runtime.needsModel && !setupDismissed) &&
				<PiSetupModal key={chat.state.conversationId} state={chat.state} models={chat.models} notices={chat.notices} initialProvider={manageProvider}
					initialProfile={manageModelsOpen && !manageProvider ? modelProfile : undefined}
					accounts={chat.accounts} send={send} close={() => { setSetupDismissed(true); setManageProvider(undefined); setManageModelsOpen(false); }} />}
			<ProviderAuthModal state={chat.providerAuth ?? null} send={send} />
			<SessionTreeWorkbench state={conversationState} connected={chat.ready} send={send} />
			{settingsOpen && (
				<SettingsModal
					initialTab={settingsInitialTab}
					onModels={() => { setSettingsOpen(false); openManageModels(); }}
					chat={chat}
					send={send}
					onClose={() => setSettingsOpen(false)}
				/>
			)}
			{!codePreview && searchOverlay}
		</div></PlaygroundProvider></ChangesProvider>
	);
}
