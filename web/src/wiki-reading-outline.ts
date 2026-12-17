import { createContext, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useWikiPanelWidth } from "./components/WikiResizeHandle";
import { useDocumentZoom } from "./components/DocumentZoom";

/** When the chat covers the reading canvas, move keyboard focus off the hidden document. */
export function useWikiAssistantFocus(panel: RefObject<HTMLElement>, covered: boolean) {
	useLayoutEffect(() => {
		if (!covered || !panel.current || panel.current.contains(document.activeElement)) return;
		const input = panel.current.querySelector<HTMLTextAreaElement>(".inputbar textarea:enabled");
		(input ?? panel.current.querySelector<HTMLButtonElement>(".wiki-assistant-header button:enabled"))?.focus({ preventScroll: true });
	}, [covered, panel]);
}

/** The mounted workbench already excludes a docked assistant and window chrome. */
export function useWikiLayout(scope: RefObject<HTMLDivElement>, dockedWidth: number, mode: "library" | "document" = "library") {
	const [width, setWidth] = useState(window.innerWidth);
	const [sidebarWidth, resizeSidebar] = useWikiPanelWidth("sidebar");
	const [focused, setFocused] = useState(false);
	const [outlineEnabled, setOutlineEnabled] = useState(true);
	const [drawer, setDrawer] = useState<"files" | "outline" | null>(null);
	const filesInline = mode === "library" && width > 820 && width - sidebarWidth >= 560;
	const outlineInline = mode === "document" ? width >= 900 : filesInline && width > 1024 && width - sidebarWidth >= 830;
	const anchor = useRef<{ target: Element | Range; y: number; bottom: boolean } | null>(null);
	const readingLine = useRef<{ range: Range; y: number } | null>(null);

	const [workbench, setWorkbench] = useState<HTMLElement | null>(null);
	useLayoutEffect(() => {
		if (!workbench) return;
		const update = () => { if (workbench.clientWidth) setWidth(workbench.clientWidth); };
		const observer = new ResizeObserver(update);
		observer.observe(workbench);
		update();
		return () => observer.disconnect();
	}, [workbench, dockedWidth]);
	useLayoutEffect(() => {
		if ((drawer === "files" && filesInline && !focused) || (drawer === "outline" && outlineInline && !focused)) setDrawer(null);
	}, [drawer, filesInline, outlineInline, focused]);

	const remember = () => {
		const scroll = scope.current?.querySelector(".wiki-scroll");
		const previous = readingLine.current;
		readingLine.current = null;
		if (!scroll || scroll.scrollTop <= 0) return;
		const { top, left, width } = scroll.getBoundingClientRect();
		const x = left + width * 0.45, y = top + 24;
		const block = document.elementsFromPoint(x, y)
			.find(el => el.matches(".fp-rich-document > *, .wiki-document-heading, .wiki-backlinks, .nb-editor > section"));
		let target: Element | Range = block ?? scroll;
		// A single paragraph can span several screens. Track the visible text as
		// it reflows without moving the editor's selection or inserting markers.
		if (previous && block?.contains(previous.range.startContainer) && Math.abs(previous.range.getBoundingClientRect().top - previous.y) < 1) {
			// Consecutive clicks should keep the same word, even as lines wrap.
			target = previous.range;
		} else if (block && block.getBoundingClientRect().top < top - 2) {
			const caret = document.caretPositionFromPoint?.(x, y);
			if (caret?.offsetNode instanceof Text && block.contains(caret.offsetNode)) {
				const range = document.createRange();
				range.setStart(caret.offsetNode, caret.offset);
				if (range.getBoundingClientRect().height) target = range;
			}
		}
		anchor.current = { target, y: target.getBoundingClientRect().top, bottom: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2 };
		if (target instanceof Range) readingLine.current = { range: target, y: anchor.current.y };
	};
	const zoom = useDocumentZoom(remember);
	useLayoutEffect(() => {
		const saved = anchor.current;
		anchor.current = null;
		const scroll = scope.current?.querySelector(".wiki-scroll");
		if (!scroll || !saved || !scroll.contains(saved.target instanceof Range ? saved.target.startContainer : saved.target)) return;
		if (saved.bottom) scroll.scrollTop = scroll.scrollHeight;
		else scroll.scrollTop += saved.target.getBoundingClientRect().top - saved.y;
	}, [scope, focused, outlineEnabled, zoom.value]);
	return {
		setWorkbench, filesInline: filesInline && !focused, sidebarWidth, resizeSidebar, focused, zoom,
		setFocused: (next: boolean) => { if (next !== focused) { remember(); setFocused(next); setDrawer(null); } },
		outlineInline: outlineInline && !focused, outlineEnabled, setOutlineEnabled, drawer, setDrawer,
		toggleOutline() {
			if (!outlineInline || focused) setDrawer("outline");
			else { remember(); setOutlineEnabled(!outlineEnabled); }
		},
	};
}

type ReadingLayout = ReturnType<typeof useWikiLayout> & { outline: ReactNode; openFiles: () => void; covered: boolean; resumeReading: () => void };
export const WikiReadingLayout = createContext<ReadingLayout | null>(null);
