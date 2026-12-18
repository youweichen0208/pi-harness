import { useEffect, useState } from "react";
import { FiChevronRight, FiCpu, FiX } from "react-icons/fi";
import { useT } from "../i18n";
import { isTopDialog, useDialogFocus } from "../use-dialog-focus";
import type { ClientMessage, UiSettingsState, UiState } from "../types";
import { AppearancePanel } from "./AppearancePanel";

type Tab = "runtime" | "prompt" | "appearance";
export function SettingsModal({ chat, send, onClose, onModels, initialTab }: {
	chat: { state: UiState | null; settings: UiSettingsState | null };
	send: (message: ClientMessage) => boolean;
	onClose(): void;
	onModels(): void;
	initialTab?: Tab;
}) {
	const t = useT(), ref = useDialogFocus();
	const [tab, setTab] = useState<Tab>(initialTab ?? "runtime");
	useEffect(() => {
		const key = (e: KeyboardEvent) => { if (e.key === "Escape" && isTopDialog(ref.current)) onClose(); };
		document.addEventListener("keydown", key); return () => document.removeEventListener("keydown", key);
	}, [ref, onClose]);
	const state = chat.state, runtime = state?.runtime;
	useEffect(() => { send({ type: "get_settings" }); }, [send, state?.conversationId, runtime?.runtimeId]);
	const prompt = runtime?.runtimeId && chat.settings?.runtimeId === runtime.runtimeId
		? chat.settings.effectiveSystemPrompt : undefined;
	const tabs = { runtime: "Pi", prompt: t("settingsSystemPrompt"), appearance: t("settingsAppearance") };
	return <div className="modal-backdrop" onClick={onClose}><div ref={ref} role="dialog" aria-modal="true" aria-label={t("settingsTitle")} tabIndex={-1} className="modal settings-modal" onClick={e => e.stopPropagation()}>
		<div className="modal-head"><button className="icon-btn" aria-label={t("close")} onClick={onClose}><FiX /></button></div>
		<div className="settings-layout"><nav className="settings-rail"><h2>{t("settingsTitle")}</h2>{(Object.keys(tabs) as Tab[]).map(key => <button key={key} className={`settings-tab${key === tab ? " active" : ""}`} aria-current={key === tab ? "page" : undefined} onClick={() => setTab(key)}><span className="settings-tab-label">{tabs[key]}</span></button>)}</nav>
		<div className="modal-body"><div className="set-section">
		{tab === "runtime" && runtime && <div className="runtime-settings">
			<div className="settings-page-heading"><h2>Pi {runtime.version}</h2></div>
			<button type="button" className="runtime-model-link" onClick={onModels}>
				<FiCpu aria-hidden="true" />
				<span><strong>{t("modelSetup")}</strong><small>{t("modelSetupNote")}</small></span>
				<FiChevronRight aria-hidden="true" />
			</button>
			<dl><dt>{t("piProfile")}</dt><dd><code>{runtime.profile}</code></dd>
			{runtime.startupMs !== undefined && <><dt>{t("piStartup")}</dt><dd>{runtime.startupMs} ms</dd></>}
			<dt>{t("modelIdentifier")}</dt><dd>{state?.model ? state.model.provider + "/" + state.model.id : t("modelNoSelection")}</dd></dl>
			{state?.errorMessage && <p role="status">{state.errorMessage}</p>}
			{state && runtime.permissions && (["browserGlobal","desktop"] as const).map(key => <label key={key}><input type="checkbox" checked={runtime.permissions![key]} onChange={e => send({ type: "pi_permission", conversationId: state.conversationId, key, enabled: e.target.checked, version: runtime.permissions!.version })} />{t(key === "desktop" ? "piDesktop" : "piBrowserGlobal")}</label>)}
			<h3>{t("piTools")}</h3><ul>{state?.tools.map(name => <li key={name}><code>{name}</code></li>)}</ul>
		</div>}
		{tab === "prompt" && <pre>{prompt || t(state?.wiki || runtime?.readOnly || runtime?.tui || runtime?.needsModel ? "systemPromptUnavailable" : "loading")}</pre>}
		{tab === "appearance" && <AppearancePanel fullTools={!!chat.settings?.toolsWrap} onFullToolsChange={toolsWrap => send({ type: "set_settings", toolsWrap })} fullThinking={!!chat.settings?.thinkingWrap} onFullThinkingChange={thinkingWrap => send({ type: "set_settings", thinkingWrap })} />}
		</div></div></div>
	</div></div>;
}
