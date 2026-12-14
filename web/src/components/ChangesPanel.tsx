import { useEffect, useMemo, useRef, useState } from "react";
import { FiList, FiSearch, FiChevronsDown, FiX, FiChevronDown, FiChevronRight, FiExternalLink } from "react-icons/fi";
import { parseUnifiedDiff, type ChangedFile } from "../changes";
import { useChanges, type ChangesScope } from "../changes-context";
import type { ClientMessage, ServerMessage, ScmBranchEntry } from "../types";
import { useT } from "../i18n";
import { ChangeDiff } from "./ChangeDiff";
import { FileName, openToolFile } from "./ChatFile";
import { ChangeCounts } from "./ChangeSummaryCard";

let diffRequestId = -1000000;
export function ChangesPanel({ cwd, data, send, notRepo, branch, branches, defaultBase, dirty, ready }: { cwd: string; data: ServerMessage | null; send: (message: ClientMessage) => boolean; notRepo: boolean; branch: string; defaultBase: string; branches: ScmBranchEntry[]; dirty: number; ready: boolean }) {
	const changes = useChanges()!, t = useT();
	const [result, setResult] = useState<{ key: string; files: ChangedFile[]; error?: string; base?: string; omittedUntracked?: number; reducedContext?: boolean }>();
	const [search, setSearch] = useState(false), [query, setQuery] = useState("");
	const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
	const [expandedGaps, setExpandedGaps] = useState<Set<string>>(new Set());
	const request = useRef(0), body = useRef<HTMLDivElement>(null), searchInput = useRef<HTMLInputElement>(null);
	const panel = useRef<HTMLElement>(null), opener = useRef<HTMLElement | null>(null);
	const scope = notRepo ? "turn" : changes.scope;
	const key = `${cwd}\0${scope}\0${scope === "turn" ? changes.turn?.id : changes.base}`;
	useEffect(() => {
		if (!changes.open || scope === "turn" || !ready) return;
		const refresh = () => { const id = --diffRequestId; if (send({ type: "scm_diff", reqId: id, scope, base: changes.base || undefined })) request.current = id; };
		refresh(); const timer = setInterval(refresh, 30000);
		return () => { clearInterval(timer); request.current = 0; };
	}, [changes.open, scope, changes.base, cwd, dirty, ready, send]);
	useEffect(() => {
		if (data?.type !== "scm_data" || data.kind !== "diff" || data.reqId !== request.current || data.cwd !== cwd) return;
		setResult({ key, files: data.ok ? parseUnifiedDiff(data.text ?? "") : [], error: data.error, base: data.base, omittedUntracked: data.omittedUntracked, reducedContext: data.reducedContext });
	}, [data, key, cwd]);
	const files = scope === "turn" ? changes.files : result?.key === key ? result.files : [];
	const loading = scope !== "turn" && result?.key !== key;
	const filtered = useMemo(() => {
		const needle = query.trim().toLowerCase();
		return needle ? files.filter(file => file.path.toLowerCase().includes(needle) || file.oldPath?.toLowerCase().includes(needle) ||
			file.lines.some(line => line.text.toLowerCase().includes(needle))) : files;
	}, [files, query]);
	const isCollapsed = (file: ChangedFile) => Object.hasOwn(collapsed, file.path) ? collapsed[file.path] : largeDiff(file);
	const closeSearch = () => { setSearch(false); setQuery(""); panel.current?.focus(); };
	const closePanel = () => {
		changes.set({ open: false });
		if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
	};
	const focusFile = (path: string) => {
		changes.set({ selected: path }); setCollapsed(previous => ({ ...previous, [path]: false }));
		requestAnimationFrame(() => Array.from(body.current?.querySelectorAll<HTMLElement>("[data-change-file]") ?? []).find(element => element.dataset.changeFile === path)?.scrollIntoView({ block: "start" }));
	};
	useEffect(() => {
		setCollapsed({});
		setExpandedGaps(new Set());
		if (body.current) body.current.scrollTop = 0;
	}, [key]);
	useEffect(() => {
		if (!changes.open) return;
		setQuery("");
		if (changes.selected) focusFile(changes.selected);
		else if (changes.focusRequest > 0 && files[0]) {
			if (body.current) body.current.scrollTop = 0;
			changes.set({ selected: files[0].path });
		}
		// Explicit summary-card navigation, not scroll selection.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [changes.focusRequest, changes.open]);
	useEffect(() => {
		if (!changes.open) { setSearch(false); return; }
		opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		// The container query switches between a dock and a drawer after
		// the surrounding workspace has collapsed its navigation.
		const frame = requestAnimationFrame(() => {
			const el = panel.current;
			if (el && getComputedStyle(el).position === "absolute" && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
		});
		return () => cancelAnimationFrame(frame);
	}, [changes.open]);
	useEffect(() => { if (search) searchInput.current?.focus(); }, [search]);
	if (!changes.open) return null;
	return <aside ref={panel} className="changes-panel" aria-label={t("changesTitle")} tabIndex={0} onKeyDown={event => {
		const target = event.target as HTMLElement;
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
			event.preventDefault(); event.stopPropagation(); setSearch(true); searchInput.current?.select();
		} else if (event.key === "Escape") {
			event.preventDefault(); event.stopPropagation();
			if (search) closeSearch();
			else if (getComputedStyle(event.currentTarget).position === "absolute") closePanel();
			else document.querySelector<HTMLTextAreaElement>(".inputbox textarea")?.focus();
		}
		else if (!target.closest("input,textarea,select") && !event.metaKey && !event.ctrlKey && ["j", "k"].includes(event.key.toLowerCase())) {
			event.preventDefault(); const rows = Array.from(body.current?.querySelectorAll<HTMLElement>("[data-change-hunk]") ?? []);
			if (!body.current || !rows.length) return;
			// scrollIntoView includes both the sticky header clearance and the
			// hunk's margin. Skip the row already aligned there, within rounding.
			const top = body.current.getBoundingClientRect().top
				+ (parseFloat(getComputedStyle(body.current).scrollPaddingTop) || 0)
				+ (parseFloat(getComputedStyle(rows[0]).scrollMarginTop) || 0);
			const forward = event.key.toLowerCase() === "j";
			const candidates = forward ? rows : rows.reverse();
			const next = candidates.find(row => forward ? row.getBoundingClientRect().top > top + 1 : row.getBoundingClientRect().top < top - 1);
			next?.scrollIntoView({ block: "start" });
		}
	}}>
		<header className="changes-toolbar">
			<button title={t("changesList")} aria-label={t("changesList")} aria-pressed={changes.list} onClick={() => changes.set({ list: !changes.list })}><FiList /></button>
			{scope === "turn" && <label className="changes-turn">
				<span>{t("reviewTurn")}</span>
				<select aria-label={t("reviewTurn")} title={changes.turn?.title} value={changes.turn?.id ?? ""}
					onChange={event => changes.set({ turnId: event.target.value, selected: "" })}>
					{changes.turns.map((turn, index) => (turn.files.length || turn.omitted || turn === changes.turns.at(-1))
						? <option key={turn.id} value={turn.id}>{index + 1} · {turn.title || t("changesTurn")}</option> : null)}
				</select>
			</label>}
			{scope !== "turn" && <label className="changes-branch"><select aria-label={t("changesBase")} value={changes.base || result?.base || defaultBase || ""} onChange={event => changes.set({ base: event.target.value })}><option value="">{t("changesBase")}</option>{[...new Set([...branches.map(item => item.name), ...(result?.base ? [result.base] : [])])].map(name => <option key={name}>{name}</option>)}</select><span>→</span><code title={branch}>{branch}</code></label>}
			{!notRepo && <div className="changes-scopes">{(["turn", "branch", "work"] as ChangesScope[]).map(value => <button key={value} aria-pressed={scope === value} onClick={() => { changes.set({ scope: value, selected: "" }); }}>{t(value === "turn" ? "changesTurn" : value === "branch" ? "changesBranch" : "changesWork")}</button>)}</div>}
			<button title={t("changesSearch")} aria-label={t("changesSearch")} aria-expanded={search} onClick={() => search ? closeSearch() : setSearch(true)}><FiSearch /></button>
			<button title={t("changesExpand")} aria-label={t("changesExpand")} onClick={() => { const close = files.some(file => !isCollapsed(file)); setCollapsed(Object.fromEntries(files.map(file => [file.path, close]))); }}><FiChevronsDown /></button>
			<button title={`${t("close")} (⌘D)`} aria-label={t("close")} onClick={closePanel}><FiX /></button>
		</header>
		{search && <div className="changes-search"><FiSearch /><input ref={searchInput} value={query} placeholder={t("changesSearch")} aria-label={t("changesSearch")} onChange={event => setQuery(event.target.value)} /><span>{filtered.length} / {files.length}</span></div>}
		<div className="changes-content">
			{changes.list && <nav className="changes-files" aria-label={t("changesList")}><header>{t("changesFiles", { n: files.length })}{!(scope === "turn" && changes.turn?.omitted) && <ChangeCounts files={files} />}</header>{filtered.map(file => <button key={file.path} className={changes.selected === file.path ? "selected" : ""} onClick={() => focusFile(file.path)}><code>{file.path.split("/").at(-1)}</code><span><span className="change-directory">{file.path.split("/").slice(0, -1).join("/") || "."}</span><ChangeCounts files={[file]} /></span></button>)}</nav>}
			<div className="changes-diffs" ref={body} onScroll={() => {
				const top = body.current!.getBoundingClientRect().top;
				const elements = Array.from(body.current!.querySelectorAll<HTMLElement>("[data-change-file]"));
				const selected = elements.find(element => element.getBoundingClientRect().bottom > top + 40)?.dataset.changeFile;
				if (selected && selected !== changes.selected) changes.set({ selected });
			}}>
				{scope === "turn" && !!changes.turn?.omitted && <p className="changes-note" role="status">{t("changesOmitted", { n: changes.turn.omitted })}</p>}
				{!loading && result?.key === key && scope !== "turn" && (result.reducedContext || result.omittedUntracked) ? <p className="changes-note" role="status">{[result.reducedContext ? t("changesReducedContext") : "", result.omittedUntracked ? t("changesOmittedUntracked", { n: result.omittedUntracked }) : ""].filter(Boolean).join(" ")}</p> : null}
				{loading ? <p className="changes-empty">{t("changesLoading")}</p> : result?.key === key && result.error && scope !== "turn" ? <p className="changes-empty" role="alert">{result.error}</p> : !filtered.length && <p className="changes-empty">{t("changesEmpty")}</p>}
				{filtered.map(file => <DiffFile key={file.path} file={file} selected={changes.selected === file.path} collapsed={isCollapsed(file)} toggle={() => { changes.set({ selected: file.path }); setCollapsed(previous => ({ ...previous, [file.path]: !isCollapsed(file) })); }} gaps={expandedGaps} expandGap={id => setExpandedGaps(previous => new Set([...previous, id]))} query={query} />)}
			</div>
		</div>
	</aside>;
}

function largeDiff(file: ChangedFile) {
	let changed = 0;
	for (const line of file.lines) if (line.marker !== " " && ++changed > 400) return true;
	return false;
}

function DiffFile({ file, selected, collapsed, toggle, gaps, expandGap, query }: { file: ChangedFile; selected: boolean; collapsed: boolean; toggle: () => void; gaps: Set<string>; expandGap: (id: string) => void; query: string }) {
	const t = useT();
	const changes = useChanges();
	const changesClose = () => changes?.set({ open: false });
	const firstChanged = file.lines.find(line => line.marker !== " ");
	return <section className={`changes-file ${selected ? "selected" : ""}`} data-change-file={file.path}>
		<header className="changes-file-head">
			<button type="button" aria-expanded={!collapsed} onClick={toggle}>
				<FileName file={file} />
				<ChangeCounts files={[file]} />
				{file.op === "delete" && <span>Deleted</span>}
				{collapsed ? <FiChevronRight /> : <FiChevronDown />}
			</button>
			{file.op !== "delete" && <button className="changes-open-file" title={t("changeOpen")} aria-label={t("changeOpen")} onClick={() => {
				changesClose();
				openToolFile(file.path, file.firstChangedLine ?? firstChanged?.newLine ?? firstChanged?.oldLine);
			}}><FiExternalLink aria-hidden="true" /></button>}
		</header>
		{collapsed && largeDiff(file) && <button className="changes-gap" onClick={toggle}>{t("changesLarge")}</button>}
		{!collapsed && <ChangeDiff file={file} gaps={gaps} expandGap={expandGap} query={query} />}
	</section>;
}
