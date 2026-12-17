import { useEffect, useRef, useState } from "react";
import { FiMessageSquare, FiSearch, FiX } from "react-icons/fi";
import { useT } from "../i18n";
import type { WikiSearchResult, WikiSearchScope } from "../types";
import { wikiRequest } from "../wiki-api";
import { wikiRestrictedPath } from "../wiki-document";
import { LoadingIndicator } from "./LoadingIndicator";
import { WikiDialog } from "./WikiDialog";

type State = { status: "empty" | "loading" | "error" | "ready"; results: WikiSearchResult[]; limited?: boolean };

export function WikiSearch({ cwd, query, setQuery, onClose, onOpen, onAsk, busy }: {
	cwd: string; query: string; setQuery: (next: string) => void;
	onClose: () => void; onOpen: (hit: WikiSearchResult) => void;
	onAsk?: (hit: WikiSearchResult) => Promise<boolean>; busy: boolean;
}) {
	const t = useT();
	const [scope, setScope] = useState<WikiSearchScope>("all");
	const [cursor, setCursor] = useState(0), [retry, setRetry] = useState(0);
	const [state, setState] = useState<State>({ status: "empty", results: [] });
	const [notice, setNotice] = useState("");
	const list = useRef<HTMLDivElement>(null);
	const { results, status, limited } = state;
	useEffect(() => {
		setCursor(0); setNotice("");
		if (!query.trim()) { setState({ status: "empty", results: [] }); return; }
		const controller = new AbortController();
		setState({ status: "loading", results: [] });
		const timer = setTimeout(() => {
			void wikiRequest<{ results: WikiSearchResult[]; limited: boolean }>(cwd, "search", { query, scope }, controller.signal)
				.then(value => { if (!controller.signal.aborted) setState({ status: "ready", ...value }); })
				.catch(() => { if (!controller.signal.aborted) setState({ status: "error", results: [] }); });
		}, 200);
		return () => { clearTimeout(timer); controller.abort(); };
	}, [cwd, query, scope, retry]);
	useEffect(() => { list.current?.querySelector(".selected")?.scrollIntoView({ block: "nearest" }); }, [cursor, results]);
	const choose = async (hit: WikiSearchResult, ask: boolean) => {
		if (busy) return;
		if (!ask) { onOpen(hit); return; }
		if (!onAsk || wikiRestrictedPath(hit.path)) { setNotice(t("wikiSearchNoAttach")); return; }
		if (await onAsk(hit)) onClose(); else setNotice(t("wikiSearchUnsaved"));
	};
	const current = results[cursor];
	const labels = { all: t("wikiSearchEverywhere"), name: t("wikiSearchNames"), body: t("wikiSearchBody") };
	return <WikiDialog className="wiki-search-modal" label={t("wikiSearchAll")} onClose={onClose}>
		<div>
			<FiSearch aria-hidden="true" />
			<input autoFocus role="combobox" aria-label={t("wikiSearchAll")} aria-controls="wiki-results" aria-expanded
				aria-activedescendant={current && `wiki-result-${cursor}`} placeholder={t("wikiSearchHint")}
				value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => {
					if (e.nativeEvent.isComposing) return;
					if (e.key === "ArrowDown" || e.key === "ArrowUp") {
						e.preventDefault(); setCursor(i => Math.max(0, Math.min(results.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
					} else if (e.key === "Enter" && current) { e.preventDefault(); void choose(current, e.metaKey || e.ctrlKey); }
					else if ((e.metaKey || e.ctrlKey) && ["p", "k"].includes(e.key.toLowerCase())) { e.preventDefault(); onClose(); }
				}} />
			<button aria-label={t("close")} onClick={onClose}><FiX /></button>
		</div>
		<div className="wiki-search-scope" role="group" aria-label={t("wikiSearchScope")}>
			{(Object.keys(labels) as WikiSearchScope[]).map(key =>
				<button key={key} aria-pressed={scope === key} onClick={() => setScope(key)}>{labels[key]}</button>)}
		</div>
		{status === "error" && <div className="wiki-recovery" role="alert">{t("wikiSearchFailed")}<button onClick={() => setRetry(n => n + 1)}>{t("retry")}</button></div>}
		{notice && <p className="wiki-recovery" role="alert">{notice}</p>}
		{status === "loading" && <LoadingIndicator compact />}
		{status === "empty" && <p className="wiki-search-empty">{t("wikiSearchStart")}</p>}
		{status === "ready" && results.length === 0 && <p className="wiki-search-empty" role="status">
			{t(limited ? "wikiSearchIncomplete" : "wikiNoResults")}
		</p>}
		<div className="wiki-search-results" role="listbox" aria-label={t("wikiSearchAll")} id="wiki-results" ref={list}>
			{results.map((hit, i) => <button key={`${hit.path}:${i}`} id={`wiki-result-${i}`} role="option" tabIndex={-1}
				aria-selected={cursor === i} className={cursor === i ? "selected" : ""} onMouseMove={() => setCursor(i)}
				onClick={e => void choose(hit, e.metaKey || e.ctrlKey)}>
				<strong>{hit.path} {wikiRestrictedPath(hit.path) && <small>{t("wikiPreviewOnly")}</small>}
					{!hit.nameMatch && <small>{hit.page ? t("wikiPage", { page: hit.page }) : t("wikiSourceLine", { line: hit.line })}</small>}
				</strong>
				<span>{hit.snippet}</span>
			</button>)}
		</div>
		{limited && results.length > 0 && <p role="status" className="wiki-search-limited">
			{t(scope === "name" ? "wikiSearchNamesLimited" : "wikiSearchLimited")}
		</p>}
		<footer><span>{t("wikiSearchKeys")}</span>
			{current && onAsk && !wikiRestrictedPath(current.path) &&
				<button disabled={busy} onClick={() => void choose(current, true)}><FiMessageSquare />{t("wikiSearchNewDraft")}</button>}
		</footer>
	</WikiDialog>;
}
