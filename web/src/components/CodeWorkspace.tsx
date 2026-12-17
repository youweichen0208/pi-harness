import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FiCode, FiMaximize2, FiMinimize2, FiSidebar, FiSliders, FiX } from "react-icons/fi";
import { fileIconCategory } from "../file-icon";
import { useT } from "../i18n";
import type { PreviewFile } from "./FilePreview";

const narrowWindow = "(max-width: 760px)";

export function CodeWorkspace({ file, navigation, children, search, onPick, onClose }: {
	file: PreviewFile; navigation: ReactNode; children: ReactNode; search: ReactNode;
	onPick: (path: string, name: string) => void; onClose: () => void;
}) {
	const t = useT();
	const treeId = useId();
	const dialog = useRef<HTMLDialogElement>(null);
	const treeToggle = useRef<HTMLButtonElement>(null);
	const documentPane = useRef<HTMLDivElement>(null);
	const [tabs, setTabs] = useState<PreviewFile[]>([file]);
	const [wide, setWide] = useState(false);
	const [narrow, setNarrow] = useState(() => matchMedia(narrowWindow).matches);
	const [sidebar, setSidebar] = useState(true);
	const [drawer, setDrawer] = useState(false);
	const tree = narrow ? drawer : sidebar;
	const maximizeLabel = t(wide ? "codeWorkspaceRestore" : "codeWorkspaceMaximize");
	useEffect(() => {
		const media = matchMedia(narrowWindow);
		const sync = () => { setNarrow(media.matches); setDrawer(false); };
		media.addEventListener("change", sync);
		return () => media.removeEventListener("change", sync);
	}, []);
	useEffect(() => {
		setTabs(previous => previous.some(item => item.path === file.path) ? previous : [...previous.slice(-7), file]);
		setDrawer(false);
	}, [file]);
	useLayoutEffect(() => {
		const opener = document.activeElement;
		const element = dialog.current!;
		element.showModal();
		return () => {
			element.close();
			if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
		};
	}, []);
	useLayoutEffect(() => {
		dialog.current?.querySelector(".code-workspace-tabs [aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
		if (tree) dialog.current?.querySelector(".code-workspace-tree [aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [file.path, tabs, tree, wide, narrow]);
	useLayoutEffect(() => {
		if (documentPane.current) documentPane.current.inert = drawer;
		if (!drawer) return;
		const panel = dialog.current?.querySelector(".code-workspace-tree");
		const target = panel?.querySelector<HTMLButtonElement>("[aria-current]") ?? panel?.querySelector<HTMLButtonElement>(".tree-search");
		target?.focus({ preventScroll: true });
	}, [drawer]);
	const closeDrawer = () => {
		setDrawer(false);
		treeToggle.current?.focus({ preventScroll: true });
	};
	return createPortal(<dialog ref={dialog} className={`code-workspace design-workspace ${wide ? "maximized" : ""} ${tree ? "tree-open" : ""}`}
		aria-label={t("codeWorkspaceTitle")} onCancel={event => {
			if (event.target !== event.currentTarget || event.defaultPrevented) return;
			event.preventDefault();
			if (search) return;
			const menu = event.currentTarget.querySelector<HTMLDetailsElement>(".fp-more[open]");
			if (menu) {
				menu.open = false;
				menu.querySelector("summary")?.focus({ preventScroll: true });
			} else if (drawer) closeDrawer();
			else onClose();
		}} onPointerDownCapture={event => {
			const menu = event.currentTarget.querySelector<HTMLDetailsElement>(".fp-more[open]");
			if (menu && !menu.contains(event.target as Node)) menu.open = false;
		}}>
		<div className="code-workspace-layout">
			{drawer && <div className="code-workspace-scrim" aria-hidden="true" onClick={closeDrawer} />}
			<aside id={treeId} aria-label={t("codeWorkspaceExplorer")} className="code-workspace-tree" onClick={event => {
				if (drawer && (event.target as Element).closest("button.file-name")) closeDrawer();
			}}>
				{navigation}
			</aside>
			<section className="code-workspace-main">
				<header className="code-workspace-tabs">
					<button ref={treeToggle} className="code-workspace-control" type="button" title={t("codeWorkspaceExplorer")} aria-label={t("codeWorkspaceExplorer")}
						aria-controls={treeId} aria-expanded={tree} onClick={() => narrow ? setDrawer(value => !value) : setSidebar(value => !value)}><FiSidebar /></button>
					<nav aria-label={t("codeWorkspaceFiles")}>{tabs.map(item => {
						const current = item.path === file.path;
						const Icon = fileIconCategory(item.name) === "config" ? FiSliders : FiCode;
						return <button type="button" key={item.path} title={item.path} aria-current={current ? "page" : undefined}
							onClick={() => { if (drawer) closeDrawer(); if (!current) onPick(item.path, item.name); }}>
							<Icon aria-hidden="true" /><span>{item.name}</span>
						</button>;
					})}</nav>
					<button className="code-workspace-control" type="button" aria-label={maximizeLabel} title={maximizeLabel} onClick={() => setWide(value => !value)}>{wide ? <FiMinimize2 /> : <FiMaximize2 />}</button>
					<button className="code-workspace-control" type="button" aria-label={t("close")} title={t("close")} onClick={() => { setDrawer(false); onClose(); }}><FiX /></button>
				</header>
				<div className="code-workspace-document" ref={documentPane}>{children}</div>
			</section>
		</div>{search}
	</dialog>, document.body);
}
