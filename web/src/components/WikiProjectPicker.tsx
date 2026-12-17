import { useLayoutEffect, useRef, useState } from "react";
import { FiBookOpen, FiX } from "react-icons/fi";
import { WorkspaceBook } from "./WorkspaceBook";
import { ProjectBook } from "./ProjectBook";
import { useT } from "../i18n";
import { wikiRequest } from "../wiki-api";
import type { ProjectWorkspaceCatalog, WikiProjectReference } from "../types";

export function WikiProjectPicker({ cwd, conversationId, onSelect, onClose }: {
	cwd: string; conversationId: string; onSelect: (project: WikiProjectReference | null) => void; onClose: () => void;
}) {
	const t = useT(), dialog = useRef<HTMLDialogElement>(null);
	const [catalog, setCatalog] = useState<ProjectWorkspaceCatalog | null>(null);
	const [query, setQuery] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const lifetime = useRef<AbortController | null>(null);
	const close = () => { lifetime.current?.abort(); onClose(); };
	useLayoutEffect(() => {
		const controller = new AbortController();
		lifetime.current = controller;
		const element = dialog.current;
		const previous = element?.ownerDocument.activeElement as HTMLElement | null;
		element?.showModal();
		void wikiRequest<ProjectWorkspaceCatalog>(cwd, "chat-projects", {}, controller.signal)
			.then(result => { if (!controller.signal.aborted) setCatalog(result); })
			.catch(error => { if (!controller.signal.aborted) setError(error.message); });
		return () => { controller.abort(); element?.close(); previous?.focus(); };
	}, [cwd, conversationId]);
	const choose = async (workspaceId: string, path: string) => {
		const signal = lifetime.current?.signal;
		if (!signal || signal.aborted || busy) return;
		setBusy(true); setError("");
		try {
			const project = await wikiRequest<WikiProjectReference>(cwd, "chat-validate-project", { conversationId, workspaceId, path }, signal);
			if (!signal.aborted) { onSelect(project); close(); }
		} catch (error) {
			if (!signal.aborted) { setError((error as Error).message); setBusy(false); }
		}
	};
	const groups = catalog?.workspaces.map(group => ({ ...group, paths: group.paths.filter(path => `${group.name} ${path}`.toLowerCase().includes(query.toLowerCase())) })).filter(group => group.paths.length);
	return <dialog ref={dialog} className="wiki-assistant-sheet" onCancel={close} aria-label={t("wikiChooseProject")}>
		<header><h2>{t("wikiChooseProject")}</h2><button aria-label={t("close")} onClick={close}><FiX /></button></header>
		<p className="wiki-project-scope">{t("wikiProjectScope")}</p>
		<input autoFocus className="wiki-assistant-search" aria-label={t("wikiSearch")} placeholder={t("wikiSearch")} value={query} onChange={event => setQuery(event.target.value)} />
		<div className="wiki-project-list">
			<button className="wiki-sheet-row" disabled={busy} onClick={() => { onSelect(null); close(); }}><FiBookOpen /><span>{t("wikiDocumentOnly")}</span></button>
			{groups?.map(group => <section key={group.id}><h3><WorkspaceBook />{group.name}</h3>{group.paths.map(path => <button className="wiki-sheet-row" key={path} disabled={busy} onClick={() => void choose(group.id, path)}><ProjectBook /><span><strong>{path.split(/[\\/]/).filter(Boolean).at(-1) || path}</strong><small>{path}</small></span></button>)}</section>)}
			{!catalog && !error && <p>{t("loading")}</p>}
			{groups?.length === 0 && <p>{t("wikiNoProjects")}</p>}
		</div>
		{error && <p className="wiki-assistant-error" role="alert">{error}</p>}
	</dialog>;
}
