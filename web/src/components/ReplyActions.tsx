import { CopyButton } from "./copy-button";
import { isProcessNarration } from "../command-reading";
import { FiRefreshCw } from "react-icons/fi";
import { useT } from "../i18n";
import type { UiMessage } from "../types";

export function ReplyActions({ message, last, regenerate }: { message: UiMessage; last: boolean; regenerate?: () => void }) {
	const t = useT();
	const text = message.content.map(block => block.type === "text" ? block.text : "").join("\n");
	if (!text.trim() || message.content.some(block => block.type === "toolCall") || (!last && isProcessNarration(text))) return null;
	return <div className={`reply-actions ${last ? "last" : ""}`}>
		<CopyButton text={text} description={t("copyAnswer")} />
		{regenerate && <button type="button" onClick={regenerate} title={t("changesRegenerate")} aria-label={t("changesRegenerate")}><FiRefreshCw aria-hidden="true" /></button>}
	</div>;
}
