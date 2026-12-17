import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { wikiComparison } from "../../../server/wiki-history";
import { copyText } from "../clipboard";
import { useT } from "../i18n";
import type { WikiDocumentContent } from "../types";
import { wikiRequest } from "../wiki-api";
import { WikiDialog } from "./WikiDialog";

function CompareVersions({ draft, disk }: { draft: string; disk: string }) {
	const t = useT();
	const panel = useRef<HTMLElement>(null);
	const { count, parts, approximate } = useMemo(() => wikiComparison(draft, disk), [draft, disk]);
	const [selected, setSelected] = useState(1);
	const current = Math.min(count, selected);
	useLayoutEffect(() => {
		for (const mark of panel.current?.querySelectorAll('mark[aria-current="true"]') ?? []) {
			mark.scrollIntoView({ block: "center" });
		}
	}, [current, parts]);
	return <>
		{count > 1 && <header className="wiki-compare-nav">
			<span role="status">{t("wikiChangeNumber", { current, count })}</span>
			<div>
				<button onClick={() => setSelected(current === 1 ? count : current - 1)}>{t("wikiChangePrevious")}</button>
				<button onClick={() => setSelected(current === count ? 1 : current + 1)}>{t("wikiChangeNext")}</button>
			</div>
		</header>}
		{(approximate || !count) && <p role="status">{t(approximate ? "wikiCompareLimited" : "wikiCompareEqual")}</p>}
		<section className="wiki-compare" ref={panel}>
			{(["before", "after"] as const).map(side => {
				const label = t(side === "before" ? "wikiMyDraft" : "wikiDiskVersion");
				return <section key={side}><h3>{label}</h3>
					<pre tabIndex={0} aria-label={label}>{parts.map(part => part.change
						? <mark key={part.change} aria-current={part.change === current}>{part[side]}</mark>
						: part[side])}</pre>
				</section>;
			})}
		</section>
	</>;
}

export function WikiConflict({ cwd, path, draft, busy, onReload, onKeep }: {
	cwd: string; path: string; draft: string; busy: boolean;
	onReload: (latest: WikiDocumentContent) => void; onKeep: (latest: WikiDocumentContent) => Promise<boolean>;
}) {
	const t = useT();
	const [modal, setModal] = useState<"compare" | "discard" | null>(null);
	const [reviewed, setReviewed] = useState<WikiDocumentContent>();
	const [pending, setPending] = useState(false);
	const [message, setMessage] = useState("");
	const read = useRef<AbortController | null>(null);
	useLayoutEffect(() => () => read.current?.abort(), []);
	const close = () => { read.current?.abort(); setModal(null); setPending(false); };
	const resolve = async (action: "keep" | "compare" | "discard") => {
		if (busy || pending) return;
		const controller = new AbortController();
		read.current = controller;
		setPending(true); setMessage("");
		try {
			const latest = await wikiRequest<WikiDocumentContent>(cwd, "document-content", { path }, controller.signal);
			if (controller.signal.aborted) return;
			if (latest.text === undefined || (action === "keep" && !latest.editable)) { setMessage(t("wikiConflictReadOnly")); return; }
			if (action === "discard") { onReload(latest); return; }
			setReviewed(latest);
			if (action === "compare") { setModal("compare"); return; }
			if (reviewed && reviewed.version !== latest.version) { setMessage(t("wikiDiskChangedAgain")); return; }
			// A further edit between this read and the write is still protected by the server's version check.
			if (!await onKeep(latest) && !controller.signal.aborted) setMessage(t("wikiConflictWriteFailed"));
		} catch {
			if (!controller.signal.aborted) setMessage(t("wikiReadFailedDraftSafe"));
		} finally {
			if (!controller.signal.aborted) setPending(false);
		}
	};
	const compare = modal === "compare";
	const title = t(compare ? "wikiCompareVersions" : "wikiDiscardReload");
	return <>
		<div className="wiki-conflict">
			<span role="alert">{message || t("wikiExternalChanged")}</span>
			<button disabled={busy || pending} onClick={() => void resolve("compare")}>{t("wikiCompareVersions")}</button>
			<button onClick={e => void copyText(draft, e.currentTarget.ownerDocument).then(() => setMessage(t("copied")), () => setMessage(t("copyFailed")))}>{t("wikiCopyDraft")}</button>
			<button disabled={busy || pending} onClick={() => void resolve("keep")}>{t("wikiKeepMine")}</button>
			<button disabled={busy || pending} onClick={() => { setMessage(""); setModal("discard"); }}>{t("wikiDiscardReload")}</button>
		</div>
		{modal && <WikiDialog label={title} className={`wiki-confirm ${compare ? "is-comparing" : ""}`} onClose={close}>
			<h2>{title}</h2>
			{compare ? <CompareVersions draft={draft} disk={reviewed?.text ?? ""} /> : <p>{t("wikiDiscardNotice")}</p>}
			{message && <p role="alert">{message}</p>}
			<div>
				<button onClick={close}>{t(compare ? "close" : "cancel")}</button>
				{!compare && <button disabled={busy || pending} onClick={() => void resolve("discard")}>{t("wikiConfirmDiscard")}</button>}
			</div>
		</WikiDialog>}
	</>;
}
