import { useEffect, useState } from "react";
import { FiCpu, FiRefreshCw, FiX } from "react-icons/fi";
import { isTopDialog, useDialogFocus } from "../use-dialog-focus";
import { useT } from "../i18n";
import type { ClientMessage, UiState } from "../types";

type ModelRequest = Extract<ClientMessage, { type: "omp_configure_model" }>;

export function OmpSetupModal({ state, send, close }: { state: UiState; send(msg: ClientMessage): boolean; close(): void }) {
	const t = useT();
	const ref = useDialogFocus<HTMLElement>();
	const [api, setApi] = useState<ModelRequest["api"]>("anthropic-messages");
	const runtime = state.omp!;
	useEffect(() => {
		const key = (e: KeyboardEvent) => { if (e.key === "Escape" && isTopDialog(ref.current)) close(); };
		document.addEventListener("keydown", key); return () => document.removeEventListener("keydown", key);
	}, [close, ref]);
	return <div className="modal-backdrop">
		<section className="modal setup-modal" role="dialog" aria-modal="true" aria-labelledby="omp-setup-title" tabIndex={-1} ref={ref}>
			<div className="modal-head"><FiCpu aria-hidden="true" /><h2 id="omp-setup-title">{t("ompSetupTitle")}</h2><button type="button" className="icon-btn" aria-label={t("close")} onClick={close}><FiX /></button></div>
			<div className="modal-body"><p>{t("ompProfile")} · OMP {runtime.version}</p><code>{runtime.profile}</code>
			<form className="omp-provider-form" onSubmit={e => {
				e.preventDefault(); const f = e.currentTarget, data = new FormData(f);
				if (send({ type: "omp_configure_model", profile: String(data.get("profile")) as ModelRequest["profile"], conversationId: state.conversationId, provider: String(data.get("provider")), baseUrl: String(data.get("url")), modelId: String(data.get("modelId")), api, apiKey: String(data.get("key")) })) f.reset();
			}}>
				<label>{t("ompProfileTarget")}<select name="profile">{(state.wiki ? ["wiki"] : ["chat","wiki","ssh","playground"]).map(v => <option key={v} value={v}>{v === "chat" ? t("ompChatProfile") : v === "ssh" ? "SSH" : v === "wiki" ? "Wiki" : "Playground"}</option>)}</select></label>
				<label>{t("ompProviderName")}<input name="provider" required pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]*" maxLength={64} /></label>
				<label>API<select value={api} onChange={e => setApi(e.target.value as ModelRequest["api"])}>{["anthropic-messages","openai-completions","openai-responses"].map(v => <option key={v}>{v}</option>)}</select></label>
				<label>Base URL<input name="url" type="url" required /></label>
				<label>{t("modelIdReq")}<input name="modelId" required maxLength={240} /></label>
				<label>{t("apiKey")}<input name="key" type="password" required autoComplete="off" maxLength={8192} /></label>
				<button className="btn primary" disabled={state.isStreaming} type="submit">{t("save")}</button>
			</form>
			{state.errorMessage && <p role="status">{state.errorMessage}</p>}
			<button type="button" className="btn" onClick={() => send({ type: "omp_recheck" })}><FiRefreshCw /> {t("ompRecheck")}</button></div>
		</section>
	</div>;
}
