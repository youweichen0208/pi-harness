import { useEffect } from "react";
import { FiActivity, FiMinimize2, FiStopCircle, FiX } from "react-icons/fi";
import { useT } from "../i18n";
import type { ClientMessage, PromptResult, UiState } from "../types";
import { isTopDialog, useDialogFocus } from "../use-dialog-focus";
import { PiSessionActions } from "./PiSessionActions";

export type ActivityControl = "session";
type Action = Extract<ClientMessage, { type: "pi_activity" }>["action"];

export function ActivityDialog({ state, section, select, connected, send, promptResult }: {
	state: UiState;
	section?: ActivityControl;
	select: (section?: ActivityControl) => void;
	connected: boolean;
	send: (message: ClientMessage) => boolean;
	promptResult: PromptResult | null;
}) {
	const t = useT(), id = state.conversationId, a = state.activity;
	const ref = useDialogFocus(!!section && !!a);
	const close = () => select(undefined);
	const action = (action: Action) => send({ type: "pi_activity", conversationId: id, action });
	useEffect(() => {
		if (section && connected) send({ type: "pi_activity", action: "refresh", conversationId: id });
	}, [section, connected, id, send]);
	useEffect(() => {
		if (!section) return;
		const escape = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !isTopDialog(ref.current)) return;
			event.preventDefault();
			select(undefined);
		};
		document.addEventListener("keydown", escape);
		return () => document.removeEventListener("keydown", escape);
	}, [section, ref, select]);
	if (!a) return null;
	return <div hidden={!section} className={section ? "modal-backdrop" : undefined} onClick={close}>
		<div ref={ref} role={section ? "dialog" : undefined} aria-modal={section ? true : undefined} aria-label={t("activitySession")} tabIndex={-1}
			className={section ? "modal activity-dialog" : undefined} onClick={e => e.stopPropagation()}>
			<div className="modal-head">
				<h2>{t("activitySession")}</h2>
				<button className="icon-btn" type="button" aria-label={t("close")} onClick={close}><FiX /></button>
			</div>
			<div className={section ? "modal-body pi-activity" : undefined}>
				<section data-section="session" hidden={section !== "session"}>
					<div className="activity-body">
						<div className="activity-commands">
							<button disabled={!connected || state.isStreaming || state.runtime?.bashRunning} onClick={() => action("compact")}><FiMinimize2 />{t("piCompact")}</button>
							{a.retrying && <button disabled={!connected} onClick={() => action("abort_retry")}><FiStopCircle />{t("piAbortRetry")}</button>}
						</div>
						<PiSessionActions key={"actions-" + id} state={state} promptResult={promptResult} connected={connected} send={send} />
						<details className="pi-options">
							<summary><FiActivity />{t("piEvents")}{!!a.events.length && <small>{a.events.length}</small>}</summary>
							{a.events.length ? <ol className="activity-events">{[...a.events].reverse().map((e,i) => <li key={i}><time>{new Date(e.at).toLocaleTimeString()}</time><code>{e.name}</code></li>)}</ol> : <p className="pi-note">{t("piActivityEmpty")}</p>}
						</details>
					</div>
				</section>
			</div>
		</div>
	</div>;
}
