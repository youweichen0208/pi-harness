import { useContext, useEffect, useState } from "react";
import { useT } from "../i18n";
import type { ServerMessage, UiMessage } from "../types";
import { randomUuid } from "../uuid";
import { ChatTransportContext } from "../workspace-context";
import { Message } from "./Message";

const empty = new Map();
type History = Extract<ServerMessage, { type: "plan_history_result" }>;

/** Load the preceding planning branch only on demand. It never joins the
 * execution transcript, the current tool map, or the active question list. */
export function PlanHistory({ conversationId, connected }: { conversationId: string; connected: boolean }) {
	const [open, setOpen] = useState(false);
	const [messages, setMessages] = useState<UiMessage[]>();
	const [error, setError] = useState(false);
	const send = useContext(ChatTransportContext);
	const t = useT();
	useEffect(() => {
		if (!open || !connected || messages) return;
		setError(false);
		const requestId = randomUuid();
		const receive = (event: Event) => {
			const reply = (event as CustomEvent<History>).detail;
			if (reply.conversationId !== conversationId || reply.requestId !== requestId) return;
			setError(!reply.messages);
			setMessages(reply.messages);
		};
		window.addEventListener("plan_history_result", receive);
		if (!send({ type: "plan_history", requestId, conversationId })) setError(true);
		return () => window.removeEventListener("plan_history_result", receive);
	}, [open, conversationId, connected, send, messages]);
	return <details className="plan-history" onToggle={event => setOpen(event.currentTarget.open)}>
		<summary>{t("planHistory")}</summary>
		{open && <div className="plan-history-list">
			{!messages && <p role="status">{t(error || !connected ? "planHistoryError" : "loading")}</p>}
			{messages?.map((message, index) => <Message key={index} message={{ ...message, archived: true }}
				connected={false} streaming={false} toolStatuses={empty} liveOutputs={empty} />)}
		</div>}
	</details>;
}
