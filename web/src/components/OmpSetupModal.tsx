import { useEffect, useState } from "react";
import { FiCpu, FiX } from "react-icons/fi";
import { isTopDialog, useDialogFocus } from "../use-dialog-focus";
import { randomUuid } from "../uuid";
import { preview } from "../preview";
import { useT } from "../i18n";
import type { ClientMessage, ModelAccount, ModelInfo, ServerMessage, UiState } from "../types";
import type { Notice } from "../notices";
import { ModelSetupForm } from "./ModelSetupForm";
import type { ModelRequest } from "../model-setup";

type AccountList = Extract<ServerMessage, { type: "logout_accounts" }>;
type Inspection = Pick<AccountList, "provider" | "conversationId" | "requestId"> & { result?: AccountList };

export function OmpSetupModal({ state, accounts, initialProvider, initialProfile, send, close, models, notices }: {
	state: UiState; models: ModelInfo[]; notices: Notice[]; initialProvider?: string; initialProfile?: ModelRequest["profile"];
	accounts?: ModelAccount[]; send(msg: ClientMessage): boolean; close(): void;
}) {
	const t = useT();
	const ref = useDialogFocus<HTMLElement>();
	const [inspection, setInspection] = useState<Inspection>();
	const { conversationId } = state;
	const expandedProvider = inspection?.conversationId === conversationId ? inspection.provider : undefined;
	const result = inspection?.result;
	const runtime = state.runtime!;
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

	return <div className="modal-backdrop model-backdrop">
		<section className="modal setup-modal" role="dialog" aria-modal="true" aria-labelledby="omp-setup-title" tabIndex={-1} ref={ref}>
			<div className="modal-head">
				<FiCpu aria-hidden="true" /><h2 id="omp-setup-title">{t("modelSetup")}</h2>
				<span className="model-sharing">{t(preview.wiki ? "modelSharing" : "previewModelSharing")}</span>
				<button type="button" className="icon-btn" aria-label={t("close")} onClick={close}><FiX /></button>
			</div>
			<ModelSetupForm state={state} models={models} notices={notices} send={send} close={close} initialProfile={initialProfile}>
				{state.wiki && state.runtime?.wikiUsesChatModel && state.model && <p>{t("wikiUsingChatModel", { model: state.model.name })}</p>}
				{!state.wiki && loggedInAccounts.length > 0 && <section className="omp-accounts-section">
					<h3>{t("ompConnectedAccounts")}</h3>
					<ul className="omp-accounts-list">{loggedInAccounts.map(account => <li key={account.provider}>
						<div className="omp-account-row">
							<span>{account.name}</span>
							<button type="button" className="btn" aria-expanded={expandedProvider === account.provider} disabled={state.isStreaming} onClick={() => expandedProvider === account.provider ? setInspection(undefined) : inspectProvider(account.provider)}>{t(expandedProvider === account.provider ? "close" : "ompManageCredentials")}</button>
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
				{state.errorMessage && <p role="status">{state.wiki && runtime.needsModel ? t("wikiModelRequired") : state.errorMessage}</p>}
				<details className="model-runtime">
					<summary>{t("ompProfile")} · Pi {runtime.version}</summary>
					<code>{runtime.profile}</code>
				</details>
			</ModelSetupForm>
		</section>
	</div>;
}
