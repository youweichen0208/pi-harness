import { useState } from "react";
import { FiDownload, FiMusic, FiPlus } from "react-icons/fi";
import { useT } from "../i18n";
import { queueTreeDraft } from "../tree-events";
import type { UiAudioBlock } from "../types";
import { randomUuid } from "../uuid";

export function MessageAudio({ block }: { block: UiAudioBlock }) {
	const t = useT();
	const [failed, setFailed] = useState("");
	const { name, url, mimeType, size, audioRef, durationSeconds, unavailable } = block;
	if (!url || !audioRef || unavailable) return <span className="trunc-note" role="status">
		{t(unavailable === "size" ? "audioTooLarge" : unavailable === "format" ? "audioFormat" : "audioUnavailable")}
	</span>;
	const label = typeof durationSeconds === "number" ? `${Math.floor(durationSeconds / 60)}:${String(Math.floor(durationSeconds % 60)).padStart(2, "0")}` : "";
	return <figure className="message-audio">
		<figcaption>
			<FiMusic aria-hidden="true" />
			<span title={name}>{name}</span>
			{label && <time>{label}</time>}
			<a className="icon-btn" href={url + "&download=1"} download={name} title={t("audioDownload")} aria-label={t("audioDownload")}><FiDownload /></a>
			<button type="button" className="icon-btn" title={t("audioAttach")} aria-label={t("audioAttach")} onClick={() =>
				queueTreeDraft({ id: randomUuid(), conversationId: audioRef.conversationId, text: "",
					attachments: [{ path: "", name, mimeType, size, audioRef }] })}><FiPlus /></button>
		</figcaption>
		<audio controls preload="none" aria-label={name} src={url} onError={() => setFailed(url)} onCanPlay={() => setFailed("")} />
		{failed === url && <span role="status">{t("audioPlaybackFailed")}</span>}
	</figure>;
}
