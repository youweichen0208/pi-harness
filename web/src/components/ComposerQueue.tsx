import { useState } from "react";
import { FiCornerUpLeft } from "react-icons/fi";
import { useT } from "../i18n";
import { queuedMessagePreview } from "../skill-block";
import type { ChatInputProps } from "./ChatInput";

type Props = Pick<ChatInputProps, "queue" | "send" | "streaming" | "activeConversationId"> & {
	pendingCount: number; connected: boolean; recallQueue: () => void;
};
export function ComposerQueue({ queue, streaming, activeConversationId, pendingCount, connected, send, recallQueue }: Props) {
	const t = useT();
	const [queueOpen, setQueueOpen] = useState(false);
	const removeQueued = (item: { text: string; steer: boolean }) => send({ type: "remove_queued_message", conversationId: activeConversationId, message: item.text, queue: item.steer ? "steering" : "followUp" });
	const promoteQueued = (text: string) => send({ type: "promote_queued_message", conversationId: activeConversationId, message: text });
	const deliverQueueNow = () => send({ type: "abort_and_deliver_queue", conversationId: activeConversationId });
	const queued = queue ? [...queue.steering.map(text => ({ text, steer: true })), ...queue.followUp.map(text => ({ text, steer: false }))] : [];
	return <div className="composer-queue">
		<div className="composer-queue-head">
			{pendingCount > 1 ? <button type="button" className="queue-toggle" aria-expanded={queueOpen} onClick={() => setQueueOpen(!queueOpen)}>{t("pendingMessages", { n: pendingCount })} {queueOpen ? "▴" : "▾"}</button> : <span className="queue-single"><span className="queue-badge">{t(queued[0]?.steer ? "queueSteerTag" : "queueFollowTag")}</span><span className="queued-text" title={queuedMessagePreview(queued[0]?.text ?? "")}>{queuedMessagePreview(queued[0]?.text ?? "")}</span></span>}
			{pendingCount === 1 && <span className="queue-when">{t(queued[0]?.steer ? "deliverySteerHint" : "deliveryFollowHint")}</span>}
			{pendingCount === 1 && queued[0] && !queued[0].steer && <button type="button" className="queue-item-action" title={t("ompQueuePromote")} disabled={!connected} onClick={() => promoteQueued(queued[0].text)}>{t("ompQueuePromote")}</button>}
			{pendingCount === 1 && queued[0] && <button type="button" className="queue-item-action" title={t("ompQueueRemove")} aria-label={t("ompQueueRemove")} disabled={!connected} onClick={() => removeQueued(queued[0])}>×</button>}
			{streaming && <button type="button" className="queue-item-action" title={t("ompQueueDeliverNow")} disabled={!connected} onClick={deliverQueueNow}>{t("ompQueueDeliverNow")}</button>}
			<button type="button" className="recall-queue" title={t("recallQueue")} disabled={!connected} onClick={recallQueue}><FiCornerUpLeft aria-hidden="true" />{t("recallQueueEdit")}</button>
		</div>
		{queueOpen && pendingCount > 1 && <div className="composer-queue-list">{queued.map((item, i) => <div className="composer-queue-item" key={i}><span className="queue-badge">{t(item.steer ? "queueSteerTag" : "queueFollowTag")}</span><span className="queued-text" title={queuedMessagePreview(item.text)}>{queuedMessagePreview(item.text)}</span><span className="queue-when">{t(item.steer ? "deliverySteerHint" : "deliveryFollowHint")}</span>{!item.steer && <button type="button" className="queue-item-action" title={t("ompQueuePromote")} disabled={!connected} onClick={() => promoteQueued(item.text)}>{t("ompQueuePromote")}</button>}<button type="button" className="queue-item-action" title={t("ompQueueRemove")} aria-label={t("ompQueueRemove")} disabled={!connected} onClick={() => removeQueued(item)}>×</button></div>)}</div>}
	</div>;
}
