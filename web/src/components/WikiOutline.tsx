import { useEffect, useMemo, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { FiChevronDown, FiChevronRight, FiList, FiX } from "react-icons/fi";
import { LuTableOfContents } from "react-icons/lu";
import { useT } from "../i18n";
import type { useWikiLayout } from "../wiki-reading-outline";
import { WikiDialog } from "./WikiDialog";

/** The Wiki window and file dialog share the same inline outline and narrow drawer. */
export function useDocumentOutline({ layout, scope, path, resumeReading, loading }: {
	layout: ReturnType<typeof useWikiLayout>; scope: RefObject<HTMLDivElement>;
	path?: string; resumeReading: () => void; loading?: boolean;
}) {
	const t = useT();
	const inline = layout.outlineInline;
	const open = inline ? layout.outlineEnabled : layout.drawer === "outline";
	const close = () => layout.setDrawer(null);
	const label = t("wikiOutlineTitle");
	const panel = <aside className="wiki-outline-aside" hidden={!open} aria-label={label}>
		<div id="wiki-panel-outline" className="wiki-outline-panel">
			<WikiOutline key={path} scope={scope} onNavigate={close} onClose={inline ? undefined : close} />
		</div>
	</aside>;
	return {
		toggle: <button type="button" className="wiki-outline-toggle" aria-label={label} title={label} disabled={loading}
			aria-expanded={open} aria-controls={open ? "wiki-panel-outline" : undefined}
			onClick={() => { resumeReading(); layout.toggleOutline(); }}><LuTableOfContents /></button>,
		inline: inline ? panel : null,
		drawer: !inline && open && <WikiDialog label={label} className="wiki-panel-drawer wiki-outline-drawer" onClose={close}>{panel}</WikiDialog>,
	};
}

type Heading = { element: HTMLElement; text: string; level: number };
type OutlineNode = Heading & { children: OutlineNode[] };

/** Keep live element references: duplicate titles must navigate to different headings. */
export function WikiOutline({ scope, onNavigate, onClose }: { scope: RefObject<HTMLDivElement>; onNavigate: () => void; onClose?: () => void }) {
	const t = useT();
	const [headings, setHeadings] = useState<Heading[]>([]);
	const [collapsed, setCollapsed] = useState<Set<HTMLElement>>(() => new Set());
	const outline = useRef<HTMLElement>(null);
	const [active, setActive] = useState<HTMLElement | null>(null);
	useEffect(() => {
		const root = scope.current;
		if (!root) return;
		const refresh = () => {
			const next = [...root.querySelectorAll<HTMLElement>(".wiki-document-heading h1, .wiki-prose h1, .wiki-prose h2, .wiki-prose h3, .wiki-prose h4, .wiki-prose h5, .wiki-prose h6")]
				.filter(element => !element.closest("[hidden], .is-source, [data-rich-toc], [data-rich-ui], blockquote, li, table") && element.textContent?.trim())
				.map(element => ({ element, text: element.textContent!.trim(), level: element.closest(".wiki-document-heading") ? 0 : Number(element.tagName[1]) }));
			setHeadings(previous => previous.length === next.length && previous.every((entry, index) => entry.element === next[index].element && entry.text === next[index].text && entry.level === next[index].level) ? previous : next);
			setCollapsed(previous => {
				const retained = new Set([...previous].filter(element => next.some(entry => entry.element === element)));
				return retained.size === previous.size ? previous : retained;
			});
		};
		const selector = "h1,h2,h3,h4,h5,h6";
		const containsHeading = (node: Node) => node instanceof Element && (node.matches(selector) || node.querySelector(selector));
		let frame = 0;
		const observer = new MutationObserver(records => {
			if (frame) return;
			if (records.some(record => (record.target instanceof Element ? record.target : record.target.parentElement)?.closest(selector)
				|| [...record.addedNodes, ...record.removedNodes].some(containsHeading))) {
				frame = requestAnimationFrame(() => { frame = 0; refresh(); });
			}
		});
		observer.observe(root, { subtree: true, childList: true, characterData: true });
		refresh();
		return () => { observer.disconnect(); cancelAnimationFrame(frame); };
	}, [scope]);
	const tree = useMemo(() => {
		const roots: OutlineNode[] = [], stack: OutlineNode[] = [];
		for (const heading of headings) {
			const node: OutlineNode = { ...heading, children: [] };
			while (stack.length && stack.at(-1)!.level >= node.level) stack.pop();
			(stack.at(-1)?.children ?? roots).push(node);
			stack.push(node);
		}
		return roots;
	}, [headings]);
	useEffect(() => {
		const root = scope.current, scroll = headings[0]?.element.closest<HTMLElement>(".wiki-scroll");
		if (!root || !scroll) { setActive(null); return; }
		let frame = 0;
		const update = () => {
			frame = 0;
			const top = scroll.getBoundingClientRect().top + 48;
			let current = headings[0]?.element ?? null;
			let low = 0, high = headings.length;
			while (low < high) {
				const middle = (low + high) >>> 1;
				if (headings[middle].element.getBoundingClientRect().top > top) high = middle;
				else low = middle + 1;
			}
			if (low) current = headings[low - 1].element;
			if (scroll.scrollHeight > scroll.clientHeight + 1 && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 2) current = headings.at(-1)?.element ?? current;
			setActive(current);
		};
		const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
		const resize = new ResizeObserver(schedule);
		resize.observe(scroll);
		const document = scroll.querySelector(".wiki-document");
		if (document) resize.observe(document);
		scroll.addEventListener("scroll", schedule, { passive: true });
		update();
		return () => { cancelAnimationFrame(frame); resize.disconnect(); scroll.removeEventListener("scroll", schedule); };
	}, [scope, headings]);
	const branches: HTMLElement[] = [];
	let visibleActive = active;
	const visit = (nodes: OutlineNode[], hiddenBy: HTMLElement | null = null) => {
		for (const node of nodes) {
			if (node.children.length) branches.push(node.element);
			if (node.element === active && hiddenBy) visibleActive = hiddenBy;
			visit(node.children, hiddenBy ?? (collapsed.has(node.element) ? node.element : null));
		}
	};
	visit(tree);
	useLayoutEffect(() => {
		const panel = outline.current?.parentElement;
		const link = panel?.querySelector<HTMLElement>(".wiki-outline-link[aria-current]");
		if (!panel || !link) return;
		const bounds = panel.getBoundingClientRect(), row = link.getBoundingClientRect();
		const top = bounds.top + (outline.current?.querySelector(".wiki-outline-tools")?.clientHeight ?? 0);
		if (row.top < top) panel.scrollTop += row.top - top;
		else if (row.bottom > bounds.bottom) panel.scrollTop += row.bottom - bounds.bottom;
	}, [visibleActive, collapsed, headings]);
	const allCollapsed = branches.length > 0 && branches.every(element => collapsed.has(element));
	const render = (nodes: OutlineNode[]) => <ul>{nodes.map((node, index) => {
		const closed = collapsed.has(node.element);
		return <li key={index}>
			<div className={`wiki-outline-row ${visibleActive === node.element ? "active" : ""}`}>
				{node.children.length ? <button className="wiki-outline-fold" aria-label={`${t(closed ? "wikiOutlineExpand" : "wikiOutlineCollapse")} ${node.text}`} aria-expanded={!closed} onClick={() => setCollapsed(previous => {
					const next = new Set(previous); if (closed) next.delete(node.element); else next.add(node.element); return next;
				})}>{closed ? <FiChevronRight /> : <FiChevronDown />}</button> : <span className="wiki-outline-spacer" />}
				<button className="wiki-outline-link" title={node.text} aria-current={visibleActive === node.element ? "location" : undefined} onClick={() => {
					if (!node.element.isConnected) return;
					node.element.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
					onNavigate();
				}}>{node.text}</button>
			</div>
			{node.children.length > 0 && !closed && render(node.children)}
		</li>;
	})}</ul>;
	return <nav ref={outline} className="wiki-outline" aria-label={t("wikiOutlineTitle")}>
		<div className="wiki-outline-tools">
			<strong>{t("wikiOutlineTitle")}</strong>
			<button title={t(allCollapsed ? "wikiOutlineExpandAll" : "wikiOutlineCollapseAll")} aria-label={t(allCollapsed ? "wikiOutlineExpandAll" : "wikiOutlineCollapseAll")} disabled={!branches.length} onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(branches))}><FiList /></button>
			{onClose && <button className="wiki-outline-close" aria-label={t("close")} onClick={onClose}><FiX /></button>}
		</div>
		{headings.length ? render(tree) : <p>{t("wikiOutlineEmpty")}</p>}
	</nav>;
}
