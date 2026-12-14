import { replyText } from "../assistant-content";
import { useEffect, useMemo, useState } from "react";
import { FiRefreshCw, FiGitBranch } from "react-icons/fi";
import { useI18n } from "../i18n";
import type { UiMessage } from "../types";
import { CopyButton } from "./copy-button";

function ReplyTime({ message }: { message: UiMessage }) {
	const { t, locale } = useI18n();
	const [now, setNow] = useState(Date.now);
	const stamp = message.completedAt ?? message.timestamp;
	useEffect(() => {
		if (!stamp) return;
		const timer = window.setInterval(() => setNow(Date.now()), 60000);
		return () => window.clearInterval(timer);
	}, [stamp]);
	if (!stamp) return null;
	const date = new Date(stamp);
	const minutes = Math.floor((now - stamp) / 60000);
	const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	const label = minutes < 1 ? t("replyJustNow") : minutes < 60 ? relative.format(-minutes, "minute")
		: minutes < 1440 ? relative.format(-Math.floor(minutes / 60), "hour") : date.toLocaleDateString(locale);
	return <time dateTime={date.toISOString()} title={[message.model, message.thinkingLevel, date.toLocaleString(locale)].filter(Boolean).join(" · ")}>{label}</time>;
}

export function ReplyActions({ message, last, regenerate, branch }: {
	message: UiMessage;
	last: boolean;
	regenerate?: () => void;
	branch?: string;
}) {
	const { t } = useI18n();
	const text = useMemo(() => replyText(message), [message]);
	if (!text.trim() && !branch && !regenerate) return null;
	return <div className={"reply-actions" + (last ? " last" : "")}>
		<CopyButton text={text} description={t("copyAnswer")} />
		{regenerate && <button type="button" onClick={regenerate} title={t("changesRegenerate")} aria-label={t("changesRegenerate")}><FiRefreshCw aria-hidden="true" /></button>}
		{branch && message.entryId && <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("pi-tree-branch", {
			detail: { conversationId: branch, entryId: message.entryId },
		}))} title={t("branchReply")} aria-label={t("branchReply")}><FiGitBranch aria-hidden="true" /></button>}
		<ReplyTime message={message} />
	</div>;
}
