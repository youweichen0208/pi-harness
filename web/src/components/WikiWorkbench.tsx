import { preview as available } from "../preview";
import { LoadingIndicator } from "./LoadingIndicator";
import { WikiDeleteDialog, WikiDeletionRecord, type DeleteTarget } from "./WikiDeletion";
import { WikiTitleEditor } from "./WikiTitleEditor";
import { WikiSidebar } from "./WikiSidebar";
import { NotebookEditor } from "./NotebookEditor";
import { notebookPath, notebookSource } from "../../../server/notebook";
import type { WikiCoordinator } from "../wiki-coordinator";
import { WikiReadingLayout } from "../wiki-reading-outline";
import { useDialogFocus } from "../use-dialog-focus";
import { wikiProperties } from "../wiki-properties";
import ReactMarkdown from "react-markdown";
import { useContext, useCallback, useEffect, useMemo, useLayoutEffect, useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import { createPortal } from "react-dom";
import { FiArrowLeft, FiBookOpen, FiSidebar, FiFile, FiSearch, FiX, FiClock, FiCornerUpLeft, FiCornerUpRight } from "react-icons/fi";
import { useI18n, useT } from "../i18n";
import type { WikiState, WikiDirectory, WikiDocument, WikiDocumentContent, WikiDocumentReferences, WikiRevision, WikiChange } from "../types";
import { wikiMedia, wikiRequest } from "../wiki-api";
import { getClientId } from "../use-chat";
import { desktopAPI } from "../desktop";
import { wikiMetadata, resolveWikiLink, explicitWikiFilePath, wikiLinkCandidates, wikiFilePaths, wikiLinkIndex, wikiRestrictedPath } from "../wiki-document";
import type { CurrentFileContext, ReadCurrentFile, SaveCurrentFile } from "../current-file";
import type { ChatReferenceRequest } from "../chat-reference";
import { RichMarkdownEditor } from "./RichMarkdownEditor";
import { DocumentReading, useReadingText } from "./DocumentReading";
import { UnsavedChangesDialog } from "./UnsavedChangesDialog";
import { CodeFileEditor } from "./CodeFileEditor";
import { registerWindowSave } from "../desktop";
import { WikiIndexIndicator } from "./WikiReading";
import { WikiImageZoom } from "./WikiImageZoom";
import { useWikiLocation, rememberWikiPosition, wikiAnchor, type WikiLocation } from "../wiki-location";
import { WikiSearch } from "./WikiSearch";
import { WikiDialog } from "./WikiDialog";
import { WikiConflict } from "./WikiConflict";
import { SNAPSHOT_LIMIT, snapshotTooLarge } from "../current-file";
import { useWikiAutosave } from "../use-wiki-autosave";
import { randomUuid } from "../uuid";

type Guard = (next: () => void, cancel?: () => void) => void;
const EMPTY: WikiState = { entries: [], tags: [], revisions: [], running: false, limited: false };
const NO_ADDED_LINES = new Set<string>();
const readingPositions = new Map<string, number>();
export function WikiWorkbench({ coordinator, navigating, onRetryOpen, cwd, conversationId, streaming, active, ready, guard, fileRequest, openDocument, onOpenFolder, folderBusy, connected, writingBlocked, onReference, saveBeforePrompt, contextReader, contextSaver, onContextChange }: {
	coordinator?: WikiCoordinator;
	navigating: boolean;
	onRetryOpen?: () => void;
	cwd: string; conversationId: string; streaming: boolean; active: boolean; ready: boolean;
	fileRequest: {path:string;token:string;location?:WikiLocation}; writingBlocked: boolean; connected: boolean;
	openDocument: (path: string | null, location?: WikiLocation) => Promise<void>;
	onOpenFolder: () => void;
	folderBusy: boolean;
	onReference: (request: ChatReferenceRequest) => void;
	guard: MutableRefObject<Guard | null>;
	saveBeforePrompt: MutableRefObject<(() => Promise<boolean>) | null>;
	contextReader: MutableRefObject<ReadCurrentFile | null>;
	contextSaver: MutableRefObject<SaveCurrentFile | null>;
	onContextChange: (context: CurrentFileContext | null) => void;
}) {
	const t = useT(), { locale } = useI18n();
	const [state, setState] = useState<WikiState>(EMPTY);
	const [directories, setDirectories] = useState<Record<string, WikiDirectory>>({});
	const [fullChanges, setFullChanges] = useState<Record<string, WikiChange>>({});
	const [path, setPath] = useState(fileRequest.path);
	const [referenceState, setReferenceState] = useState<"loading" | "ready" | "failed">("loading");
	const referencesReady = referenceState === "ready";
	const [backlinkLimit, setBacklinkLimit] = useState(100);
	const [doc, setDoc] = useState<WikiDocument | null>(null), [draft, setDraft] = useState("");
	const [loading, setLoading] = useState(false), [restoring, setRestoring] = useState(false);
	const [error, setError] = useState(""), [nav, setNav] = useState<(() => void) | null>(null);
	const [matches, setMatches] = useState<{ paths: string[]; anchor?: WikiLocation }>();
	const [showHidden, setShowHidden] = useState(false);
	const restricted = !!path && wikiRestrictedPath(path);
	const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
	const { covered, resumeReading, filesInline, sidebarWidth, resizeSidebar, focused, setFocused, setWorkbench, outline, openFiles, drawer: panel, setDrawer: setPanel, zoom } = useContext(WikiReadingLayout)!;
	const filesOpen = panel === "files";
	const closeFiles = () => setPanel(null);
	const [editorToolbarHost, setEditorToolbarHost] = useState<HTMLDivElement | null>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const selectedOnly = useRef(false), selectedCell = useRef(0), notebookBusy = useRef(false);
	const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
	const [deleting, setDeleting] = useState(false), [deletedName, setDeletedName] = useState("");
	const initialDocumentRequest = useRef<string | null>(null);
	const [drawer, setDrawer] = useState<"recent" | string | null>(null);
	const [search, setSearch] = useState(false), [query, setQuery] = useState("");
	const navigationDialogRef = useDialogFocus<HTMLElement>(active && !!nav);
	const [selectionMenu, setSelectionMenu] = useState<{ text: string; x: number; y: number } | null>(null);
	const [zoomImage, setZoomImage] = useState<{ src: string; alt: string } | null>(null);
	const [sending, setSending] = useState(false);
	const [viewed, setViewed] = useState<Record<string, number>>(() => { try { return JSON.parse(localStorage.getItem(`pi-wiki-viewed:${cwd}`) ?? "{}"); } catch { return {}; } });
	const [now, setNow] = useState(Date.now());
	const [host, setHost] = useState<HTMLElement | null>(null);
	const [statusHost, setStatusHost] = useState<HTMLElement | null>(null);
	const article = useRef<HTMLElement>(null);
	const alive = useRef(true), docSequence = useRef(0), stateSequence = useRef(0), referenceSequence = useRef(0);
	const docRef = useRef(doc), dirty = !!doc?.editable && doc.text !== undefined && draft !== doc.text;
	docRef.current = doc;
	const editorBusy = sending || restoring || loading || state.running || writingBlocked || (!!doc && doc.entry.path !== path);
	// The coordinator holds the old document until the new session has been bound.
	// Stop accepting edits, but let the guard flush the pending autosave.
	const editingLocked = editorBusy || navigating || fileRequest.path !== path;
	const busy = editingLocked || !ready;
	const changedPaths = new Set(state.revisions.filter(r => r.author !== "user").flatMap(r => r.changes.filter(c => !c.undone && (viewed[c.path] ?? 0) < r.at).map(c => c.path)));
	const entries = useMemo(() => {
		const merged = new Map(state.entries.map(e => [e.path, e]));
		for (const directory of Object.values(directories)) {
			const unindexed = !state.entries.length || state.limited || state.entries.some(e => e.symlink && directory.path.startsWith(e.path));
			for (const entry of directory.entries) if (!merged.has(entry.path) && unindexed) merged.set(entry.path, entry);
		}
		// Sort by path segments with folders before files at each level.
		return [...merged.values()].sort((a, b) => {
			const aa = a.path.split("/"), bb = b.path.split("/");
			for (let i = 0; i < Math.min(aa.length, bb.length); i++) {
				if (aa[i] === bb[i]) continue;
				const ad = i < aa.length - 1 || a.kind === "directory", bd = i < bb.length - 1 || b.kind === "directory";
				return Number(bd) - Number(ad) || aa[i].localeCompare(bb[i]);
			}
			return aa.length - bb.length;
		});
	}, [state.entries, state.limited, directories]);
	const paths = useMemo(() => wikiFilePaths(entries), [entries]);
	const linkIndex = useMemo(() => wikiLinkIndex(paths), [paths]);
	useEffect(() => { alive.current = true; return () => { alive.current = false; docSequence.current++; stateSequence.current++; }; }, []);
	useEffect(() => { setHost(document.getElementById("wiki-modal-toolbar")); setStatusHost(document.getElementById("wiki-window-index")); }, [active]);
	const loadDirectory = useCallback(async (target: string, offset = 0) => {
		try {
			const result = await wikiRequest<WikiDirectory>(cwd, "directory", { path: target, offset });
			if (alive.current) setDirectories(prev => ({ ...prev, [target]: { ...result, entries: offset ? [...(prev[target]?.entries ?? []), ...result.entries] : result.entries } }));
		} catch (e) { if (alive.current) setError((e as Error).message); }
	}, [cwd]);
	useEffect(() => {
		if (fileRequest.path && wikiRestrictedPath(fileRequest.path)) setShowHidden(true);
		setMatches(undefined); setDrawer(null); setPath(fileRequest.path); setSearch(false); setSelectionMenu(null); setZoomImage(null);
	}, [fileRequest]);
	useEffect(() => { if (active) void loadDirectory(""); }, [active, loadDirectory]);
	const refresh = useCallback(async (fresh = false) => {
		const seq = ++stateSequence.current;
		try { const result = await wikiRequest<WikiState>(cwd, fresh ? "refresh" : "state"); if (alive.current && seq === stateSequence.current) setState(result); }
		catch (e) { if (alive.current && seq === stateSequence.current) setError((e as Error).message); }
	}, [cwd]);
	const autosave = useWikiAutosave(cwd, doc, draft, loading || restoring || state.running || writingBlocked || doc?.entry.path !== path, document => { docRef.current = document; setDoc(document); }, () => void refresh(true));
	const { save, saving } = autosave;
	useLayoutEffect(() => { saveBeforePrompt.current = save; return () => { saveBeforePrompt.current = null; }; }, [save, saveBeforePrompt]);
	useEffect(() => registerWindowSave(save), [save]);
	// Keep Wiki context separate from the background file preview; the composer selects the visible editor.
	const draftRef = useRef(draft);
	draftRef.current = draft;
	const [oversizedDraft, setOversizedDraft] = useState(false);
	useEffect(() => {
		if (!dirty) { setOversizedDraft(false); return; }
		if (draft.length * 3 <= SNAPSHOT_LIMIT || draft.length > SNAPSHOT_LIMIT) {
			setOversizedDraft(draft.length > SNAPSHOT_LIMIT);
			return;
		}
		const timer = setTimeout(() => setOversizedDraft(snapshotTooLarge(draft)), 220);
		return () => clearTimeout(timer);
	}, [dirty, draft]);
	const oversize = !notebookPath(path) && (dirty ? oversizedDraft : (doc?.entry.size ?? 0) > SNAPSHOT_LIMIT);
	const contextEligible = active && !onRetryOpen && !loading && !restoring && doc?.entry.path === fileRequest.path && doc?.entry.path === path && doc?.text !== undefined;
	useLayoutEffect(() => {
		onContextChange(contextEligible && doc ? { id: fileRequest.token, cwd, path: doc.entry.path, name: doc.entry.name, dirty, oversize } : null);
	}, [contextEligible, doc?.entry.path, doc?.entry.name, fileRequest.token, cwd, dirty, oversize, onContextChange]);
	useLayoutEffect(() => () => onContextChange(null), [onContextChange]);
	useLayoutEffect(() => {
		contextReader.current = id => { try { return contextEligible && id === fileRequest.token && docRef.current ? {
			path: fileRequest.path, mode: "inline",
			editorSnapshot: { cwd, text: notebookPath(fileRequest.path) ? notebookSource(draftRef.current, selectedCell.current, selectedOnly.current) : draftRef.current, dirty: draftRef.current !== docRef.current.text, version: docRef.current.version },
		} : null; } catch { return null; } };
		// Join an in-flight autosave; beforeSend rechecks the modal token before delivery.
		contextSaver.current = (id, next) => {
			if (!contextEligible || id !== fileRequest.token) return false;
			void save().then(ok => { if (ok && alive.current) next(); });
			return true;
		};
		return () => { contextReader.current = null; contextSaver.current = null; };
	}, [contextEligible, fileRequest.token, fileRequest.path, cwd, contextReader, contextSaver, save]);

	useEffect(() => {
		if (!active) return;
		void refresh();
		const timer = setInterval(() => { setNow(Date.now()); void refresh(); }, streaming || state.running ? 1000 : 30000);
		return () => clearInterval(timer);
	}, [active, streaming, state.running, refresh]);
	useEffect(() => { if (!path) return; setExpanded(prev => { const next = new Set(prev), parts = path.split("/"); for (let i = 1; i < parts.length; i++) next.add(parts.slice(0, i).join("/")); return next; }); }, [path]);
	useEffect(() => {
		if (path || !state.entries.length || initialDocumentRequest.current === fileRequest.token) return;
		const initial = state.entries.find(e => /^(readme|index)\.md$/i.test(e.path)) ?? state.entries.find(e => e.kind === "document" && !wikiRestrictedPath(e.path));
		if (initial) {
			initialDocumentRequest.current = fileRequest.token;
			void openDocument(initial.path); // Keep the URL, temporary chat and file chip on the same document.
		}
	}, [state.entries, path, fileRequest.token, openDocument]);
	const loadReferences = useCallback(async (target: string, documentSequence: number) => {
		const sequence = ++referenceSequence.current;
		try {
			const references = await wikiRequest<WikiDocumentReferences>(cwd, "document-references", { path: target });
			if (!alive.current || documentSequence !== docSequence.current || sequence !== referenceSequence.current) return;
			setDoc(current => current?.entry.path === target ? { ...current, ...references } : current);
			setReferenceState("ready");
		} catch {
			if (alive.current && documentSequence === docSequence.current && sequence === referenceSequence.current) setReferenceState("failed");
		}
	}, [cwd]);
	const load = useCallback(async (target: string, markViewed = false) => {
		const seq = ++docSequence.current;
		setLoading(true); setReferenceState("loading"); setBacklinkLimit(100); setError("");
		try {
			const content = wikiRequest<WikiDocumentContent>(cwd, "document-content", { path: target });
			const result = await content;
			if (!alive.current || seq !== docSequence.current) return;
			setDoc({ ...result, backlinks: [] }); setDraft(result.text ?? ""); setSelectionMenu(null);
			void loadReferences(target, seq);
			localStorage.setItem(`pi-wiki-file:${cwd}`, target);
			if (markViewed) setViewed(v => { const next = { ...v, [target]: Date.now() }; localStorage.setItem(`pi-wiki-viewed:${cwd}`, JSON.stringify(next)); return next; });
		} catch (e) { if (alive.current && seq === docSequence.current) { setDoc(null); setError((e as Error).message); } }
		finally { if (alive.current && seq === docSequence.current) setLoading(false); }
	}, [cwd, loadReferences]);
	useEffect(() => { if (path && active && docRef.current?.entry.path !== path) void load(path, true); return () => { docSequence.current++; }; }, [path, active, load]);
	useEffect(() => {
		if (active && docRef.current?.entry.path === path && state.entries.length) void loadReferences(path, docSequence.current);
	}, [state.entries, active, path, loadReferences]);
	const syncStatus = useRef({ saving, loading });
	syncStatus.current = { saving, loading };
	useEffect(() => {
		if (!active || !path) return;
		let cancelled = false, pending = false;
		const syncDocument = async () => {
			const before = docRef.current;
			if (pending || !before || before.entry.path !== path || syncStatus.current.saving || syncStatus.current.loading) return;
			const sequence = docSequence.current;
			pending = true;
			try {
				// Read the opened file directly: the index and pi history can lag behind writes.
				const latest = await wikiRequest<WikiDocumentContent>(cwd, "document-content", { path });
				if (cancelled || !alive.current || sequence !== docSequence.current || docRef.current?.version !== before.version || syncStatus.current.saving) return;
				if (latest.version === before.version && latest.editable === before.editable && latest.sourcePath === before.sourcePath) return;
				if (draftRef.current !== before.text && before.editable) { autosave.noteExternalChange(); return; }
				const next = { ...latest, backlinks: before.backlinks };
				docRef.current = next;
				draftRef.current = latest.text ?? "";
				setDoc(next); setDraft(draftRef.current);
				void loadReferences(path, sequence);
			} catch (e) {
				if (!cancelled && alive.current && sequence === docSequence.current) setError((e as Error).message);
			} finally { pending = false; }
		};
		void syncDocument();
		const timer = setInterval(() => void syncDocument(), streaming || state.running ? 1000 : 30000);
		return () => { cancelled = true; clearInterval(timer); };
	}, [active, path, cwd, streaming, state.running, state.entries, loadReferences, autosave.noteExternalChange]);

	useEffect(() => {
		if (!nav) return;
		const previous = document.activeElement;
		document.querySelector<HTMLElement>(".wiki-confirm button")?.focus();
		return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
	}, [nav]);
	const navigationPending = useRef(false);
	const cancelNavigation = useRef<(() => void) | null>(null);
	const navigate = useCallback((next: () => void, cancel?: () => void, held = false) => {
		if (navigationPending.current) { cancel?.(); return; }
		const operation = held ? null : coordinator?.begin();
		if (!held && coordinator && !operation) { cancel?.(); return; }
		navigationPending.current = true;
		const finish = () => { navigationPending.current = false; operation?.release(); cancelNavigation.current = null; };
		const proceed = () => { finish(); next(); };
		cancelNavigation.current = () => { finish(); cancel?.(); };
		if (dirty || saving) void save().then(ok => {
			if (!alive.current) { cancelNavigation.current?.(); return; }
			if (ok) proceed(); else setNav(() => proceed);
		}).catch(() => { cancelNavigation.current?.(); });
		else proceed();
	}, [dirty, saving, save, coordinator]);
	useLayoutEffect(() => { guard.current = /\.(md|markdown|ipynb)$/i.test(path) || dirty || saving ? (next, cancel) => {
			if (notebookBusy.current && !window.confirm(t("nbLeave"))) { cancel?.(); return; }
			navigate(next, cancel, true);
		} : null; return () => { guard.current = null; }; }, [guard, navigate, dirty, saving,path,t]);
	useEffect(() => () => { cancelNavigation.current?.(); }, []);
	useEffect(() => { const leave = (e: BeforeUnloadEvent) => { if (dirty) { void save(); e.preventDefault(); e.returnValue = ""; } }; window.addEventListener("beforeunload", leave); return () => window.removeEventListener("beforeunload", leave); }, [dirty, save]);
	const [localJump, setLocalJump] = useState<{ token: string; target: WikiLocation }>();
	const destination = localJump?.token === fileRequest.token ? localJump.target : fileRequest.location;
	const back = destination?.back;
	const open = (target: string, location?: WikiLocation) => {
		if (target === path && notebookBusy.current && !window.confirm(t("nbLeave"))) return;
		const jump = location && !location.position ? { ...location, back: rememberWikiPosition(path, scrollRef.current) } : location;
		if (target !== path) { void openDocument(target, jump); return; }
		navigate(() => {
			setPath(target); setSearch(false); setSelectionMenu(null);
			setExpanded(prev => { const next = new Set(prev), parts = target.split("/"); for (let i = 1; i < parts.length; i++) next.add(parts.slice(0, i).join("/")); return next; });
			if (jump) setLocalJump({ token: fileRequest.token, target: jump });
			else void load(target, true);
		});
	};

	useEffect(() => {
		if (!active) return;
		const key = (e: KeyboardEvent) => {

			if (e.defaultPrevented) return;

			if ((e.metaKey || e.ctrlKey) && ["k", "p"].includes(e.key.toLowerCase())) { e.preventDefault(); setSearch(s => !s); }
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); if (!editorBusy) void save(); }
			if (e.key === "Escape" && (nav || search || selectionMenu || drawer)) {
				e.preventDefault();
				if (nav) { cancelNavigation.current?.(); setNav(null); } else if (search) setSearch(false); else if (selectionMenu) setSelectionMenu(null); else if (drawer) setDrawer(null);
			}
		};
		window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
	});
	const restore = async (revision: WikiRevision, undo: boolean, file?: string, asCopy = false) => {
		if (dirty && !revision.deletion) { setError(t("wikiSaveFirst")); return; }
		setRestoring(true); setError("");
		try {
			const result = await wikiRequest<WikiState>(cwd, "restore", { id: revision.id, undo, path: file, asCopy });
			if (!alive.current) return;
			stateSequence.current++;
			setState(result);
			if (revision.deletion) {
				setDirectories({}); void loadDirectory("");
				setDeletedName("");
			} else if (path) await load(path);
		} catch (e) {
			if (revision.deletion) throw e;
			if (alive.current) setError((e as Error).message);
		} finally { if (alive.current) setRestoring(false); }
	};
	const deletingCurrent = !!deleteTarget && (path === deleteTarget.path || (deleteTarget.kind === "directory" && path.startsWith(deleteTarget.path + "/")));
	const deleteEntry = async (version: string) => {
		if (!deleteTarget || deleting || busy) return;
		const target = deleteTarget;
		setDeleting(true);
		try {
			await wikiRequest(cwd, "delete-entry", { path: target.path, kind: target.kind, conversationId, version });
			if (!alive.current) return;
			setDirectories({});
			setExpanded(previous => new Set([...previous].filter(item => item !== target.path && !item.startsWith(target.path + "/"))));
			setDeleteTarget(null); setDeletedName(target.name);
			await refresh(true);
			void loadDirectory("");
			if (deletingCurrent) {
				const fallback = entries.find(entry => entry.kind === "document" && !wikiRestrictedPath(entry.path) && !entry.symlink && entry.path !== target.path && !entry.path.startsWith(target.path + "/"));
				await openDocument(fallback?.path ?? null);
			}
		} finally { if (alive.current) setDeleting(false); }
	};
	const ask = async (text: string, target = path) => {
		if (!available.wiki || sending || onRetryOpen || wikiRestrictedPath(target) || !text.trim()) return false;
		const sequence = docSequence.current;
		const request = { id: randomUuid(), cwd, conversationId, path: target, text };
		setSending(true);
		try {
			if (!await save() || !alive.current || sequence !== docSequence.current) return false;
			onReference(request);
			return true;
		} finally { if (alive.current) setSending(false); }
	};
	const selectText = () => {
		const selected = window.getSelection();
		if (!selected || selected.isCollapsed || !article.current?.contains(selected.anchorNode) || !article.current?.contains(selected.focusNode)) { setSelectionMenu(null); return; }
		const text = selected.toString(), rect = selected.getRangeAt(0).getBoundingClientRect();
		if (text.trim()) setSelectionMenu({ text, x: Math.max(8, Math.min(rect.left, window.innerWidth - 300)), y: Math.min(rect.bottom + 8, window.innerHeight - 50) });
	};
	const peekImage = (event: React.MouseEvent) => {
		const img = (event.target as HTMLElement).closest?.("img");
		if (img instanceof HTMLImageElement && article.current?.contains(img)) setZoomImage({ src: img.currentSrc || img.src, alt: img.alt });
	};
	const followLink = (href: string) => {
		let reference = href;
		try { if (href.startsWith("#wiki=")) reference = decodeURIComponent(href.slice(6)); } catch { return; }
		const anchor = wikiAnchor(reference);
		if (reference.startsWith("#") && anchor) { open(path, anchor); return; }
		const choices = wikiLinkCandidates(path, reference, linkIndex);
		if (choices.length > 1) { setMatches({ paths: choices, anchor }); return; }
		const target = choices[0] ?? explicitWikiFilePath(path, reference);
		if (target) open(target, anchor); else setError(t("wikiMissingLink", { path: reference }));
	};
	const prose = doc?.entry.kind === "document" && !notebookPath(path);
	const readingText = useReadingText(path, prose ? draft : "", doc?.text ?? "", dirty);
	const properties = useMemo(() => readingText ? wikiProperties(readingText).rows : [], [readingText]);
	const metadata = useMemo(() => wikiMetadata(readingText), [readingText]);
	const modified = new Date(doc?.entry.modified ?? 0), today = new Date(now);
	const updatedLabel = modified.toDateString() === today.toDateString()
		? t("wikiUpdatedToday", { time: modified.toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", { hour: "2-digit", minute: "2-digit", hour12: false }) })
		: t("wikiUpdatedDate", { date: modified.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "long", day: "numeric", ...(modified.getFullYear() !== today.getFullYear() ? { year: "numeric" as const } : {}) }) });
	const backlinkCount = new Set(doc?.backlinks.map(link => link.path)).size;

	const mentions = doc?.backlinks.length ?? 0;
	const citationSummary = [
		backlinkCount === 1 ? t("wikiCitationDocumentOne") : t("wikiCitationDocuments", { count: backlinkCount }),
		mentions === 1 ? t("wikiCitationMentionOne") : t("wikiCitationMentions", { count: mentions }),
	].join(" · ");
	const errorBanner = error && <div className="wiki-error" role="alert"><span>{error}</span><button onClick={() => setError("")} aria-label={t("close")}><FiX /></button>{doc && <button onClick={() => navigate(() => void load(path))}>{t("wikiReload")}</button>}</div>;
	const visibleRevisions = state.revisions.filter(revision => drawer === "recent" || revision.id === drawer);
	useLayoutEffect(() => {
		const key = `${cwd}:${path}`, element = scrollRef.current;
		if (!element || loading || doc?.entry.path !== path) return;
		element.scrollTop = readingPositions.get(key) ?? 0;
		const remember = () => {
			readingPositions.delete(key); readingPositions.set(key, element.scrollTop);
			if (readingPositions.size > 100) readingPositions.delete(readingPositions.keys().next().value!);
		};
		element.addEventListener("scroll", remember);
		return () => { element.removeEventListener("scroll", remember); };
	}, [cwd, path, loading, doc?.entry.path]);
	useWikiLocation(scrollRef, doc, destination,
		!loading && doc?.entry.path === fileRequest.path && path === fileRequest.path && (!destination?.position || referenceState !== "loading"),
		() => setError(t("wikiLocationMiss")));
	const saveLabel = t(autosave.failure ? "wikiSaveFailedRetry" : saving || dirty ? "wikiSaving" : "wikiSaved");
	const saveStatus = !onRetryOpen && doc?.editable && (autosave.conflict
		? <span className="wiki-save-status failed" role="status"><i />{t("wikiExternalChanged")}</span>
		: <button className={`wiki-save-status ${autosave.failure ? "failed" : saving || dirty ? "saving" : "saved"}`} onClick={() => void save()}
			aria-label={saveLabel} title={saveLabel} disabled={!autosave.failure || saving || busy} aria-live="polite">
			<i />{saveLabel}{autosave.failure && <small aria-hidden="true">{t("retry")}</small>}
		</button>);
	const sidebar = <WikiSidebar cwd={cwd} conversationId={conversationId} active={active} path={path} request={fileRequest.token}
		entries={entries} directories={directories} limited={state.limited} changed={changedPaths} expanded={expanded} setExpanded={setExpanded}
		showHidden={showHidden} setShowHidden={setShowHidden} loadDirectory={loadDirectory} onRefresh={() => void refresh(true)}
		onSearch={() => { closeFiles(); setSearch(true); }} onOpen={target => { closeFiles(); open(target); }}
		onDelete={entry => { closeFiles(); setDeleteTarget({ path: entry.path, name: entry.name, kind: entry.kind === "directory" ? "directory" : "file" }); }}
		onOpenFolder={() => { closeFiles(); onOpenFolder(); }} folderBusy={folderBusy} busy={busy || deleting || !connected}
		width={sidebarWidth} resize={resizeSidebar} onClose={filesInline ? undefined : closeFiles} />;
	const toolbar = <>
		{!filesInline && <button className="wiki-open-files" aria-label={t("wikiOpenFiles")} title={t("wikiOpenFiles")} aria-expanded={filesOpen} aria-haspopup="dialog" onClick={openFiles}><FiSidebar /></button>}
		<div className="wiki-breadcrumb" title={`${cwd}/${path}`}>{back && <button className="wiki-jump-back" title={t("wikiGoBack")} aria-label={t("wikiGoBack")} onClick={() => open(back.path, { position: back })}><FiArrowLeft /></button>}<span className="wiki-path-parent">{path.includes("/") && <><span className="wiki-path-segment">{path.split("/").slice(0, -2).map(part => `${part} / `).join("")}</span><span className="wiki-path-tail">{path.split("/").at(-2)} / </span></>}</span><b>{path.split("/").at(-1) || t("wikiMode")}</b>{saveStatus}</div>
		<div className="wiki-toolbar-actions">
			{!filesInline && <button className="wiki-header-search" aria-label={t("wikiSearchAll")} title={t("wikiSearchAll")} onClick={() => { resumeReading(); setSearch(true); }}><FiSearch /><span>{t("wikiSearchAll")}</span></button>}
			<button aria-label={t("wikiRecent")} title={t("wikiRecent")} onClick={() => { resumeReading(); setFocused(false); setDrawer(drawer === "recent" ? null : "recent"); }} className={drawer === "recent" ? "active" : ""}><FiClock /><span>{t("wikiRecent")}</span></button>
		</div>
	</>;
	return <section role="main" {...(covered && !nav ? { inert: "" } as Record<string, string> : {})} ref={setWorkbench} className={`wiki-workbench ${focused ? "is-focused" : ""} ${drawer ? "with-drawer" : ""} `} aria-label={t("wikiMode")} style={{ "--wiki-sidebar-width": `${sidebarWidth}px` } as CSSProperties}>
		{active && host && createPortal(toolbar, host)}

		{filesInline ? sidebar : filesOpen && <WikiDialog label={t("wikiFiles")} className="wiki-panel-drawer wiki-files-drawer" onClose={closeFiles}>{sidebar}</WikiDialog>}
		{deleteTarget && <WikiDeleteDialog cwd={cwd} conversationId={conversationId} target={deleteTarget}
			busy={deleting} onPrepare={deletingCurrent ? save : undefined} onDelete={deleteEntry} onClose={() => setDeleteTarget(null)} />}
		<div className="wiki-main">
			<div className="wiki-document-toolbar">
				<div className="wiki-editor-toolbar-slot" ref={setEditorToolbarHost} />
				{!loading && doc?.text !== undefined && zoom.controls}
			</div>
			{restricted && <div className="wiki-readonly" role="status"><span>{t("wikiRestrictedPreview")}</span></div>}
			{onRetryOpen && !restricted && <div className="wiki-recovery" role="alert">
				<span>{t("wikiOpenSessionError")}</span>
				<button disabled={folderBusy} onClick={onRetryOpen}>{t("wikiOpenRetry")}</button>
				<button disabled={folderBusy} onClick={onOpenFolder}>{t("wikiPickAnother")}</button>
			</div>}
			{deletedName && <div role="status" className="wiki-recovery wiki-deleted-notice">
				<span>{t("wikiDeleteSuccess", { name: deletedName })}</span>
				<button onClick={() => setDeletedName("")} aria-label={t("close")}><FiX /></button>
			</div>}
			{errorBanner}
			{!loading && doc?.readOnlyReason && <div className="wiki-readonly" role="status">
				{doc.readOnlyReason === "symlink" ? <span>{t("wikiReadOnlyLink", { path: doc.sourcePath ?? path })}</span> : <>
					<span>{t(doc.readOnlyReason === "manifest" ? "wikiReadOnlyManifest" : "wikiReadOnlyEvidence")}</span>
					<button onClick={onOpenFolder} disabled={folderBusy}>{t("wikiNewLibrary")}</button>
				</>}
			</div>}
			{autosave.conflict && doc?.entry.path === path && <WikiConflict key={path} cwd={cwd} path={path} draft={draft} busy={busy || saving}
				onKeep={autosave.keepMine}
				onReload={latest => {
					if (docRef.current?.entry.path !== latest.entry.path || draftRef.current !== draft) return;
					setDoc({ ...latest, backlinks: doc.backlinks });
					setDraft(latest.text ?? "");
					void loadReferences(path, docSequence.current);
				}} />}

			<div className="wiki-scroll" ref={scrollRef} onScroll={() => setSelectionMenu(null)}>
				<div className="wiki-reading-layout" style={doc?.text !== undefined ? zoom.style : undefined}>
				{loading ? <div className="wiki-empty wiki-loading"><LoadingIndicator /></div> : doc && notebookPath(path) ? <NotebookEditor key={cwd+":"+path+":"+conversationId} cwd={cwd} path={path} conversationId={conversationId} value={draft} onChange={setDraft} onSelect={i => {selectedCell.current=i;}} disabled={editingLocked || !doc.editable} busyRef={notebookBusy} selectedOnly={selectedOnly} /> : doc ? <DocumentReading
						articleRef={article}
						title={metadata.title || doc.entry.name.replace(/\.(md|markdown|txt)$/i, "")}
						titleAction={doc.entry.kind === "document" && doc.editable && !onRetryOpen && !restricted && <WikiTitleEditor key={path}
							name={doc.entry.name} draft={draft} disabled={editingLocked || autosave.conflict} onChange={setDraft} />}
						chips={[
							{ icon: "calendar", label: updatedLabel },
							...(prose && doc.text !== undefined ? [{ icon: "clock" as const, label: t("wikiReadingTime", { minutes: metadata.minutes }) }] : []),
							...metadata.tags.map(tag => ({ icon: "tag" as const, label: `#${tag}` })),
							...(!referencesReady || backlinkCount > 0 ? [{
								icon: "citations" as const,
								label: referencesReady ? citationSummary : t(referenceState === "failed" ? "wikiRetryReferences" : "wikiReferencesLoading"),
								onClick: referenceState === "failed" ? () => {
									setReferenceState("loading");
									void loadReferences(path, docSequence.current);
								} : referencesReady ? () => article.current?.querySelector(".wiki-backlinks")?.scrollIntoView({ behavior: "auto" }) : undefined,
							}] : []),
						]}
						properties={doc.entry.kind === "document" && properties.length > 0 ? <details key={`${cwd}:${path}`} className="wiki-properties"><summary>{t("wikiProperties")}</summary><dl>{properties.map((property, index) => <div key={index}><dt>{property.key}</dt><dd><ReactMarkdown>{property.value}</ReactMarkdown></dd></div>)}</dl></details> : null}
						/* Code files use the source editor with the document's write permissions. */
						source={doc.text !== undefined && doc.entry.kind === "code"}
						sourceLabel={doc.entry.kind === "code" && !doc.editable && !doc.readOnlyReason ? t("wikiCodeReadOnly") : ""}
						sourceEditor={<CodeFileEditor value={draft} name={path} readOnly={editingLocked || !doc.editable} wrap={false} onChange={setDraft} />}
						editor={doc.text === undefined
							? <WikiMediaPreview cwd={cwd} page={destination?.page} entry={doc.entry} onError={setError} />
							: <div className="wiki-prose md"><RichMarkdownEditor kernel={/\.(md|markdown)$/i.test(path) ? { conversationId, busyRef: notebookBusy } : undefined} key={`${cwd}:${path}:${conversationId}`} file={{ cwd, path }} value={draft} readOnly={editingLocked || !doc.editable} onChange={setDraft} documentHost={{ toolbar: editorToolbarHost ? { host: editorToolbarHost, variant: "wiki" } : undefined, width: { focused, onToggle: () => { setFocused(!focused); setDrawer(null); } }, links: { paths, open: followLink }, ask: onRetryOpen ? undefined : text => { void ask(text); }, resolveCode: value => resolveWikiLink(path, value, linkIndex), added: NO_ADDED_LINES }} /></div>}
						backlinksSummary={citationSummary}
						backlinks={referenceState === "failed" ? undefined : doc.backlinks.slice(0, backlinkLimit).map(link => ({ ...link,
							onOpen: () => open(link.path, { line: link.line, snippet: link.snippet }),
						}))}
						backlinksReady={referencesReady}
						onShowMoreBacklinks={doc.backlinks.length > backlinkLimit ? () => setBacklinkLimit(n => n + 100) : undefined}
						onMouseUp={doc.entry.kind === "code" ? selectText : peekImage}
						onKeyUp={doc.entry.kind === "code" ? selectText : undefined}
					/>
				: path ? <div className="wiki-empty"><FiBookOpen /><h1>{t("wikiLoadFailure")}</h1>
					<p>{path}</p><button disabled={navigating || !connected} onClick={() => void load(path, true)}>{t("wikiLoadRetry")}</button></div>
				: <div className="wiki-empty"><FiBookOpen /><h1>{t("wikiWelcome")}</h1><p>{t("wikiWelcomeHint")}</p>
					{!filesInline && <button onClick={openFiles}>{t("wikiBrowseCreate")}</button>}
				</div>}
					{outline}
				</div>
			</div>
			{active && state.index && (statusHost ? createPortal(<WikiIndexIndicator status={state.index} />, statusHost) : <footer className="wiki-statusbar"><WikiIndexIndicator status={state.index} /></footer>)}
		</div>
		{drawer && <aside className="wiki-changes" aria-label={t(drawer === "recent" ? "wikiRecent" : "wikiRelatedChanges")}>
			<header><div><h2>{t(drawer === "recent" ? "wikiRecent" : "wikiRelatedChanges")}</h2><span>{cwd.split(/[\\/]/).at(-1)} · {t("wikiChangeCount", { count: visibleRevisions.length })}</span></div><button aria-label={t("close")} onClick={() => setDrawer(null)}><FiX /></button></header>
			<div className="wiki-changes-scroll"><p className="wiki-history-scope">{t("wikiHistoryScope")}</p>{visibleRevisions.map((revision, index, list) => <section key={revision.id} className="wiki-revision">
				{(index === 0 || new Date(list[index - 1].at).toDateString() !== new Date(revision.at).toDateString()) && <time>{new Date(revision.at).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { year: "numeric", month: "long", day: "numeric" })}</time>}
				{revision.deletion ? <WikiDeletionRecord deletion={revision.deletion} at={revision.at} disabled={busy}
					onRestore={copy => restore(revision, true, undefined, copy)} />
				: <div className="wiki-revision-card"><div className="wiki-revision-title"><span className={`wiki-avatar ${revision.author}`}>{revision.author !== "user" ? <img src="/icon/1a-mark.svg" alt={revision.author} /> : t("wikiMe")}</span><div><strong>{revision.changes.length === 1 && revision.title.split("\n")[0] === revision.changes[0].path ? t("wikiSavedChange") : revision.title.split("\n")[0]}</strong><small>{new Date(revision.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {t("wikiFileCount", { count: revision.changes.length })}</small></div></div>
					{revision.changes.length > 1 && <div className="wiki-revision-actions"><button disabled={busy || revision.changes.every(c => c.undone)} onClick={() => void restore(revision, true)}><FiCornerUpLeft />{t("wikiUndoAll")}</button><button disabled={busy || revision.changes.every(c => !c.undone)} onClick={() => void restore(revision, false)}><FiCornerUpRight />{t("wikiRedoAll")}</button></div>}
					{revision.changes.map(summary => { const change = { ...summary, ...(fullChanges[`${revision.id}:${summary.path}`] ?? {}), undone: summary.undone }; return <div className={`wiki-file-change ${change.undone ? "undone" : ""}`} key={change.path}><div className="wiki-file-change-head"><button className="wiki-change-file" title={change.path} onClick={() => open(change.path)}><FiFile /><span>{change.path}</span></button><button className="wiki-change-restore" disabled={busy} onClick={() => void restore(revision, !change.undone, change.path)}>{change.undone ? <FiCornerUpRight /> : <FiCornerUpLeft />}{t(change.undone ? "wikiRedo" : "wikiUndo")}</button></div><div className="wiki-file-change-meta"><span>{change.approximate && t("wikiApproximate")}<em>+{change.additions}</em><b>−{change.deletions}</b></span>{change.undone && <span className="wiki-change-undone">{t("wikiUndone")}</span>}</div><details onToggle={e => { if (e.currentTarget.open && change.truncated) void wikiRequest<WikiChange>(cwd, "change", { id: revision.id, path: change.path }).then(result => { if (alive.current) setFullChanges(previous => ({ ...previous, [`${revision.id}:${change.path}`]: result })); }).catch(e => setError(e.message)); }}><summary>{t("wikiViewDiff")}</summary>{change.binary ? <p>{t("wikiBinaryChange")}</p> : <div className="wiki-diff-versions"><div><span className="wiki-diff-label before">{t("wikiBefore")}</span><pre className="wiki-diff-before">{change.before ?? t("wikiNewFile")}</pre></div><div><span className="wiki-diff-label after">{t("wikiAfter")}</span><pre className="wiki-diff-after">{change.after ?? t("wikiDeletedFile")}</pre></div></div>}</details></div>; })}
					{revision.skipped.length > 0 && <p className="wiki-skipped">{t("wikiUntracked")}: {revision.skipped.join(", ")}</p>}
				</div>}</section>)}{!visibleRevisions.length && <p className="wiki-muted">{t("wikiNoChanges")}</p>}</div>
		</aside>}
		{matches && <WikiDialog label={t("wikiChooseTarget")} className="wiki-confirm" onClose={() => setMatches(undefined)}>
			<h2>{t("wikiChooseTarget")}</h2>
			<section className="wiki-link-results">{matches.paths.map(target => <button key={target} onClick={() => { setMatches(undefined); open(target, matches.anchor); }}>{target}</button>)}</section>
			<div><button onClick={() => setMatches(undefined)}>{t("cancel")}</button></div>
		</WikiDialog>}
		{available.wiki && !onRetryOpen && selectionMenu && createPortal(<div className="wiki-selection-menu" style={{ left: selectionMenu.x, top: selectionMenu.y }} onMouseDown={e => e.preventDefault()}><button onClick={() => { void ask(selectionMenu.text); setSelectionMenu(null); }}>{t("wikiAskPi")}</button></div>, document.querySelector(".wiki-document-dialog") ?? document.body)}
		{search && !nav && <WikiSearch cwd={cwd} query={query} setQuery={setQuery} onClose={() => setSearch(false)}
			busy={busy || sending} onOpen={hit => open(hit.path, hit.nameMatch ? undefined : { line: hit.line, snippet: hit.snippet, page: hit.page, query: query.trim() })}
			onAsk={!available.wiki || onRetryOpen ? undefined : hit => ask(hit.snippet, hit.path)} />}
		{nav && <UnsavedChangesDialog dialogRef={navigationDialogRef} saving={saving} busy={editorBusy || !ready} onCancel={() => { cancelNavigation.current?.(); setNav(null); }} onDiscard={() => { const next = nav; setDraft(doc?.text ?? ""); setNav(null); next(); }} onSave={() => void (async () => { if (await save()) { const next = nav; setNav(null); next(); } })()} />}
		{zoomImage && <WikiImageZoom image={zoomImage} onClose={() => setZoomImage(null)} />}
	</section>;
}

function WikiMediaPreview({ cwd, entry, page, onError }: {
	page?: number;
	cwd: string;
	entry: WikiDocument["entry"];
	onError: (message: string) => void;
}) {
	const t = useT();
	const { path, name, kind, size } = entry;
	if (kind === "image") return <img className="wiki-image" src={wikiMedia(cwd, path)} alt={name} />;
	if (kind === "pdf") return <iframe className="wiki-pdf" src={wikiMedia(cwd, path) + (page ? `#page=${page}` : "")} title={name} />;
	const open = desktopAPI?.openWikiFile;
	return <div className="wiki-empty">
		<FiFile /><p>{name} · {Math.ceil(size / 1024)} KB</p>
		{open
			? <button type="button" onClick={() => void open({ clientId: getClientId(), cwd, path }).catch(e => onError(e.message))}>{t("wikiOpenDefault")}</button>
			: <a href={wikiMedia(cwd, path, true)} download>{t("wikiDownloadOpen")}</a>}
	</div>;
}
