import { useEffect, useState, type ReactNode } from "react";
import { FiChevronRight } from "react-icons/fi";
import { LuSquareTerminal } from "react-icons/lu";
import { useChatT } from "../i18n";
import { processGroupState, type ProcessStats } from "../process-stats";
export { emptyProcessStats, type ProcessStats } from "../process-stats";
import { elapsedLabel } from "../bash-presentation";

/** One collapsible list per stretch of thinking/commands/reads between paragraphs.
 * Open while its turn is still on it or after a failure; rows stay mounted so jumps and search can reveal them. */
export function ProcessGroup({ stats, currentCommandId, children }: { stats: ProcessStats; currentCommandId?: string; children: ReactNode }) {
	const t = useChatT();
	const [manual, setManual] = useState<boolean | null>(null);
	const single = stats.commands === 1 && !stats.searches && !stats.thinking && !stats.failed && !stats.skipped;
	// Unresolved failures remain visible; successful retries use the normal success state.
	// A background task outliving the turn keeps the list open (its row is still
	// live) without making the header itself read as running. A settled single
	// command collapses like any other finished group (2026-11 user decision:
	// 运行命令默认不展开).
	const open = manual ?? (stats.running || stats.backgroundRunning || stats.failed > 0);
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
	// Codex-style command header: every command group shows the plain label without
	// a count (bash-group-codex-style); reads/searches/thought keep their suffixes.
	const parts = [
		stats.commands && t("processRanCommandsPlain"),
		stats.searches && t(stats.searches === 1 ? "processSearch" : "processSearches", { n: stats.searches }),
	].filter(Boolean) as string[];
	const thought = stats.running && stats.thinking > 0 && (stats.thoughtMs >= 1000 ? t("processThought", { d: elapsedLabel(stats.thoughtMs / 1000) }) : t("processThoughtUnmeasured"));
	const state = processGroupState(stats);
	const passed = state === "ok";
	// The action name keeps the activity accent in every state; the command rows
	// communicate success, failure or cancellation through their own status UI.
	const commandLabel = stats.commands > 0;
	const commandFlow = commandLabel && stats.running && stats.outcomes.includes("run");
	const activeTitle = stats.running || (passed && currentCommandId !== undefined && stats.toolIds.includes(currentCommandId));
	// Remember a live command through the final snapshot, which can settle the whole turn.
	const [lastActiveId, setLastActiveId] = useState<string>();
	const activeId = currentCommandId && stats.toolIds.includes(currentCommandId) ? currentCommandId : undefined;
	useEffect(() => {
		if (activeId) setLastActiveId(activeId);
	}, [activeId]);
	const completedId = passed && stats.toolIds.includes(activeId ?? lastActiveId ?? "") ? activeId ?? lastActiveId : undefined;
	// 29a: finished lists keep exactly the same head as running ones — one row with the
	// terminal icon, 「运行了命令」 and the chevron. The collapse target used to swap in a
	// chevron-less `.process-group-summary-line`, which made two settled groups that
	// looked identical in every other way disagree on whether they had a `›`.
	return <section className={`process-group ${state}${commandFlow ? " command-flow" : ""}${open ? " open" : ""}${single ? " single-command" : ""}`}>
		<button type="button" className={`process-group-head${single ? " single-head" : ""}`} aria-expanded={open} onClick={() => setManual(!open)}>
			<span className="process-group-icon" aria-hidden="true"><LuSquareTerminal /></span>
			<span className={`process-group-summary${activeTitle ? " streaming-color" : ""}`}><span key={completedId} className={commandLabel ? `command-activity-label${completedId ? " command-completed-label" : ""}` : undefined}>{parts.join(" · ")}</span></span>
			{!open && rowFeedback && <span className={`process-group-live${commandLabel ? " command-activity-label" : ""}`}>{rowFeedback}</span>}
			{thought && <><span className="process-group-dot" aria-hidden="true">·</span><span className={`process-group-thought${stats.running ? " streaming-color" : ""}`}>{thought}</span></>}
			<FiChevronRight className="process-group-chevron" aria-hidden="true" />
		</button>
		<div className="process-list process-group-rows" hidden={!open}>{children}</div>
	</section>;
}
