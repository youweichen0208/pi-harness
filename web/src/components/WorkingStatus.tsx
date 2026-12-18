import type { UiState, ToolStatus } from "../types";
import { useEffect, useState } from "react";
import { executionText, useT } from "../i18n";
import { conversationWait, type WaitStage } from "../waiting-indicator";

function WaitingIndicator({ stage, onStop }: { stage: WaitStage; onStop?: () => void }) {
	const t = useT();
	const [visible, setVisible] = useState(false);
	const [canStop, setCanStop] = useState(false);
	useEffect(() => {
		const appearance = window.setTimeout(() => setVisible(true), stage.delay);
		const stop = window.setTimeout(() => setCanStop(true), 60_000);
		return () => { window.clearTimeout(appearance); window.clearTimeout(stop); };
	}, [stage.delay]);
	if (!visible) return null;
	return <div className="waiting-indicator" role="status">
		<span className="waiting-label">{executionText(stage.label)}</span>

		{canStop && onStop && <button className="waiting-stop" onClick={onStop}>· {t("waitStop")}</button>}
	</div>;
}

/** Shared presentation; native retry, compaction and silence notices take precedence. */
export function ConversationWorkingStatus({ state, connected, silenceNotified, toolStatuses, onStop }: {
	state: Pick<UiState, "messages" | "streamingMessage" | "isStreaming" | "conversationId" | "activity"> & Partial<Pick<UiState, "queue">>;
	connected: boolean; silenceNotified: boolean; toolStatuses: ReadonlyMap<string, ToolStatus>; onStop?: () => void;
}) {
	const t = useT();
	if (!state.isStreaming || silenceNotified) return null;
	if (connected && (state.activity?.compacting || state.activity?.retrying)) {
		const latest = state.activity.events.findLast(e => state.activity?.compacting
			? e.name === "compaction_start" || e.name === "summarization_retry_scheduled"
			: e.name === "auto_retry_start");
		const label = executionText(state.activity.compacting ? "piCompacting" : "piRetrying");
		return <div className="working-status" role="status" title={latest?.detail}>{latest?.detail ? `${label} · ${latest.detail}` : label}</div>;
	}
	if (!connected) return <div className="agent-working disconnected" role="status">{t("workDisconnected")}</div>;
	const completed = new Map([...toolStatuses].filter(([, s]) => !s.running && (!s.conversationId || s.conversationId === state.conversationId)));
	const messages = state.streamingMessage ? [...state.messages.filter(m => m.id !== state.streamingMessage?.id), { ...state.streamingMessage, role: "assistant" }] : state.messages;
	const stage = conversationWait(messages, completed, state.streamingMessage?.id, state.activity);
	return stage && <WaitingIndicator key={`${state.conversationId}:${stage.key}:${stage.label}`} stage={stage} onStop={onStop} />;
}
