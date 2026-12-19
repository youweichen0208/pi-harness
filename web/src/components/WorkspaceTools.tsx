import { lazy, Suspense, useEffect, useRef, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { FiArrowLeft, FiMaximize2, FiMinimize2 } from "react-icons/fi";
import { LuPanelRightClose } from "react-icons/lu";
import { useT } from "../i18n";
import type { LoadedPluginView } from "../plugin-loader";
import type { UiPluginInfo } from "../types";
import { FluidDrawer } from "./FluidDrawer";
import { LoadingIndicator } from "./LoadingIndicator";
import { PluginView } from "./PluginView";
import { RequestMonitorPanel } from "./RequestMonitorPanel";
import { ResourceMenu, type ResourceKind } from "./ResourceMenu";
import type { TerminalPanelProps } from "./TerminalPanel";
import { TerminalViewBoundary } from "./TerminalViewBoundary";

// Keep xterm out of the startup bundle, including when only a catalog opens.
const TerminalPanel = lazy(() => import("./TerminalPanel").then(m => ({ default: m.TerminalPanel })));

export type ToolKind = ResourceKind | "terminal" | "requests";

interface WorkspaceToolsProps extends Pick<TerminalPanelProps, "chat" | "send" | "terminal" | "focusRequest"> {
	host: HTMLElement;
	tool: ToolKind | null;
	plugin?: UiPluginInfo;
	plugins: UiPluginInfo[];
	views: LoadedPluginView[];
	onPlugin: (id?: string) => void;
	onSkill: (command: string) => void;
	onRequestSummary?: (summary: { conversationId: string; errorCount: number; warnCount: number; totalRequests: number } | null) => void;
	overlay: boolean;
	expanded: boolean;
	width: number;
	switching: boolean;
	onExpand: () => void;
	close: () => void;
}

/** One right-hand surface. Hiding a PTY or plugin must not dispose it or
 * repeat its startup command the next time the panel is shown. */
export function WorkspaceTools({ host, tool, plugin, plugins, views, onPlugin, onSkill, onRequestSummary, overlay, expanded,
	width, switching, onExpand, close, chat, send, terminal, focusRequest }: WorkspaceToolsProps) {
	const t = useT();
	const opened = useRef(new Set<string>());
	if (tool === "terminal") opened.current.add("terminal");
	if (plugin) opened.current.add("plugin:" + plugin.id);
	const back = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (plugin) back.current?.focus({ preventScroll: true });
	}, [plugin?.id]);
	const session = chat.state?.conversationId === chat.activeConversationId ? chat.state : null;
	const loading = !chat.ready || !session || (!chat.slashCommands.length && !session.runtime?.ready &&
		!session.runtime?.needsModel && !session.errorMessage && !session.runtime?.tui);
	const label = tool === "skills" ? "Skills" : tool === "terminal" ? t("terminal") : tool === "requests" ? t("requestMonitorTitle") : t("navPlugins");
	const large = tool === "terminal" || tool === "requests" || !!plugin;
	const expandLabel = t(expanded ? "restoreToolPanel" : "expandToolPanel");
	const hideLabel = t("hideToolPanel");
	const actions = !overlay && <div className="tool-panel-actions">
		{large && <button type="button" className="tool-panel-action" title={expandLabel} aria-label={expandLabel} onClick={onExpand}>
			{expanded ? <FiMinimize2 /> : <FiMaximize2 />}
		</button>}
		<button type="button" className="tool-panel-action tool-panel-hide" title={hideLabel} aria-label={hideLabel} onClick={close}>
			<LuPanelRightClose />
		</button>
	</div>;

	return createPortal(
		<FluidDrawer side="right" overlay={overlay} open={!!tool} label={label} onClose={close} focusOnOpen={false}
			className={`workspace-tools ${tool ? "open" : ""} ${large ? "wide" : ""} ${expanded ? "expanded" : ""}`}>
			<div id="workspace-tool-panel" data-tool={tool ?? undefined} className="tool-panel-shell" style={{ "--tool-w": width + "px" } as CSSProperties}
				onKeyDown={event => {
					if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented) return;
					if (event.target instanceof Element && event.target.closest('.plugin-view, [aria-modal="true"]')) return;
					event.stopPropagation();
					event.preventDefault();
					close();
				}}>
				<div className="tool-panel-content">
					{tool && tool !== "terminal" && tool !== "requests" && !plugin && <ResourceMenu key={tool} kind={tool} plugins={plugins} actions={actions}
						commands={loading ? undefined : session.wiki || session.runtime?.tui ? [] : chat.slashCommands}
						onPlugin={onPlugin} onSkill={onSkill}
						pluginsEpoch={chat.pluginsEpoch} onReload={chat.ready ? () => send({ type: "plugins_reload" }) : undefined} />}
					{tool === "requests" && <RequestMonitorPanel
						active={!switching}
						clientId={session?.clientId}
						conversationId={session?.conversationId}
						isStreaming={session?.isStreaming}
						messageCount={session?.stats?.totalMessages}
						actions={actions}
						onSummary={onRequestSummary}
					/>}
					{plugin && <div className="tool-plugin-heading">
						<button type="button" className="tool-panel-action" ref={back} title={t("backToPlugins")} aria-label={t("backToPlugins")}
							onClick={() => onPlugin()}><FiArrowLeft /></button>
						<strong title={plugin.name}>{plugin.name}</strong>
						{actions}
					</div>}
					{views.map(entry => opened.current.has("plugin:" + entry.info.id) &&
						<div key={entry.info.id} className="tool-plugin-body" hidden={entry.info.id !== plugin?.id}>
							<PluginView entry={entry} send={send} />
						</div>)}
					{opened.current.has("terminal") && <div className="tool-terminal-body" hidden={tool !== "terminal"}>
						<TerminalViewBoundary onBack={close}>
							<Suspense fallback={<div className="boot-wait"><LoadingIndicator /></div>}>
								<TerminalPanel active={tool === "terminal" && !switching} actions={tool === "terminal" ? actions : null}
									focusRequest={focusRequest} chat={chat} send={send} terminal={terminal} />
							</Suspense>
						</TerminalViewBoundary>
					</div>}
				</div>
			</div>
		</FluidDrawer>, host);
}
