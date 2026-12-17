import { useState } from "react";
import { FiX } from "react-icons/fi";
import { useT } from "../i18n";
import { queuedMessagePreview } from "../skill-block";
import type { ChatInputProps } from "./ChatInput";

type Props = Pick<ChatInputProps, "queue" | "send" | "activeConversationId"> & {
	pendingCount: number; connected: boolean;
};
export function ComposerQueue({ queue, activeConversationId, pendingCount, connected, send }: Props) {
	const t = useT();
	const [queueOpen, setQueueOpen] = useState(false);
	const queued = queue ? [...queue.steering.map(text => ({ text, steer: true })), ...queue.followUp.map(text => ({ text, steer: false }))] : [];
	return <div className="composer-queue">
		<div className="composer-queue-head">
			{pendingCount > 1 ? <button type="button" className="queue-toggle" aria-expanded={queueOpen} onClick={() => setQueueOpen(!queueOpen)}>{t("pendingMessages", { n: pendingCount })} {queueOpen ? "▴" : "▾"}</button> : <span className="queue-single"><span className="queue-badge">{t(queued[0]?.steer ? "queueSteerTag" : "queueFollowTag")}</span><span className="queued-text" title={queuedMessagePreview(queued[0]?.text ?? "")}>{queuedMessagePreview(queued[0]?.text ?? "")}</span></span>}
			{pendingCount === 1 && <span className="queue-when">{t(queued[0]?.steer ? "deliverySteerHint" : "deliveryFollowHint")}</span>}
			<button type="button" className="recall-queue" disabled={!connected} onClick={() => send({ type: "clear_queue", conversationId: activeConversationId })}>
				<FiX aria-hidden="true" />{t("clearQueue")}
			</button>
		</div>
		{queueOpen && pendingCount > 1 && <div className="composer-queue-list">{queued.map((item, i) =>
			<div className="composer-queue-item" key={i}>
				<span className="queue-badge">{t(item.steer ? "queueSteerTag" : "queueFollowTag")}</span>
				<span className="queued-text" title={queuedMessagePreview(item.text)}>{queuedMessagePreview(item.text)}</span>
				<span className="queue-when">{t(item.steer ? "deliverySteerHint" : "deliveryFollowHint")}</span>
			</div>)}</div>}
	</div>;
}
