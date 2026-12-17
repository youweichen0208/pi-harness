import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FiList, FiSearch, FiX, FiChevronDown, FiChevronRight, FiExternalLink } from "react-icons/fi";
import { parseUnifiedDiff, type ChangedFile } from "../changes";
import { useChanges, type ChangesScope } from "../changes-context";
import type { ServerMessage, ScmBranchEntry } from "../types";
import { useT } from "../i18n";
import { ChangeDiff } from "./ChangeDiff";
import { FileName, openToolFile } from "./ChatFile";
import { ChangeCounts } from "./ChangeSummaryCard";
import { ReviewActions, type ReviewWorkspace } from "./ReviewActions";

let diffRequestId = -1000000;
let logRequestId = 0;
const emptyFiles: ChangedFile[] = [];

export function ChangesPanel(props: ReviewWorkspace & {
	data: ServerMessage | null; notRepo: boolean; branch: string; defaultBase: string; branches: ScmBranchEntry[]; dirty: number;
}) {
	const { cwd, data, send, notRepo, branch, branches, defaultBase, dirty, ready, results } = props;
	const changes = useChanges()!, t = useT();
	const [result, setResult] = useState<{ key: string; source?: string; files: ChangedFile[]; error?: string; base?: string; omittedUntracked?: number; reducedContext?: boolean }>();
	const [search, setSearch] = useState(false), [query, setSearchText] = useState("");
	const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
	const [searchFolds, setSearchFolds] = useState<Record<string, boolean>>({});
	const beforeSearch = useRef<number | undefined>(undefined);
	const [expandedGaps, setExpandedGaps] = useState<Set<string>>(new Set());
	const request = useRef(0), body = useRef<HTMLDivElement>(null), searchInput = useRef<HTMLInputElement>(null);
	const panel = useRef<HTMLElement>(null), opener = useRef<HTMLElement | null>(null);
	const scope = notRepo ? "turn" : changes.scope;
	const [historyRequest, setHistoryRequest] = useState(0);
	const [chosen, setChosen] = useState("");
	const history = results.history?.reqId === historyRequest && results.history.cwd === cwd ? results.history : undefined;
	const commit = history?.history?.find(item => item.hash === chosen) ?? history?.history?.[0];
	const hash = commit?.hash;
	const key = `${cwd}\0${scope}\0${scope === "turn" ? changes.turn?.id : scope === "history" ? hash : changes.base}`;
	useEffect(() => {
		if (!changes.open || scope !== "history" || !ready) return;
		const reqId = ++logRequestId;
		if (send({ type: "scm_history", reqId })) setHistoryRequest(reqId);
	}, [changes.open, scope, cwd, dirty, ready, send]);
	useEffect(() => {
		if (!changes.open || scope === "turn" || !ready) return;
		if (scope === "history") {
			if (hash) {
				const reqId = ++logRequestId;
				if (send({ type: "scm_commit", reqId, hash })) request.current = reqId;
			}
			return () => { request.current = 0; };
		}
		const refresh = () => {
			const reqId = --diffRequestId;
			if (send({ type: "scm_diff", reqId, scope, base: scope === "branch" && changes.base || undefined })) request.current = reqId;
		};
		refresh();
		const timer = setInterval(() => { if (!document.hidden) refresh(); }, 30000);
		return () => { clearInterval(timer); request.current = 0; };
	}, [changes.open, scope, changes.base, cwd, dirty, ready, send, hash]);
	const response = scope === "history" ? results.commit : data;
	useEffect(() => {
		if (response?.type !== "scm_data" || response.reqId !== request.current || response.cwd !== cwd) return;
		if (response.kind !== "diff" && response.kind !== "commit") return;
		setResult(previous => ({
			key, source: response.text, error: response.error, base: response.base,
			omittedUntracked: response.omittedUntracked, reducedContext: response.reducedContext,
			files: !response.ok ? emptyFiles : previous?.key === key && previous.source === response.text
				? previous.files : parseUnifiedDiff(response.text ?? ""),
		}));
	}, [response, key, cwd]);
	const files = scope === "turn" ? changes.files : result?.key === key ? result.files : emptyFiles;
	const loading = scope !== "turn" && (scope === "history" && !hash ? !history : result?.key !== key);
	const counts = useMemo(() => files.filter(file => file.counted), [files]);
	const expandGap = useCallback((id: string) => setExpandedGaps(previous => new Set([...previous, id])), []);
	const status = results.status?.cwd === cwd ? results.status : undefined;
	const needle = query.trim().toLowerCase();
	const { filtered, hits } = useMemo(() => {
		const hits = new Set<string>();
		if (!needle) return { filtered: files, hits };
		const filtered = files.filter(file => {
			if (file.lines.some(line => line.text.toLowerCase().includes(needle))) hits.add(file.path);
			return hits.has(file.path) || file.path.toLowerCase().includes(needle) || file.oldPath?.toLowerCase().includes(needle);
		});
		return { filtered, hits };
	}, [files, needle]);
	const largeFiles = useMemo(() => new Set(files.filter(largeDiff).map(file => file.path)), [files]);
	// Searching temporarily reveals even large, manually folded diffs. Keep the
	// reader's normal folds and scroll position intact when the search ends.
	const setQuery = (value: string) => {
		if (!needle && value.trim()) beforeSearch.current = body.current?.scrollTop;
		setSearchText(value);
		setSearchFolds({});
	};
	const setFolds = (updates: Record<string, boolean>) => {
		// Explicit user toggles persist. Only automatic reveals are temporary.
		setCollapsed(previous => ({ ...previous, ...updates }));
		if (needle) setSearchFolds(previous => ({ ...previous, ...updates }));
	};
	const isCollapsed = (file: ChangedFile) => {
		if (needle && Object.hasOwn(searchFolds, file.path)) return searchFolds[file.path];
		if (hits.has(file.path)) return false;
		return Object.hasOwn(collapsed, file.path) ? collapsed[file.path] : largeFiles.has(file.path);
	};
	useLayoutEffect(() => {
		const list = body.current;
		if (!list) return;
		if (needle) {
			const first = list.querySelector<HTMLElement>(".search-match");
			if (first) first.scrollIntoView({ block: "center" });
			else list.scrollTop = 0;
		} else if (beforeSearch.current !== undefined) {
			list.scrollTop = beforeSearch.current;
			beforeSearch.current = undefined;
		}
	}, [needle]);
	const collapse = filtered.some(file => !isCollapsed(file));
	const closeSearch = () => { setSearch(false); setQuery(""); panel.current?.focus(); };
	const closePanel = () => {
		changes.set({ open: false });
		if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
	};
	const focusFile = (path: string) => {
		changes.set({ selected: path }); setFolds({ [path]: false });
		requestAnimationFrame(() => Array.from(body.current?.querySelectorAll<HTMLElement>("[data-change-file]") ?? []).find(element => element.dataset.changeFile === path)?.scrollIntoView({ block: "start" }));
	};
	useEffect(() => {
		setCollapsed({});
		setSearchFolds({});
		beforeSearch.current = undefined;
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
		if (target.closest(".dropdown:has(.dd-menu),dialog")) return;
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
			{!notRepo && <label className="review-scope">
				<select aria-label={t("reviewScope")} value={scope} onChange={event => {
					changes.set({ scope: event.target.value as ChangesScope, selected: "" }); setQuery("");
				}}>
					<option value="work">{t("changesWork")}</option>
					<option value="branch">{t("changesBranch")}</option>
					<option value="turn">{t("changesTurn")}</option>
					<option value="history">{t("reviewHistory")}</option>
				</select>
				<FiChevronDown />
			</label>}
			<div className="review-totals">
				{scope === "turn" ? !changes.turn?.omitted && <ChangeCounts files={files} /> :
					<><ChangeCounts files={counts} />{counts.length !== files.length && <span title={t("reviewPartial")} aria-label={t("reviewPartial")}>*</span>}</>}
			</div>
			<ReviewActions workspace={props} notRepo={notRepo} showCommit={scope === "work"}
				comparisonBase={scope === "branch" ? changes.base || result?.base || defaultBase : undefined}
				clean={!loading && !files.length && status?.files?.length === 0 && !result?.error}
				canFold={!!filtered.length} collapse={collapse} toggleFiles={() => setFolds(Object.fromEntries(filtered.map(file => [file.path, collapse])))} />
			<button title={t("changesSearch")} aria-label={t("changesSearch")} aria-expanded={search} onClick={() => search ? closeSearch() : setSearch(true)}><FiSearch /></button>
			<button title={t("changesList")} aria-label={t("changesList")} aria-pressed={changes.list} onClick={() => changes.set({ list: !changes.list })}><FiList /></button>
			<button title={`${t("close")} (⌘D)`} aria-label={t("close")} onClick={closePanel}><FiX /></button>
		</header>
		{scope === "turn" && <label className="changes-turn">
			<span>{t("reviewTurn")}</span>
			<select aria-label={t("reviewTurn")} title={changes.turn?.title} value={changes.turn?.id ?? ""}
				onChange={event => changes.set({ turnId: event.target.value, selected: "" })}>
				{changes.turns.map((turn, index) => (turn.files.length || turn.omitted || turn === changes.turns.at(-1))
					? <option key={turn.id} value={turn.id}>{index + 1} · {turn.title || t("changesTurn")}</option> : null)}
			</select>
		</label>}
		{scope === "branch" && <label className="changes-branch">
			<select aria-label={t("changesBase")} value={changes.base || (result?.key === key && result.base) || defaultBase || ""} onChange={event => changes.set({ base: event.target.value })}>
				<option value="">{t("changesBase")}</option>
				{[...new Set([...branches.map(item => item.name), defaultBase, result?.base])].filter(Boolean).map(name => <option key={name}>{name}</option>)}
			</select><span>→</span><code title={branch}>{branch}</code>
		</label>}
		{scope === "history" && commit && <label className="changes-history">
			<select aria-label={t("reviewPickCommit")} value={commit.hash} onChange={event => setChosen(event.target.value)}>
				{history?.history?.map(item => <option key={item.hash} value={item.hash}>{item.graph} {item.shortHash} · {item.subject} · {item.author}</option>)}
			</select>
			<span>{commit.author} · {commit.date}</span>
		</label>}
		{search && <div className="changes-search">
			<FiSearch /><input ref={searchInput} value={query} placeholder={t("changesSearch")} aria-label={t("changesSearch")} onChange={event => setQuery(event.target.value)} />
			<span>{filtered.length} / {files.length}</span>
			{query && <button type="button" aria-label={t("scmClearSearch")} onClick={() => { setQuery(""); searchInput.current?.focus(); }}><FiX /></button>}
		</div>}
		<div className="changes-content">
			{changes.list && <nav className="changes-files" aria-label={t("changesList")}>
				<header>
					{t("changesFiles", { n: files.length })}
					{!(scope === "turn" && changes.turn?.omitted) && <ChangeCounts files={files} />}
				</header>
				{filtered.map(file => <button key={`${file.path}:${file.op}`} className={changes.selected === file.path ? "selected" : ""}
					title={file.path} onClick={() => focusFile(file.path)}>
					<code>{file.path.split("/").at(-1)}</code>
					<span>
						<span className="change-directory">{file.path.split("/").slice(0, -1).join("/") || "."}</span>
						<ChangeCounts files={[file]} />
					</span>
				</button>)}
			</nav>}
			<div className="changes-diffs" ref={body} onScroll={() => {
				const top = body.current!.getBoundingClientRect().top;
				const elements = Array.from(body.current!.querySelectorAll<HTMLElement>("[data-change-file]"));
				const selected = elements.find(element => element.getBoundingClientRect().bottom > top + 40)?.dataset.changeFile;
				if (selected && selected !== changes.selected) changes.set({ selected });
			}}>
				{scope === "turn" && !!changes.turn?.omitted && <p className="changes-note" role="status">{t("changesOmitted", { n: changes.turn.omitted })}</p>}
				{!loading && result?.key === key && scope !== "turn" && (result.reducedContext || result.omittedUntracked) ?
					<p className="changes-note" role="status">{[
						result.reducedContext ? t("changesReducedContext") : "",
						result.omittedUntracked ? t("changesOmittedUntracked", { n: result.omittedUntracked }) : "",
					].filter(Boolean).join(" ")}</p> : null}
				{scope === "history" && history && !commit ? <p className="changes-empty">{history.error || t("scmNoHistory")}</p>
					: loading ? <p className="changes-empty">{t("changesLoading")}</p>
					: result?.key === key && result.error && scope !== "turn" ? <p className="changes-empty" role="alert">{result.error}</p>
					: !filtered.length && <p className="changes-empty">{needle ? t("scmNoMatchingFiles") : t("changesEmpty")}</p>}
				{filtered.map((file, index) => <DiffFile key={`${file.path}:${file.op}`}
					file={file} deferSyntax={index >= 3} selected={changes.selected === file.path} collapsed={isCollapsed(file)}
					gaps={expandedGaps} expandGap={expandGap} query={query}
					toggle={() => {
						changes.set({ selected: file.path });
						setFolds({ [file.path]: !isCollapsed(file) });
					}} />)}
			</div>
		</div>
	</aside>;
}

function largeDiff(file: ChangedFile) {
	let changed = 0;
	for (const line of file.lines) if (line.marker !== " " && ++changed > 400) return true;
	return false;
}

function DiffFile({ file, selected, collapsed, toggle, gaps, expandGap, query, deferSyntax }: { file: ChangedFile; deferSyntax: boolean; selected: boolean; collapsed: boolean; toggle: () => void; gaps: Set<string>; expandGap: (id: string) => void; query: string }) {
	const t = useT();
	const changes = useChanges();
	const changesClose = () => changes?.set({ open: false });

	return <section className={`changes-file ${selected ? "selected" : ""}`} data-change-file={file.path}>
		<header className="changes-file-head">
			<button type="button" aria-expanded={!collapsed} onClick={toggle}>
				<FileName file={file} />
				<ChangeCounts files={[file]} />
				{file.op === "delete" && <span>{t("reviewDeleted")}</span>}
				{collapsed ? <FiChevronRight /> : <FiChevronDown />}
			</button>
			{file.op !== "delete" && <button className="changes-open-file" title={t("changeOpen")} aria-label={t("changeOpen")} onClick={() => {
				const firstChanged = file.lines.find(line => line.marker !== " ");
				changesClose();
				openToolFile(file.path, file.firstChangedLine ?? firstChanged?.newLine ?? firstChanged?.oldLine);
			}}><FiExternalLink aria-hidden="true" /></button>}
		</header>
		{collapsed && largeDiff(file) && <button className="changes-gap" onClick={toggle}>{t("changesLarge")}</button>}
		{!collapsed && <ChangeDiff file={file} deferSyntax={deferSyntax} gaps={gaps} expandGap={expandGap} query={query} />}
	</section>;
}
