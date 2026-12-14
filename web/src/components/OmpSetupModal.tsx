import { useEffect, useState } from "react";
import { FiCpu, FiRefreshCw, FiX } from "react-icons/fi";
import { isTopDialog, useDialogFocus } from "../use-dialog-focus";
import { randomUuid } from "../uuid";
import { useT } from "../i18n";
import type { ClientMessage, ModelAccount, ServerMessage, UiState } from "../types";

type ModelRequest = Extract<ClientMessage, { type: "omp_configure_model" }>;
type AccountList = Extract<ServerMessage, { type: "logout_accounts" }>;
type Inspection = Pick<AccountList, "provider" | "conversationId" | "requestId"> & { result?: AccountList };

export function OmpSetupModal({ state, accounts, initialProvider, send, close }: { state: UiState; initialProvider?: string; accounts?: ModelAccount[]; send(msg: ClientMessage): boolean; close(): void }) {
	const t = useT();
	const ref = useDialogFocus<HTMLElement>();
	const [api, setApi] = useState<ModelRequest["api"]>("anthropic-messages");
	const [inspection, setInspection] = useState<Inspection>();
	const { conversationId } = state;
	const expandedProvider = inspection?.conversationId === conversationId ? inspection.provider : undefined;
	const result = inspection?.result;
	const runtime = state.omp!;
	const loggedInAccounts = (accounts ?? []).filter(a => a.loggedIn);

	useEffect(() => {
		const key = (e: KeyboardEvent) => { if (e.key === "Escape" && isTopDialog(ref.current)) close(); };
		document.addEventListener("keydown", key); return () => document.removeEventListener("keydown", key);
	}, [close, ref]);

	useEffect(() => {
		const onAccounts = (e: Event) => {
			const msg = (e as CustomEvent<AccountList>).detail;
			setInspection(current => current && msg.conversationId === current.conversationId && msg.requestId === current.requestId &&
				msg.provider === current.provider ? { ...current, result: msg } : current);
		};
		window.addEventListener("logout_accounts", onAccounts);
		return () => window.removeEventListener("logout_accounts", onAccounts);
	}, []);

	useEffect(() => {
		if (initialProvider && !state.wiki && accounts?.some(a => a.loggedIn && a.provider === initialProvider)) inspectProvider(initialProvider);
	}, [initialProvider, conversationId]);

	function inspectProvider(provider: string, credentialId?: number) {
		const query = { provider, conversationId, requestId: randomUuid() };
		const sent = credentialId === undefined ? send({ type: "list_logout_accounts", ...query }) :
			send({ type: "logout_provider", ...query, credentialId });
		setInspection(sent ? query : undefined);
	}

	return <div className="modal-backdrop">
		<section className="modal setup-modal" role="dialog" aria-modal="true" aria-labelledby="omp-setup-title" tabIndex={-1} ref={ref}>
			<div className="modal-head"><FiCpu aria-hidden="true" /><h2 id="omp-setup-title">{t("ompSetupTitle")}</h2><button type="button" className="icon-btn" aria-label={t("close")} onClick={close}><FiX /></button></div>
			<div className="modal-body"><p>{t("ompProfile")} · OMP {runtime.version}</p><code>{runtime.profile}</code>
			{!state.wiki && loggedInAccounts.length > 0 && <section className="omp-accounts-section">
				<h3>{t("ompConnectedAccounts")}</h3>
				<ul className="omp-accounts-list">{loggedInAccounts.map(account => <li key={account.provider}>
					<div className="omp-account-row">
						<span>{account.name}</span>
						<button type="button" className="btn" disabled={state.isStreaming} onClick={() => expandedProvider === account.provider ? setInspection(undefined) : inspectProvider(account.provider)}>{t(expandedProvider === account.provider ? "close" : "ompManageCredentials")}</button>
					</div>
					{expandedProvider === account.provider && <div className="omp-credentials-list">
						{!result ? <p>{t("loading")}</p> : result.error ? <p role="alert">{result.error} <button type="button" className="btn" onClick={() => inspectProvider(account.provider)}>{t("retry")}</button></p>
							: !result.accounts.length ? <p>{t("ompNoStoredCredentials")}</p> : result.accounts.map(cred => <div key={cred.credentialId} className="omp-credential-row">
							<span><strong>{cred.label}</strong>{cred.detail ? ` · ${cred.detail}` : ""} ({cred.type}){cred.active ? " ✓" : ""}</span>
							<button type="button" className="btn" disabled={state.isStreaming} onClick={() => inspectProvider(account.provider, cred.credentialId)}>{t("ompLogout")}</button>
						</div>)}
					</div>}
				</li>)}</ul>
			</section>}
			<form className="omp-provider-form" onSubmit={e => {
				e.preventDefault(); const f = e.currentTarget, data = new FormData(f);
				if (send({ type: "omp_configure_model", profile: String(data.get("profile")) as ModelRequest["profile"], conversationId: state.conversationId, provider: String(data.get("provider")), baseUrl: String(data.get("url")), modelId: String(data.get("modelId")), api, apiKey: String(data.get("key")) || undefined })) f.reset();
			}}>
				<label>{t("ompProfileTarget")}<select name="profile">{(state.wiki ? ["wiki"] : ["chat","wiki","ssh","playground"]).map(v => <option key={v} value={v}>{v === "chat" ? t("ompChatProfile") : v === "ssh" ? "SSH" : v === "wiki" ? "Wiki" : "Playground"}</option>)}</select></label>
				<label>{t("ompProviderName")}<input name="provider" required pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]*" maxLength={64} /></label>
				<label>API<select value={api} onChange={e => setApi(e.target.value as ModelRequest["api"])}>{["anthropic-messages","openai-completions","openai-responses"].map(v => <option key={v}>{v}</option>)}</select></label>
				<label>Base URL<input name="url" type="url" required /></label>
				<label>{t("modelIdReq")}<input name="modelId" required maxLength={240} /></label>
				<label>{t("apiKey")}<input name="key" type="password" placeholder={t("ompKeepProviderKey")} autoComplete="off" maxLength={8192} /></label>
				<button className="btn primary" disabled={state.isStreaming} type="submit">{t("save")}</button>
			</form>
			{state.errorMessage && <p role="status">{state.errorMessage}</p>}
			<button type="button" className="btn" onClick={() => send({ type: "omp_recheck" })}><FiRefreshCw /> {t("ompRecheck")}</button></div>
		</section>
	</div>;
}
