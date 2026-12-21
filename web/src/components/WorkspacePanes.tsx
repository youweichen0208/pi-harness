import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { LuChevronRight } from "react-icons/lu";
import { useT } from "../i18n";

export function useWorkspacePane() {
	const [detail, setDetail] = useState(true);
	const show = useCallback(() => setDetail(true), []);
	const root = useRef<HTMLDivElement>(null);
	const restore = useRef(false);
	useLayoutEffect(() => {
		if (!restore.current) return;
		restore.current = false;
		const focus = root.current?.querySelector<HTMLButtonElement>(".pane-toggle");
		focus?.focus({ preventScroll: true });
	}, [detail]);
	const toggle = () => {
		restore.current = true;
		setDetail(!detail);
	};
	const mode: "detail" | "collapsed" = detail ? "detail" : "collapsed";
	return { mode, show, toggle, root };
}

export type Pane = ReturnType<typeof useWorkspacePane>;

export function PaneTitle({ pane }: { pane: Pane }) {
	const t = useT();
	return <div className="workspace-pane-title">
		<h2><button type="button" className="pane-toggle" aria-expanded={pane.mode !== "collapsed"} onClick={pane.toggle}>
			<LuChevronRight aria-hidden="true" />
			<span>{t("workspaceFiles")}</span>
		</button></h2>
	</div>;
}

export function WorkspaceCard({ name, pane, children }: { name: "files"; pane?: Pane; children: ReactNode }) {
	return <div className="workspace-card" data-pane={name} ref={pane?.root} data-view={pane?.mode}>
		{pane?.mode === "collapsed" && <PaneTitle pane={pane} />}
		{children}
	</div>;
}

// Moving a shared portal host preserves plugin views and terminals
// when the right column gives way to a drawer. Only one slot is mounted.
export function usePanelHost() {
	const [host] = useState(() => document.createElement("div"));
	const attach = useCallback((slot: HTMLDivElement | null) => {
		if (slot) slot.appendChild(host);
	}, [host]);
	return { host, slot: <div className="workspace-pane-slot" ref={attach} /> };
}
