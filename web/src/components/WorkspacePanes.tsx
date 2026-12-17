import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LuLayoutGrid, LuChevronRight } from "react-icons/lu";
import { useT } from "../i18n";
import type { ActivityTarget } from "../activity-links";
import type { ClientMessage, UiState } from "../types";
import { ActivityPanel, EmptyTaskPanel } from "./ActivityPanel";
import { FluidDrawer } from "./FluidDrawer";

// Files fold to their title. Tasks switch between detail and overview without
// unmounting the list, so a draft survives a visit to the overview.
export function useWorkspacePane(name: "files" | "tasks", onHide?: () => void) {
	const [detail, setDetail] = useState(true);
	const show = useCallback(() => setDetail(true), []);
	const previous = useRef<HTMLElement | null>(null);
	const root = useRef<HTMLDivElement>(null);
	const restore = useRef(false);
	useLayoutEffect(() => {
		if (!restore.current) return;
		restore.current = false;
		const target = previous.current;
		const focus = name === "files" ? root.current?.querySelector<HTMLButtonElement>(".pane-toggle")
			: target?.isConnected && target.getClientRects().length ? target : root.current?.querySelector<HTMLButtonElement>(".overview-heading");
		focus?.focus({ preventScroll: true });
	}, [detail, name]);
	const toggle = () => {
		restore.current = true;
		if (detail) onHide?.();
		setDetail(!detail);
	};
	const mode: "overview" | "detail" | "collapsed" = detail ? "detail" : name === "files" ? "collapsed" : "overview";
	return { mode, show, toggle: name === "files" ? toggle : undefined, back: name === "tasks" ? toggle : undefined, previous, root };
}

export type Pane = ReturnType<typeof useWorkspacePane>;

export function PaneTitle({ pane, name }: { pane: Pane; name: "files" | "tasks" }) {
	const t = useT();
	const back = t("taskOverview");
	return <div className="workspace-pane-title">
		<h2>{name === "files" ? <button type="button" className="pane-toggle" aria-expanded={pane.mode !== "collapsed"} onClick={pane.toggle}>
			<LuChevronRight aria-hidden="true" />
			<span>{t("workspaceFiles")}</span>
		</button> : t("workspaceTasks")}</h2>
		{pane.back && pane.mode === "detail" && <button type="button" className="overview-back" aria-label={back} title={back} onClick={pane.back}>
			<LuLayoutGrid aria-hidden="true" />
		</button>}
	</div>;
}

export function WorkspaceCard({ name, pane, overview, children }: { name: "files" | "tasks"; pane?: Pane; overview?: ReactNode; children: ReactNode }) {
	const t = useT();
	return <div className="workspace-card" data-pane={name} ref={pane?.root} data-view={pane?.mode}>
		{pane?.mode === "collapsed" && <PaneTitle pane={pane} name={name} />}
		{pane && overview && <div hidden={pane.mode !== "overview"} className="pane-overview"
			role="region" aria-label={t("workspaceTasks")}
			onFocusCapture={event => { pane.previous.current = event.target; }}>
			{overview}
		</div>}
		{children}
	</div>;
}

// Moving a shared portal host preserves task drafts, plugin views and terminals
// when the right column gives way to a drawer. Only one slot is mounted.
export function usePanelHost() {
	const [host] = useState(() => document.createElement("div"));
	const attach = useCallback((slot: HTMLDivElement | null) => {
		if (slot) slot.appendChild(host);
	}, [host]);
	return { host, slot: <div className="workspace-pane-slot" ref={attach} /> };
}

interface WorkspaceTasksProps {
	host: HTMLElement;
	pane: Pane;
	overview: ReactNode;
	overlay: boolean;
	open: boolean;
	state?: UiState | null;
	active: boolean;
	connected: boolean;
	target?: ActivityTarget;
	send: (message: ClientMessage) => boolean;
	close: () => void;
	onShowChat: () => void;
}

export function WorkspaceTasks({ host, pane, overview, overlay, open, state, active, connected, target, send, close, onShowChat }: WorkspaceTasksProps) {
	const t = useT();
	const detail = overlay || pane.mode === "detail";
	const title = !overlay && detail ? <PaneTitle pane={pane} name="tasks" /> : undefined;
	return createPortal(
		<FluidDrawer side="right" open={open} overlay={overlay} label={t("workspaceTasks")} focusOnOpen={!target?.revealOnly}
			onOpen={pane.show} onClose={close}
			className={`${overlay ? "panel-drawer drawer-tasks" : "workspace-tasks workspace-overview"} ${open ? "open" : ""}`}>
			<WorkspaceCard name="tasks" pane={overlay ? undefined : pane} overview={overview}>
				<div id="workspace-task-details" className="task-detail" hidden={!detail}>
					{state && !state.wiki
						? <ActivityPanel key={state.conversationId + ":" + state.sessionId} state={state} active={active && detail} title={title}
							connected={connected} target={target} send={send} close={close} onShowChat={onShowChat} />
						: <EmptyTaskPanel title={title} />}
				</div>
			</WorkspaceCard>
		</FluidDrawer>, host);
}
