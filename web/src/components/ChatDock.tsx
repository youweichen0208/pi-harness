import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { isWikiWindow } from "../wiki-window";

/** Move a stable portal container so messages, composer and drafts never remount. */
export function ChatDock({ target, children }: { target: HTMLElement | null; children: ReactNode }) {
	const home = useRef<HTMLDivElement>(null);
	const homeScroll = useRef(0);
	const docked = useRef(false);
	const [container] = useState(() => {
		// Standalone Wiki owns a main landmark. Its assistant is a complementary panel.
		const element = document.createElement(isWikiWindow ? "div" : "main");
		element.className = "main";
		return element;
	});
	useLayoutEffect(() => {
		const scroll = container.querySelector<HTMLElement>(".messages");
		if (target && !docked.current) homeScroll.current = scroll?.scrollTop ?? 0;
		const top = target ? scroll?.scrollTop ?? 0 : homeScroll.current;
		(target ?? home.current)?.appendChild(container);
		// Report the restored position now; a render before the native scroll event would follow a stale stick-to-bottom.
		if (scroll) { scroll.scrollTop = top; scroll.dispatchEvent(new Event("scroll")); }
		docked.current = !!target;
	}, [container, target]);
	useLayoutEffect(() => () => { container.remove(); }, [container]);
	return <><div className="main chat-home" ref={home} />{createPortal(children, container)}</>;
}
