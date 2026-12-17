import type { UiState, ToolStatus } from "../types";
import { useEffect, useState } from "react";
import { executionText, useT } from "../i18n";
import { conversationWait, repeatingGoal, type WaitStage } from "../waiting-indicator";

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
	state: Pick<UiState, "messages" | "streamingMessage" | "isStreaming" | "conversationId" | "omp"> & Partial<Pick<UiState, "queue">>;
	connected: boolean; silenceNotified: boolean; toolStatuses: ReadonlyMap<string, ToolStatus>; onStop?: () => void;
}) {
	const t = useT();
	if (!state.isStreaming || silenceNotified) return null;
	if (connected && (state.omp?.activity?.compacting || state.omp?.activity?.retrying || state.omp?.activity?.advisorWaiting?.length)) return <div className="working-status" role="status">{executionText(state.omp.activity.compacting ? "ompCompacting" : state.omp.activity.retrying ? "ompRetrying" : "ompAdvisorWaiting")}</div>;
	if (!connected) return <div className="agent-working disconnected" role="status">{t("workDisconnected")}</div>;
	const completed = new Map([...toolStatuses].filter(([, s]) => !s.running && (!s.conversationId || s.conversationId === state.conversationId)));
	const messages = state.streamingMessage ? [...state.messages.filter(m => m.id !== state.streamingMessage?.id), { ...state.streamingMessage, role: "assistant" }] : state.messages;
	if (onStop && repeatingGoal(messages)) return <div className="waiting-indicator waiting-repeat" role="status">
		<span>{executionText("waitRepeatedGoal")}</span>
		<button className="waiting-stop" type="button" onClick={onStop}>{executionText("waitStop")}</button>
	</div>;
	const stage = conversationWait(messages, completed, state.streamingMessage?.id, state.omp?.activity);
	return stage && <WaitingIndicator key={`${state.conversationId}:${stage.key}:${stage.label}`} stage={stage} onStop={onStop} />;
}
