import { autoOpenTool, FullChatTools, groupToolState, toolStateLabel } from "../chat-tool-state";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { FiChevronRight } from "react-icons/fi";
import { LuSquareTerminal } from "react-icons/lu";
import { useChatT } from "../i18n";
import { processGroupState, type ProcessStats } from "../process-stats";
export { emptyProcessStats, type ProcessStats } from "../process-stats";
import { elapsedLabel } from "../bash-presentation";

/** One collapsible list per stretch of thinking/commands/reads between paragraphs.
 * Open while its turn is still on it or after a failure; rows stay mounted so jumps and search can reveal them. */
export function ProcessGroup({ stats, currentCommandId, connected = true, children }: { connected?: boolean; stats: ProcessStats; currentCommandId?: string; children: ReactNode }) {
	const t = useChatT();
	const [manual, setManual] = useState<boolean | null>(null);
	const single = stats.commands === 1 && !stats.searches && !stats.thinking && !stats.failed && !stats.skipped;
	const full = useContext(FullChatTools);
	const background = stats.toolStates.filter(state => state === "background").length;
	const running = stats.toolStates.filter(state => state === "running").length;
	const failures = stats.toolStates.filter(state => state === "failed").length;
	const allFailed = failures > 0 && failures === stats.toolStates.length;
	const partialFailure = failures > 0 && !allFailed;
	const state = running ? "running" : background ? "background" : groupToolState(stats.toolStates);
	const open = manual ?? (full || autoOpenTool(state) || (stats.commands > 0 && stats.live && !stats.continued));
	// 收起的组只有一行摘要，行里那句「已有 30s 未收到新输出」就看不见了。命令行把自己的
	// 实时反馈挂在 data-bash-live 上（见 BashGroup），这里用 MutationObserver 把它镜像到
	// 组头：静默提示是计时器推出来的、不伴随用户操作，靠事件监听会漏掉。
	const [rowFeedback, setRowFeedback] = useState<string>();
	const lastId = stats.toolIds.at(-1) ?? "";
	useEffect(() => {
		const read = () => {
			const rows = Array.from(document.querySelectorAll<HTMLElement>(`[data-bash-live][data-tool-call-id="${CSS.escape(lastId)}"]`));
			setRowFeedback(rows.at(-1)?.getAttribute("data-bash-live")?.trim() || undefined);
		};
		read();
		const observer = new MutationObserver(read);
		observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-bash-live"], childList: true, characterData: true });
		return () => observer.disconnect();
	}, [lastId]);
	const ids = stats.toolIds.join("\n");
	useEffect(() => {
		const reveal = (event: Event) => {
			const id = (event as CustomEvent<{ toolCallId?: string }>).detail?.toolCallId;
			if (id && ids.split("\n").includes(id)) setManual(true);
		};
		window.addEventListener("pi:reveal-tool", reveal);
		return () => window.removeEventListener("pi:reveal-tool", reveal);
	}, [ids]);
	const parts = [
		stats.commands && t(stats.commands === 1 ? "processRanCommandsPlain" : "bashGroupCount", { n: stats.commands }),
		stats.searches && t(stats.searches === 1 ? "processSearch" : "processSearches", { n: stats.searches }),
	].filter(Boolean) as string[];
	const thought = stats.running && stats.thinking > 0 && (stats.thoughtMs >= 1000 ? t("processThought", { d: elapsedLabel(stats.thoughtMs / 1000) }) : t("processThoughtUnmeasured"));
	const legacyState = partialFailure ? (running || background ? "run" : "ok") : processGroupState(stats);
	let summary = parts.join(" · ");
	if (background || running) {
		summary = t(stats.commands ? background || failures ? "processExecute" : "toolCommandActive" : "toolSearchActive");
	} else if (!partialFailure && state !== "success") {
		summary = t(toolStateLabel[state]);
	}
	const commandLabel = stats.commands > 0;
	const commandFlow = commandLabel && connected && (running > 0 || background > 0 || state === "queued");
	if (!connected && (running || background)) summary = t("bashConnectionLost");
	const activeTitle = stats.running || (legacyState === "ok" && currentCommandId !== undefined && stats.toolIds.includes(currentCommandId));
	const [lastActiveId, setLastActiveId] = useState<string>();
	const activeId = currentCommandId && stats.toolIds.includes(currentCommandId) ? currentCommandId : undefined;
	useEffect(() => {
		if (activeId) setLastActiveId(activeId);
	}, [activeId]);
	const completedId = legacyState === "ok" && stats.toolIds.includes(activeId ?? lastActiveId ?? "") ? activeId ?? lastActiveId : undefined;
	return <section data-tool-state={partialFailure && !running && !background ? "mixed" : state} className={`process-group ${legacyState}${commandFlow ? " command-flow" : ""}${open ? " open" : ""}${single ? " single-command" : ""}`}>
		<button type="button" className={`process-group-head${single ? " single-head" : ""}`} aria-expanded={open} onClick={() => setManual(!open)}>
			<span className="process-group-icon" aria-hidden="true"><LuSquareTerminal /></span>
			<span className={`process-group-summary${activeTitle ? " streaming-color" : ""}`}><span key={completedId} className={commandLabel ? `command-activity-label${completedId ? " command-completed-label" : ""}` : undefined}>{commandFlow ? <span className="tool-live-flow">{summary}</span> : summary}</span></span>
			{connected && running > 0 && (background > 0 || failures > 0) && <span className="process-count active">{t("processRunningCount", { n: running })}</span>}
			{connected && background > 0 && <span className="process-count active">{t("processBackgroundCount", { n: background })}</span>}
			{partialFailure && <span className="process-count failed">{t("bashGroupFailed", { n: failures })}</span>}
			{!open && connected && rowFeedback && <span className={`process-group-live${commandLabel ? " command-activity-label" : ""}`}>{rowFeedback}</span>}
			{thought && <><span className="process-group-dot" aria-hidden="true">·</span><span className={`process-group-thought${stats.running ? " streaming-color" : ""}`}>{thought}</span></>}
			<FiChevronRight className="process-group-chevron" aria-hidden="true" />
		</button>
		<div className="process-list process-group-rows" hidden={!open}>{children}</div>
	</section>;
}
