import { useLayoutEffect, useRef, useState } from "react";
import { LuArrowUp, LuChevronRight, LuFiles, LuRefreshCw, LuSquare, LuX } from "react-icons/lu";
import { activityStatus } from "../activity-labels";
import { elapsedLabel } from "../bash-presentation";
import { executionText, useT } from "../i18n";
import { taskPreview } from "../task-presentation";
import { durationText, toolAction } from "../tool-presentation";
import type { ClientMessage, PiAgent, UiState } from "../types";
import type { SubagentTabs } from "../use-subagents";
import { useSubagentTranscript } from "../use-subagent-transcript";
import { AgentTimeline, runningAgent } from "./ActivityAgent";
import { ChildMessage, SubagentTranscript } from "./SubagentTranscript";
import { WorkStatus } from "./WorkspaceOverview";

interface PanelProps {
	roster: SubagentTabs;
	state: UiState;
	connected: boolean;
	visible: boolean;
	overlay: boolean;
	send: (message: ClientMessage) => boolean;
	onFiles: () => void;
	onClose: (id: string) => void;
}

function AgentConversation({ agent, state, visible, connected, send }: Pick<PanelProps, "state" | "visible" | "connected" | "send"> & { agent: PiAgent }) {
	const t = useT();
	const { id, durationMs } = agent;
	const activity = state.activity;
	const running = runningAgent(agent);
	const steerable = running && activity?.agents.includes(agent);
	const events = activity?.agentEvents?.filter(event => event.id === id);
	const { page, busy, failed, load } = useSubagentTranscript(state.conversationId, id, connected && visible, running, send);
	const [draft, setDraft] = useState("");
	const feed = useRef<HTMLDivElement>(null);
	const follow = useRef(true);
	const beforePage = useRef<{ height: number; first?: string }>();
	const last = events?.at(-1);
	// Preserve the reading position on older pages and when switching tabs.
	useLayoutEffect(() => {
		const node = feed.current;
		if (!visible || failed) beforePage.current = undefined;
		if (!node || !visible || !page) return;
		const anchor = beforePage.current;
		if (anchor && anchor.first !== page.messages[0]?.id) {
			node.scrollTop += node.scrollHeight - anchor.height;
			beforePage.current = undefined;
		} else if (!anchor && follow.current) node.scrollTop = node.scrollHeight;
	}, [page, visible, failed, last?.at]);
	const submit = () => {
		if (!steerable || !connected || !draft.trim()) return;
		if (send({ type: "pi_activity", action: "steer", conversationId: state.conversationId, id, text: draft.trim() })) setDraft("");
	};
	const duration = durationMs !== undefined && (durationMs < 1000 ? durationText(durationMs) : elapsedLabel(durationMs / 1000));
	const preview = last?.name === "message_update" && last.detail;
	const ongoingTool = last && ["tool_execution_start", "tool_execution_update"].includes(last.name) && last.detail;
	const label = t("agentMessageTo", { name: agent.title ?? id });
	// The first native user message usually repeats the task, with the parent’s
	// full instructions. Keep it under the assignment without hiding follow-ups.
	const first = page?.before === undefined ? page?.messages[0] : undefined;
	const instruction = agent.task && first?.role === "user" ? first : undefined;
	const repeatsTask = instruction?.content.length === 1 && instruction.content[0].type === "text"
		&& instruction.content[0].text === agent.task && !instruction.errorMessage;
	return <>
		<div className="subagent-info">
			<span role="status"><WorkStatus status={agent.status} />{activityStatus(t, agent.status)}</span>
			{agent.name && agent.name !== (agent.title ?? id) && <span className="subagent-role" title={agent.name}>{agent.name}</span>}
			{duration && <span>{duration}</span>}
			<button type="button" className="icon-btn" title={t("refresh")} aria-label={t("refresh")}
				disabled={!connected || busy} onClick={() => load()}><LuRefreshCw /></button>
		</div>
		<div className="subagent-feed" ref={feed} tabIndex={0} role="region" aria-label={t("agentTranscript")}
			onScroll={event => {
				if (!visible) return;
				const n = event.currentTarget;
				follow.current = n.scrollHeight - n.scrollTop - n.clientHeight < 36;
			}}>
			{agent.task && <details className="subagent-brief">
				<summary><LuChevronRight aria-hidden="true" /><span>{taskPreview(agent.task)}</span></summary>
				<p dir="auto">{agent.task}</p>
				{instruction && !repeatsTask && <ChildMessage message={instruction} />}
			</details>}
			{page?.before !== undefined && <button type="button" className="subagent-earlier" disabled={busy || !connected}
				onClick={() => {
					if (feed.current) beforePage.current = { height: feed.current.scrollHeight, first: page.messages[0]?.id };
					load(page.before);
				}}>{t("piEarlierMessages")}</button>}
			{page && <SubagentTranscript messages={page.messages} running={running} instruction={instruction} />}
			{agent.error && <p className="subagent-notice" role="alert">{agent.error}</p>}
			{!connected ? <p className="subagent-notice">{t("toolLiveDisconnected")}</p>
				: failed ? <p className="subagent-notice" role="alert">{t("agentTabFailed")} <button type="button" onClick={() => load()}>{t("retry")}</button></p>
				: !page ? <p className="subagent-notice" role="status">{t("loading")}</p>
				: !page.messages.length && !running && <p className="subagent-notice">{t(page.unavailable ? "activityTranscriptMissing" : "piActivityEmpty")}</p>}
			{running && connected && (preview
				? <p className="subagent-preview" dir="auto">{preview}</p>
				: <p className="subagent-notice">{ongoingTool ? toolAction(ongoingTool.replace(/^_/, ""), undefined, true, false) : executionText("agentWaiting")}</p>)}
			{!!events?.length && <AgentTimeline events={events} />}
		</div>
		{steerable && <form className="subagent-input" onSubmit={event => { event.preventDefault(); submit(); }}>
			<textarea rows={1} value={draft} maxLength={16000} aria-label={label} placeholder={label} onChange={event => setDraft(event.target.value)}
				onKeyDown={event => {
					if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
						event.preventDefault(); submit();
					}
				}} />
			<button type="button" className="icon-btn" title={t("agentStop", { name: agent.title ?? id })} aria-label={t("agentStop", { name: agent.title ?? id })}
				disabled={!connected} onClick={() => send({ type: "pi_activity", action: "cancel", conversationId: state.conversationId, id })}>
				<LuSquare aria-hidden="true" />
			</button>
			<button type="submit" className="activity-send" disabled={!connected || !draft.trim()} title={t("piSteer")} aria-label={t("piSteer")}>
				<LuArrowUp aria-hidden="true" />
			</button>
		</form>}
	</>;
}

export function SubagentPanel({ roster, state, visible, overlay, connected, send, onFiles, onClose }: PanelProps) {
	const t = useT();
	const { tabs, selected, select } = roster;
	const strip = useRef<HTMLDivElement>(null);
	const current = tabs.find(tab => tab.id === selected);
	useLayoutEffect(() => {
		if (!current || !visible) return;
		const tab = strip.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
		tab?.focus({ preventScroll: true });
		tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [current, visible]);
	const close = selected && t("agentTabClose", { name: roster.byId.get(selected)?.title ?? selected });
	return <div className="subagent-dock" data-active={!!selected} onKeyDown={event => {
		if (event.defaultPrevented || event.nativeEvent.isComposing || !selected || event.key !== "Escape") return;
		if ((event.target as HTMLElement).closest('dialog, [role="dialog"]')?.closest(".subagent-dock")) return;
		event.stopPropagation();
		onClose(selected);
	}}>
		<div className="subagent-head">
			<div className="subagent-nav" ref={strip} role="tablist" aria-label={t("agentTabs")} onKeyDown={event => {
				if (event.key === "Delete" && selected) { event.preventDefault(); onClose(selected); return; }
				const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
				const index = buttons.indexOf(event.target as HTMLButtonElement);
				const forward = event.currentTarget.matches(":dir(rtl)") ? "ArrowLeft" : "ArrowRight";
				const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
					: ["ArrowLeft", "ArrowRight"].includes(event.key) ? (index + (event.key === forward ? 1 : -1) + buttons.length) % buttons.length : -1;
				if (next >= 0) { event.preventDefault(); buttons[next].focus(); buttons[next].click(); }
			}}>
				<button type="button" className="icon-btn subagent-files" title={t("workspaceFiles")} aria-label={t("workspaceFiles")}
					role="tab" id="agent-files-tab" aria-controls="agent-files-pane" aria-selected={!selected}
					tabIndex={selected ? -1 : 0} onClick={onFiles}><LuFiles /></button>
				<div className="subagent-tabs">
					{tabs.map(({ id }, index) => <button key={id} type="button" role="tab" id={"agent-tab-" + index}
						aria-controls={"agent-panel-" + index} aria-selected={selected === id} tabIndex={selected === id ? 0 : -1}
						onClick={() => select(id)} title={roster.byId.get(id)?.title ?? id}>{roster.byId.get(id)?.title ?? id}</button>)}
				</div>
			</div>
			{selected && (!overlay || tabs.length > 1) && <button type="button" className="icon-btn subagent-close" aria-label={close} title={close}
				onClick={() => onClose(selected)}><LuX /></button>}
		</div>
		{tabs.map(({ id, owner }, index) => {
			const agent = roster.byId.get(id);
			return agent && <section key={JSON.stringify([id, owner])} className="subagent-conversation" role="tabpanel"
				id={"agent-panel-" + index} aria-labelledby={"agent-tab-" + index} data-agent-id={id} hidden={id !== selected}>
				<AgentConversation agent={agent} state={state} send={send} connected={connected} visible={visible && id === selected} />
			</section>;
		})}
	</div>;
}
