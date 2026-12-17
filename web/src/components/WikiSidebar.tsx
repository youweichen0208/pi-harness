import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from "react";
import { FiChevronDown, FiChevronRight, FiEye, FiEyeOff, FiFile, FiFolder, FiRefreshCw, FiSearch, FiX } from "react-icons/fi";
import { LuNotebookText } from "react-icons/lu";
import { notebookPath } from "../../../server/notebook";
import { fileIconCategory } from "../file-icon";
import { useT } from "../i18n";
import type { WikiDirectory, WikiEntry } from "../types";
import { wikiRestrictedPath } from "../wiki-document";
import { isKnowledgeLibraryWindow } from "../wiki-window";
import { CreateFileForm } from "./CreateFileForm";
import { WikiCreateMenu } from "./WikiCreateMenu";
import { WikiResizeHandle } from "./WikiResizeHandle";

type Creation = { kind: "directory" | "markdown"; parent: string };
export function WikiSidebar({ cwd, conversationId, active, path, request, entries, directories, limited, changed, expanded, setExpanded, showHidden, setShowHidden, loadDirectory, onRefresh, onSearch, onOpen, onDelete, onOpenFolder, folderBusy, busy, width, resize, onClose }: {
	cwd: string; conversationId: string; active: boolean; path: string; request: string;
	entries: WikiEntry[]; directories: Record<string, WikiDirectory>; limited: boolean; changed: Set<string>;
	expanded: Set<string>; setExpanded: Dispatch<SetStateAction<Set<string>>>;
	showHidden: boolean; setShowHidden: Dispatch<SetStateAction<boolean>>;
	loadDirectory: (path: string, offset?: number) => void;
	onRefresh: () => void; onSearch: () => void; onOpen: (path: string) => void; onDelete: (entry: WikiEntry) => void;
	onOpenFolder: () => void; folderBusy: boolean; busy: boolean; width: number; resize: (width: number) => void; onClose?: () => void;
}) {
	const t = useT();
	const tree = useRef<HTMLDivElement>(null);
	const createRow = useRef<HTMLDivElement>(null);
	const [creating, setCreating] = useState<Creation | null>(null);
	const [cursor, setCursor] = useState(path);
	const [scroll, setScroll] = useState(0);
	const [rowHeight, setRowHeight] = useState(32);
	const [viewport, setViewport] = useState(800);
	const reveal = useRef<string>();
	const pendingFocus = useRef<string>();
	const rows = useMemo(() => {
		const list: Array<WikiEntry | null> = entries.filter(e => (showHidden || !wikiRestrictedPath(e.path))
			&& e.path.split("/").slice(0, -1).every((_, i, parts) => expanded.has(parts.slice(0, i + 1).join("/"))));
		if (creating) {
			const index = creating.parent ? list.findIndex(entry => entry?.path === creating.parent) : -1;
			if (index >= 0 || !creating.parent) list.splice(index + 1, 0, null);
		}
		return list;
	}, [entries, expanded, showHidden, creating]);
	const start = Math.max(0, Math.floor(scroll / rowHeight) - 10);
	const end = start + Math.ceil(viewport / rowHeight) + 21;
	const visible = rows.slice(start, end);
	const tabStop = visible.find(entry => entry?.path === cursor) ?? visible.find(entry => entry?.path === path) ?? rows[Math.floor(scroll / rowHeight)] ?? visible.find(Boolean);
	useLayoutEffect(() => {
		const element = tree.current!;
		const update = () => {
			setViewport(element.clientHeight);
			setRowHeight(parseInt(getComputedStyle(element).getPropertyValue("--wiki-row-height"), 10) || 32);
		};
		const observer = new ResizeObserver(update);
		observer.observe(element);
		update();
		return () => observer.disconnect();
	}, []);
	useEffect(() => setCreating(null), [active, conversationId]);
	useEffect(() => {
		if (!creating) return;
		const outside = (e: PointerEvent) => { if (!createRow.current?.contains(e.target as Node)) setCreating(null); };
		document.addEventListener("pointerdown", outside);
		return () => document.removeEventListener("pointerdown", outside);
	}, [creating]);
	const scrollToIndex = (index: number) => {
		const element = tree.current;
		if (!element || index < 0) return;
		const top = index * rowHeight, bottom = top + rowHeight + 8;
		if (top < element.scrollTop) element.scrollTop = top;
		else if (bottom > element.scrollTop + element.clientHeight) element.scrollTop = bottom - element.clientHeight;
		setScroll(element.scrollTop);
	};
	useLayoutEffect(() => {
		if (!active || !tree.current?.clientHeight) return;
		const target = request + ":" + path;
		if (reveal.current === target) return;
		const index = rows.findIndex(e => e?.path === path);
		if (index < 0) return;
		reveal.current = target;
		scrollToIndex(index);
		setCursor(path);
	}, [active, request, path, rows, rowHeight, viewport]);
	useLayoutEffect(() => {
		if (creating) scrollToIndex(rows.indexOf(null));
	}, [creating, rows]);
	useLayoutEffect(() => {
		if (!pendingFocus.current) return;
		const button = tree.current?.querySelector<HTMLButtonElement>('.wiki-tree-main[tabindex="0"]');
		if (button && button.title === pendingFocus.current) {
			pendingFocus.current = undefined;
			button.focus({ preventScroll: true });
		}
	});
	const expand = (folder: string, open: boolean) => {
		setExpanded(prev => { const next = new Set(prev); if (open) next.add(folder); else next.delete(folder); return next; });
		if (open) loadDirectory(folder);
	};
	const beginCreate = (kind: Creation["kind"], parent: string) => {
		if (parent) expand(parent, true);
		else scrollToIndex(0);
		setCreating({ kind, parent });
	};
	const move = (event: KeyboardEvent<HTMLButtonElement>, entry: WikiEntry, index: number) => {
		if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) {
			event.preventDefault();
			event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(".wiki-entry-menu")?.click();
			return;
		}
		const keys = ["Home", "End", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
		if (!keys.includes(event.key) || event.ctrlKey || event.metaKey || event.altKey) return;
		event.preventDefault();
		const folder = entry.kind === "directory";
		const open = expanded.has(entry.path);
		let next = index;
		switch (event.key) {
			case "Home": next = 0; break;
			case "End": next = rows.length - 1; break;
			case "ArrowUp": next--; break;
			case "ArrowDown": next++; break;
			case "ArrowRight":
				if (!folder) return;
				if (!open) { expand(entry.path, true); return; }
				if (rows[index + 1]?.path.startsWith(entry.path + "/")) next++;
				break;
			case "ArrowLeft":
				if (folder && open) { expand(entry.path, false); return; }
				next = rows.findIndex(row => row?.path === entry.path.split("/").slice(0, -1).join("/"));
				break;
		}
		const item = rows[next];
		if (!item || next === index) return;
		pendingFocus.current = item.path;
		setCursor(item.path);
		scrollToIndex(next);
	};
	const library = cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd;
	const changeLibrary = t(isKnowledgeLibraryWindow ? "knowledgeChangeFolder" : "wikiOpenFolder");
	const padding = (depth: number) => ({ paddingLeft: `min(${6 + depth * 16}px, 40%)` });
	return <aside className="wiki-sidebar open" aria-label={t("wikiFiles")}>
		{!onClose && <WikiResizeHandle side="sidebar" width={width} onResize={resize} />}
		<div className="wiki-library">
			<button className="file-search-trigger" aria-label={changeLibrary} title={`${changeLibrary} · ${cwd}`} disabled={folderBusy} onClick={onOpenFolder}>
				<FiFolder /><span>{library}</span><FiChevronDown />
			</button>
			{onClose && <button className="wiki-tree-close" aria-label={t("close")} onClick={onClose}><FiX /></button>}
		</div>
		<button className="wiki-search-trigger file-search-trigger" aria-label={t("wikiSearchAll")} onClick={onSearch}>
			<FiSearch /><span>{t("wikiSearchAll")}</span><kbd>{navigator.platform.includes("Mac") ? "⌘ P" : "Ctrl P"}</kbd>
		</button>
		<div className="wiki-tree-label">
			<span>{t("wikiFiles")}</span>
			<div className="wiki-tree-actions">
				<WikiCreateMenu disabled={busy} onChoose={kind => beginCreate(kind, "")} />
				{entries.some(e => wikiRestrictedPath(e.path)) && <button aria-label={t(showHidden ? "wikiHideHidden" : "wikiShowHidden")} title={t(showHidden ? "wikiHideHidden" : "wikiShowHidden")} aria-pressed={showHidden} onClick={() => setShowHidden(value => !value)}>{showHidden ? <FiEyeOff /> : <FiEye />}</button>}
				<button aria-label={t("wikiRefresh")} title={t("wikiRefresh")} onClick={onRefresh}><FiRefreshCw aria-hidden="true" /></button>
			</div>
		</div>
		<div ref={tree} className="wiki-tree" role={rows.length ? "tree" : undefined} aria-label={rows.length ? t("wikiFiles") : undefined} onScroll={e => setScroll(e.currentTarget.scrollTop)}>
			<div style={{ height: start * rowHeight }} />
			{visible.map((entry, i) => {
				if (!entry) return creating && <div key={`create:${creating.parent}:${creating.kind}`} ref={createRow} role="treeitem" aria-label={t("wikiNewEntry")} className="wiki-tree-row wiki-tree-create-row" style={padding(creating.parent ? creating.parent.split("/").length : 0)}>
					<CreateFileForm inline cwd={cwd} conversationId={conversationId} kind={creating.kind} parentPath={creating.parent} disabled={busy}
						onCancel={() => { setCreating(null); tree.current?.querySelector<HTMLElement>('.wiki-tree-main[tabindex="0"]')?.focus(); }}
						onCreated={target => {
							const { kind, parent } = creating;
							setCreating(null); onRefresh();
							if (kind === "directory") setExpanded(prev => new Set([...prev, parent, target].filter(Boolean)));
							else onOpen(target);
						}} />
				</div>;
				const level = entry.path.split("/").length;
				const folder = entry.kind === "directory", open = expanded.has(entry.path);
				const restricted = entry.symlink || wikiRestrictedPath(entry.path);
				return <div key={entry.path} role="treeitem" aria-level={level} aria-label={entry.name} aria-selected={entry.path === path} aria-expanded={folder ? open : undefined} className={`wiki-tree-row ${entry.path === path ? "selected" : ""}`} style={padding(level - 1)} title={entry.path}>
					<button className="wiki-tree-main" title={entry.path} tabIndex={entry === tabStop ? 0 : -1}
						aria-keyshortcuts={restricted ? undefined : "Shift+F10"} onKeyDown={e => move(e, entry, start + i)}
						onFocus={() => setCursor(entry.path)} onClick={() => folder ? expand(entry.path, !open) : onOpen(entry.path)}>
						<span className="tree-caret">{folder && (open ? <FiChevronDown /> : <FiChevronRight />)}</span>
						{folder ? <FiFolder className="tree-entry-icon tree-icon-folder" aria-hidden="true" /> : notebookPath(entry.path) ? <LuNotebookText className="tree-entry-icon tree-icon-notebook" aria-hidden="true" /> : <FiFile className={`tree-entry-icon tree-icon-${fileIconCategory(entry.name)}`} aria-hidden="true" />}
						<span className="file-name-text">{entry.name}</span>
						{!folder && restricted && <small className="wiki-preview-label">{t("wikiPreviewOnly")}</small>}
						{changed.has(entry.path) && <i className="wiki-unread" aria-label={t("wikiUnread")} />}
					</button>
					{!restricted && <WikiCreateMenu entry={entry} disabled={busy} onChoose={kind => beginCreate(kind, entry.path)} onDelete={() => onDelete(entry)} />}
				</div>;
			})}
			<div style={{ height: Math.max(0, rows.length - end) * rowHeight }} />
			{Object.values(directories).filter(d => d.nextOffset !== undefined && (limited || entries.some(e => e.symlink && d.path.startsWith(e.path))) && (!d.path || expanded.has(d.path))).map(d => <button role="treeitem" className="wiki-load-more" key={d.path} onClick={() => loadDirectory(d.path, d.nextOffset)}>{t("wikiLoadMore")} · {d.path || "/"}</button>)}
			{!rows.length && <p className="wiki-muted">{t("wikiNoFiles")}</p>}
		</div>
	</aside>;
}
