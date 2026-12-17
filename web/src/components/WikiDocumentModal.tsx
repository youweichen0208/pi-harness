import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FiBookOpen, FiMaximize2, FiMinimize2, FiMessageSquare, FiX } from "react-icons/fi";
import { fullscreenSettled } from "../desktop";
import { useT } from "../i18n";
import { useWikiAssistantFocus, useWikiLayout } from "../wiki-reading-outline";
import { useDocumentOutline } from "./WikiOutline";
import { WikiResizeHandle, useWikiPanelWidth } from "./WikiResizeHandle";

export const DocumentLayout = createContext<{
	header: HTMLDivElement | null;
	compact: boolean;
	outline: ReactNode;
	outlineToggle: ReactNode;
	setOutlineEnabled: (enabled: boolean) => void;
	zoom: ReturnType<typeof useWikiLayout>["zoom"];
	width: { focused: boolean; onToggle: () => void };
} | null>(null);

function documentViewport() {
	return window.innerWidth <= 480 ? "compact" : window.innerWidth <= 900 ? "overlay" : "docked";
}

/** The preview owns file actions and save state. The modal gives them a single toolbar. */
export function DocumentHeader({ children, reading }: { children: ReactNode; reading?: boolean }) {
	const layout = useContext(DocumentLayout);
	if (!layout) return children;
	return layout.header && createPortal(<>{children}{reading && layout.outlineToggle}</>, layout.header);
}

/** Native modal isolation; the original chat is docked in the right-hand host. */
export function WikiDocumentModal({ children, onClose, chatHost, chatOpen, onChatOpen, title }: {
	title?: string; children: ReactNode; onClose: () => void; chatHost: (host: HTMLDivElement | null) => void;
	chatOpen: boolean; onChatOpen: (open: boolean) => void;
}) {
	const t = useT();
	const dialog = useRef<HTMLDialogElement>(null);
	const scope = useRef<HTMLDivElement>(null);
	const panel = useRef<HTMLElement>(null);
	const chatToggle = useRef<HTMLButtonElement>(null);
	const [header, setHeader] = useState<HTMLDivElement | null>(null);
	const [maximized, setMaximized] = useState(false);
	const [chatWidth, resizeChat] = useWikiPanelWidth("chat");
	const layout = useWikiLayout(scope, chatOpen ? chatWidth : 0, "document");
	const showChat = chatOpen && !layout.focused;
	const [viewport, setViewport] = useState(documentViewport);
	const covered = viewport !== "docked" && showChat;
	useLayoutEffect(() => {
		const update = () => setViewport(documentViewport());
		window.addEventListener("resize", update);
		return () => window.removeEventListener("resize", update);
	}, []);
	useWikiAssistantFocus(panel, covered);
	const closeChat = () => { onChatOpen(false); chatToggle.current?.focus({ preventScroll: true }); };
	const toggleFocus = () => {
		// The toolbar preserves the editor selection on mousedown. A focused
		// chat input, however, must not handle keys after its panel is hidden.
		if (panel.current?.contains(document.activeElement)) {
			scope.current?.querySelector<HTMLButtonElement>(".wiki-width-toggle")?.focus({ preventScroll: true });
		}
		layout.setFocused(!layout.focused);
	};
	const outline = useDocumentOutline({ layout, scope, path: title, resumeReading: () => { if (covered) onChatOpen(false); } });
	// Screen fullscreen entered by this modal; a dialog cannot be the fullscreen element, so the page is.
	const ownsFullscreen = useRef(false);
	const fullscreenRequest = useRef<Promise<void>>(Promise.resolve());
	useEffect(() => {
		const sync = () => {
			if (document.fullscreenElement) return restack();
			if (!ownsFullscreen.current) return;
			ownsFullscreen.current = false;
			setMaximized(false);
		};
		document.addEventListener("fullscreenchange", sync);
		return () => {
			document.removeEventListener("fullscreenchange", sync);
			void exitOwnedFullscreen();
		};
	}, []);
	/** Leaving waits for the request and the desktop window animation; leaving mid-animation strands the page in fullscreen. */
	async function exitOwnedFullscreen() {
		if (!ownsFullscreen.current) return;
		ownsFullscreen.current = false;
		await fullscreenRequest.current;
		await fullscreenSettled();
		if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
	}
	async function toggleMaximized() {
		if (maximized) {
			setMaximized(false);
			return exitOwnedFullscreen();
		}
		setMaximized(true);
		if (document.fullscreenElement || !document.fullscreenEnabled) return;
		// Owned before it settles so an early restore still leaves; denied keeps the in-window maximize.
		ownsFullscreen.current = true;
		fullscreenRequest.current = document.documentElement.requestFullscreen().catch(() => { ownsFullscreen.current = false; });
		await fullscreenRequest.current;
	}
	/** The fullscreen page joins the top layer above the dialog (Electron paints it over, #89); reopening puts the dialog back on top. */
	function restack() {
		const element = dialog.current;
		if (!element?.open) return;
		const focused = document.activeElement, selection = getSelection(), ranges = selection && element.contains(selection.anchorNode) ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i)) : [];
		const scrolled = [...element.querySelectorAll<HTMLElement>("*")].filter(item => item.scrollTop || item.scrollLeft).map(item => [item, item.scrollTop, item.scrollLeft] as const);
		element.close();
		element.showModal();
		for (const [item, top, left] of scrolled) { item.scrollTop = top; item.scrollLeft = left; }
		if (focused instanceof HTMLElement && element.contains(focused)) focused.focus({ preventScroll: true });
		if (ranges.length) { selection!.removeAllRanges(); for (const range of ranges) selection!.addRange(range); }
	}
	useLayoutEffect(() => {
		const previous = document.activeElement;
		const element = dialog.current!;
		element.showModal();
		// A native listener also sees the stable chat portal moved into this dialog.
		const trap = (event: KeyboardEvent) => {
			if (event.key !== "Tab" || event.defaultPrevented || !(event.target instanceof Element) || event.target.closest("dialog") !== element) return;
			const scope = document.activeElement?.closest<HTMLElement>('[role="dialog"]') ?? element.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]') ?? element;
			const items = [...scope.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], summary, [tabindex="0"], [contenteditable="true"]')].filter(item => item.getClientRects().length && !item.closest("[hidden], [inert]") && !item.parentElement?.closest('[contenteditable="true"]') && item.getAttribute("tabindex") !== "-1");
			event.preventDefault();
			const index = items.indexOf(document.activeElement as HTMLElement);
			const next = index < 0 ? (event.shiftKey ? items.length - 1 : 0) : (index + (event.shiftKey ? -1 : 1) + items.length) % items.length;
			items[next]?.focus({ preventScroll: true });
		};
		document.addEventListener("keydown", trap);
		return () => {
			document.removeEventListener("keydown", trap);
			element.close();
			if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
		};
	}, []);
	return createPortal(<dialog ref={dialog} className={`wiki-document-dialog${maximized ? " maximized" : ""}`} aria-label={title ?? t("wikiMode")} onCancel={event => {
		if (event.target !== event.currentTarget || event.defaultPrevented) return;
		event.preventDefault();
		const menu = header?.querySelector<HTMLDetailsElement>(".fp-more[open]");
		if (menu) {
			menu.open = false;
			menu.querySelector("summary")?.focus({ preventScroll: true });
			return;
		}
		if (covered) closeChat();
		else if (layout.focused) layout.setFocused(false);
		else onClose();
	}} onPointerDownCapture={event => {
		const menu = header?.querySelector<HTMLDetailsElement>(".fp-more[open]");
		if (menu && !menu.contains(event.target as Node)) menu.open = false;
	}} onClick={event => {
		if (event.target !== event.currentTarget) return;
		const rect = event.currentTarget.getBoundingClientRect();
		if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
	}}>
		<div className="wiki-window-shell" ref={scope}>
			<header className="wiki-modal-header wiki-window-header wiki-view-header">
				<span className="wiki-window-mark" aria-hidden="true"><FiBookOpen /></span>
				<div id="wiki-modal-toolbar" ref={setHeader} />
				<button ref={chatToggle} className="wiki-agent-toggle wiki-ask-toggle" aria-label={t("wikiAskPi")} title={t("wikiAskPi")} aria-expanded={showChat} onClick={() => {
					layout.setFocused(false);
					onChatOpen(!showChat);
				}}><FiMessageSquare /></button>
				<button className="wiki-document-maximize" aria-label={t(maximized ? "wikiRestoreSize" : "wikiMaximize")} title={t(maximized ? "wikiRestoreSize" : "wikiMaximize")} onMouseDown={event => event.preventDefault()} onClick={() => void toggleMaximized()}>{maximized ? <FiMinimize2 /> : <FiMaximize2 />}</button>
				<button className="wiki-window-close" aria-label={t("close")} title={t("close")} onClick={onClose}><FiX /></button>
			</header>
			<div className="wiki-modal-body wiki-window-body" style={{ "--wiki-chat-width": `${chatWidth}px` } as CSSProperties}>
				<div ref={layout.setWorkbench} {...(covered ? { inert: "" } as Record<string, string> : {})} className={`single-document-editor wiki-workbench${layout.focused ? " is-focused" : ""}`}>
					<DocumentLayout.Provider value={{
						header, compact: viewport === "compact", outlineToggle: outline.toggle, outline: outline.inline,
						setOutlineEnabled: layout.setOutlineEnabled, zoom: layout.zoom,
						width: { focused: layout.focused, onToggle: toggleFocus },
					}}>{children}</DocumentLayout.Provider>
				</div>
				{outline.drawer}
				{showChat && <button className="wiki-agent-scrim" tabIndex={-1} aria-label={t("wikiCloseChat")} onClick={closeChat} />}
				<aside ref={panel} className="wiki-agent-chat wiki-assistant is-docked design-workspace" hidden={!showChat} data-escape-to-document={covered || undefined} aria-label={t("wikiAgentChat")}>
					<WikiResizeHandle side="chat" width={chatWidth} onResize={resizeChat} />
					<header className="wiki-assistant-header">
						<img className="wiki-assistant-mark" src="/icon/1a-mark.svg" alt="" draggable={false} />
						<strong>{t("wikiAgentChat")}</strong><span>{t("wikiOriginalChat")}</span>
						<button aria-label={t("wikiCloseChat")} title={t("wikiCloseChat")} onClick={closeChat}><FiX /></button>
					</header>
					<div className="wiki-agent-host" ref={chatHost} />
				</aside>
			</div>
		</div>
	</dialog>, document.body);
}
