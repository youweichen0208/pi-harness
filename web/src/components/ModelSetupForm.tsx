import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { FiCheck, FiEye, FiEyeOff, FiPlus, FiX } from "react-icons/fi";
import { useT } from "../i18n";
import { modelEndpoint, modelIdList, modelTemplate, MODEL_PROTOCOLS, type ModelApi, type ServiceTemplate, type ModelRequest } from "../model-setup";
import type { Notice } from "../notices";
import { playgroundChatRequest, refreshPlaygroundModels, usePlaygroundChat } from "../playground-chat-store";
import type { ClientMessage, ModelInfo, PiConfiguredProvider, UiState } from "../types";
import { ModelCatalog, ModelTestResult, TestModelButton, useModelTests, type ModelTests } from "./ModelCatalog";

type Profile = NonNullable<ModelRequest["profile"]>;
type Target = { provider: string; modelIds: string[] };
type Pending = { models: ModelInfo[]; notices: Notice[]; target?: Target };
type Feedback = { error?: boolean; text: string; saved?: Target };
const presets = { custom: "modelCustom", bailian: "modelBailian", official: "modelOfficial" } as const;

function formValues(preset: ServiceTemplate, api: ModelApi) {
	const { modelId, ...connection } = modelTemplate(preset, api);
	return { ...connection, modelIds: [modelId] };
}

function ModelRows({ ids, update, invalid, placeholder, tests, test }: {
	tests: ModelTests; test(index: number): void;
	ids: string[]; update(ids: string[]): void; invalid?: string; placeholder: string;
}) {
	const t = useT();
	const list = useRef<HTMLDivElement>(null);
	const focusRow = useRef<number | null>(null);
	useLayoutEffect(() => {
		if (focusRow.current === null) return;
		list.current?.querySelectorAll("input")[focusRow.current]?.focus();
		focusRow.current = null;
	}, [ids]);

	function add() {
		const blank = ids.findIndex(id => !id.trim());
		if (blank >= 0) {
			list.current?.querySelectorAll("input")[blank]?.focus();
			return;
		}
		focusRow.current = ids.length;
		update([...ids, ""]);
	}

	return <div className="model-field model-ids" role="group" aria-labelledby="model-ids-label">
		<div className="model-ids-head">
			<span id="model-ids-label">{t("modelIdentifier")}</span>
			<button type="button" onClick={add}><FiPlus aria-hidden="true" />{t("modelAddId")}</button>
		</div>
		<div className="model-id-list" ref={list}>
			{ids.map((id, index) => <div className="model-id-entry" key={index}>
				<div className="model-id-row">
					<span aria-hidden="true">{index + 1}</span>
					<input name="modelId" id={`model-id-${index}`} autoComplete="off" spellCheck={false}
						aria-label={t("modelIdentifier") + " " + (index + 1)} aria-describedby="model-ids-tip"
						aria-invalid={invalid === "model-id-" + index || undefined} aria-errormessage={invalid === "model-id-" + index ? "model-feedback" : undefined}
						placeholder={index === 0 ? placeholder : t("modelIdentifier")} value={id}
						onChange={event => update(ids.map((value, i) => i === index ? event.target.value : value))}
						onKeyDown={event => {
							if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
							event.preventDefault();
							if (index < ids.length - 1) list.current?.querySelectorAll("input")[index + 1]?.focus();
							else add();
						}}
						onPaste={event => {
							const text = event.clipboardData.getData("text/plain");
							if (!/[,，\r\n\t]/.test(text)) return;
							event.preventDefault();
							const pasted = modelIdList([text]);
							if (!pasted.length) return;
							const { selectionStart, selectionEnd } = event.currentTarget;
							const replace = !id.trim() || selectionStart === 0 && selectionEnd === id.length;
							const next = modelIdList([...ids.slice(0, replace ? index : index + 1), ...pasted, ...ids.slice(index + 1)]);
							focusRow.current = next.indexOf(pasted[pasted.length - 1]);
							update(next);
						}} />
					<TestModelButton tests={tests} modelId={id.trim() || t("modelIdentifier")} row={"draft:" + index}
						disabled={modelIdList([id]).length !== 1} onClick={() => test(index)} />
					{ids.length > 1 && <button type="button" aria-label={t("modelRemoveId", { n: index + 1 })} onClick={() => {
						focusRow.current = Math.min(index, ids.length - 2);
						update(ids.filter((_, i) => i !== index));
					}}><FiX aria-hidden="true" /></button>}
				</div>
				<ModelTestResult tests={tests} row={"draft:" + index} />
			</div>)}
		</div>
		<small id="model-ids-tip">{t("modelListHint")}</small>
	</div>;
}

function UseInPlayground({ modelId, close }: { modelId: string; close(): void }) {
	const t = useT();
	const { state, connected, pending, switching } = usePlaygroundChat();
	const model = state?.models.find(m => m.provider + "/" + m.id === modelId);
	if (!model || modelId === state?.model?.provider + "/" + state?.model?.id) return null;
	return <button type="button" disabled={!connected || !!pending || !!switching || state?.running} onClick={() => {
		playgroundChatRequest("model", { model: { provider: model.provider, id: model.id } });
		close();
	}}>{t("modelUseInPlayground")}</button>;
}

export function ModelSetupForm({ state, send, close, notices, models, children, initialProfile }: {
	initialProfile?: Profile;
	state: UiState; send(msg: ClientMessage): boolean; close(): void; models: ModelInfo[]; notices: Notice[]; children: ReactNode;
}) {
	const t = useT();
	const form = useRef<HTMLFormElement>(null);
	const key = useRef<HTMLInputElement>(null);
	const tests = useModelTests(state.conversationId, send);
	const [revealed, setRevealed] = useState(false);
	const [api, setApi] = useState<ModelApi>("anthropic-messages");
	const [preset, setPreset] = useState<ServiceTemplate>("custom");
	const [fields, setFields] = useState(() => formValues(preset, api));
	const fromPlayground = !state.wiki && initialProfile === "playground";
	const [pending, setPending] = useState<Pending>();
	const [feedback, setFeedback] = useState<Feedback>();
	const [selected, setSelected] = useState("");
	const [invalid, setInvalid] = useState<string>();
	const endpoint = modelEndpoint(fields.baseUrl, api);
	// The file-backed catalog can arrive before the native session is ready.
	// First-launch setup must remain available when no model is configured.
	const starting = !state.runtime?.ready && !state.runtime?.needsModel && !state.errorMessage;
	const busy = !!pending || state.isStreaming || starting;
	const saved = feedback?.saved;
	const available = saved && saved.provider + "/" + selected;

	// Registration reopens the active profile. Only acknowledge a save once
	// every requested ID is visible to the native model picker.
	useEffect(() => {
		if (!pending) return;
		const { target } = pending;
		const fresh = notices.filter(n => !pending.notices.includes(n));
		const problem = fresh.find(n => n.level === "error");
		if (problem) {
			const code = problem.text === "Wait for this conversation to be idle" ? "modelWaitIdle"
				: problem.text === "Enter an API key for a new provider" ? "modelKeyNeeded"
				: problem.text === "Choose a new provider name for a different endpoint or API" ? "modelConflict" : "modelConfigFailed";
			setFeedback({ error: true, text: t(code) });
			setInvalid(code === "modelKeyNeeded" ? "key" : code === "modelConflict" ? "provider" : undefined);
		} else if (!target && models !== pending.models) {
			setFeedback({ text: t("modelReadyCount", { count: models.length }) });
		} else if (target && models !== pending.models) {
			const catalog = new Set(models.map(m => m.id));
			if (!target.modelIds.every(id => catalog.has(target.provider + "/" + id))) return;
			refreshPlaygroundModels();
			window.dispatchEvent(new Event("pi:ssh-model-saved"));
			setSelected(target.modelIds[0]);
			setFeedback({ text: target.modelIds.length === 1 ? t("modelSaved", { model: target.modelIds[0] })
				: t("modelsSaved", { count: target.modelIds.length }), saved: target });
		} else return;
		setPending(undefined);
	}, [pending, models, notices, t]);
	useEffect(() => {
		if (!pending) return;
		const timer = setTimeout(() => {
			setPending(undefined);
			setFeedback({ error: true, text: t(pending.target ? "modelNotConfirmed" : "modelRecheckFailed") });
		}, 20000);
		return () => clearTimeout(timer);
	}, [pending, t]);

	function clearKey() {
		if (key.current) key.current.value = "";
		setRevealed(false);
	}

	function choose(next: ServiceTemplate, protocol: ModelApi) {
		const nextFields = formValues(next, protocol);
		if (next === preset) {
			// Keep manually supplied fields, switching only the generated defaults.
			const previous = modelTemplate(preset, api);
			for (const name of ["provider", "baseUrl"] as const) {
				if (fields[name] !== previous[name]) nextFields[name] = fields[name];
			}
			if (fields.modelIds.length > 1 || fields.modelIds[0] !== previous.modelId) nextFields.modelIds = fields.modelIds;
		}
		clearKey();
		tests.clear();
		setFeedback(undefined);
		setInvalid(undefined);
		setPreset(next);
		setApi(protocol);
		setFields(nextFields);
	}

	function load(connection: PiConfiguredProvider, id: string) {
		clearKey();
		tests.clear();
		setFeedback(undefined);
		setInvalid(undefined);
		setPreset("custom");
		setApi(connection.api);
		setFields({ provider: connection.provider, baseUrl: connection.baseUrl, modelIds: [id] });
		form.current?.querySelector<HTMLElement>(".model-form-scroll")?.scrollTo(0, 0);
		if (window.matchMedia("(max-width: 760px)").matches) form.current?.querySelector(".model-fields")?.scrollIntoView({ block: "nearest" });
	}

	function validate(index?: number) {
		const fail = (name: string, text: string) => {
			setInvalid(name);
			setFeedback({ error: true, text });
			form.current?.querySelector<HTMLInputElement>(`input[name="${name}"], input[id="${name}"]`)?.focus();
		};
		const provider = fields.provider.trim(), modelIds = modelIdList(index === undefined ? fields.modelIds : [fields.modelIds[index]]);
		const apiKey = key.current?.value.trim() || undefined;
		if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(provider) || ["constructor", "prototype"].includes(provider)) return fail("provider", t("modelProviderHint"));
		if (!modelIds.length) return fail("model-id-" + (index ?? 0), t("modelProtocolHint"));
		const badRow = fields.modelIds.findIndex((row, i) => (index === undefined || index === i) && modelIdList([row]).some(id => id.length > 240 || /[\x00-\x1f]/.test(id)));
		if (badRow >= 0) return fail("model-id-" + badRow, t("modelIdInvalid", { n: badRow + 1 }));
		if (!endpoint) return fail("url", t("modelAddressHint"));
		if (apiKey && (/^[!$]/.test(apiKey) || /^[A-Z_][A-Z0-9_]*_(KEY|TOKEN|SECRET)$/.test(apiKey))) return fail("key", t("modelKeyFormat"));
		return { provider, modelIds, baseUrl: endpoint.baseUrl, apiKey };
	}

	function test(index: number) {
		const values = validate(index);
		if (!values) return;
		const { provider, baseUrl, apiKey, modelIds } = values;
		setFeedback(undefined);
		setInvalid(undefined);
		tests.run("draft:" + index, { provider, modelId: modelIds[0], connection: { api, baseUrl, apiKey } });
	}

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy || tests.pending !== undefined) return;
		const values = validate();
		if (!values) return;
		const { provider, modelIds, baseUrl, apiKey } = values;
		const target = { provider, modelIds };
		const selection = modelIds.length === 1 ? { modelId: modelIds[0] } : { modelIds };
		if (!send({ type: "pi_configure_model", profile: "all", provider, ...selection, conversationId: state.conversationId, baseUrl, api, apiKey })) {
			setFeedback({ error: true, text: t("modelConfigFailed") });
			return;
		}
		clearKey();
		setFeedback(undefined);
		setInvalid(undefined);
		tests.clear(true);
		setFields({ provider, modelIds, baseUrl });
		setPending({ models, notices, target });
	}

	const validation = (name: string) => invalid === name ? { "aria-invalid": true, "aria-errormessage": "model-feedback" } : {};
	return <form ref={form} className="pi-provider-form" noValidate onSubmit={submit} aria-busy={!!pending}>
		<div className="model-setup-body">
			<ModelCatalog models={models} current={state.model ? state.model.provider + "/" + state.model.id : undefined}
				selected={fields.modelIds.length === 1 ? fields.provider + "/" + fields.modelIds[0] : undefined}
				conversationId={state.conversationId} send={send} tests={tests} choose={load} busy={!!pending}
				refreshing={!!pending && !pending.target} refresh={() => {
					if (send({ type: "pi_recheck" })) { setFeedback(undefined); setInvalid(undefined); setPending({ models, notices }); }
				}} />
			<div className="model-form-scroll">
				<fieldset className="model-fields" disabled={!!pending} onChange={() => { tests.clear(); setFeedback(undefined); setInvalid(undefined); }}>
					<div className="model-protocol-head">
						<span id="model-protocol-label">{t("modelProtocol")}</span>
					</div>
					<div className="model-protocols" role="radiogroup" aria-labelledby="model-protocol-label">
						{(Object.keys(MODEL_PROTOCOLS) as ModelApi[]).map(value => {
							const protocol = MODEL_PROTOCOLS[value];
							return <label key={value}>
								<input name="api" type="radio" value={value} checked={api === value} onChange={() => choose(preset, value)} />
								<span>{protocol.title}</span><small>{protocol.detail}</small>
								<FiCheck aria-hidden="true" />
							</label>;
						})}
					</div>
					<div className="service-templates" role="group" aria-label={t("serviceTemplate")}>
						{(Object.keys(presets) as ServiceTemplate[]).map(value => <button type="button" key={value} data-preset={value} aria-pressed={preset === value}
							onClick={() => { if (value !== preset) choose(value, api); }}>{t(presets[value])}</button>)}
					</div>
					{preset === "bailian" && <p className="model-field-hint">{t("modelBailianHint")}</p>}
					<div className="model-field-pair">
						<label>{t("modelProviderId")}
							<input name="provider" autoComplete="off" required spellCheck={false} maxLength={64} placeholder="my-provider" value={fields.provider} {...validation("provider")}
								onChange={event => { clearKey(); setFields({ ...fields, provider: event.target.value }); }} />
						</label>
						<label>Base URL
							<input name="url" type="url" required spellCheck={false} autoComplete="off" placeholder={modelTemplate("official", api).baseUrl}
								value={fields.baseUrl} {...validation("url")} onChange={event => { clearKey(); setFields({ ...fields, baseUrl: event.target.value }); }} />
						</label>
					</div>
					{endpoint && <small className="model-route" aria-label={t("modelRoutePreview")}><code>POST</code> {endpoint.requestUrl}</small>}
					<div className="model-field">
						<label htmlFor="model-api-key">{t("apiKey")}</label>
						<div className="model-key">
							<input id="model-api-key" name="key" ref={key} type={revealed ? "text" : "password"} maxLength={8192} placeholder="sk-…" spellCheck={false} autoComplete="off"
								aria-describedby="model-key-tip" {...validation("key")} />
							<button type="button" aria-label={t(revealed ? "modelHideKey" : "modelShowKey")} onClick={() => setRevealed(!revealed)}>{revealed ? <FiEyeOff /> : <FiEye />}</button>
						</div>
						<small id="model-key-tip">{t("modelKeyTip")}</small>
					</div>
					<ModelRows tests={tests} test={test} ids={fields.modelIds} invalid={invalid} placeholder={preset === "official" ? t("modelIdentifier") : "qwen3.6-plus"} update={modelIds => {
						tests.clear();
						setFields({ ...fields, modelIds });
						setFeedback(undefined);
						setInvalid(undefined);
					}} />
				</fieldset>
				{children}
			</div>
		</div>
		{feedback && <div id="model-feedback" role={feedback.error ? "alert" : "status"} className="model-feedback">
			<span>{feedback.text}</span>
			{saved && saved.modelIds.length > 1 && <select aria-label={t("modelSavedChoice")} value={selected} onChange={event => setSelected(event.target.value)}>
				{saved.modelIds.map(id => <option key={id} value={id}>{id}</option>)}
			</select>}
			{available && fromPlayground && <UseInPlayground modelId={available} close={close} />}
			{available && !fromPlayground && initialProfile !== "ssh" && available !== state.model?.provider + "/" + state.model?.id && <button type="button" disabled={busy} onClick={() => {
				if (send({ type: "set_model", conversationId: state.conversationId, modelId: available })) close();
			}}>{t("modelUseNow")}</button>}
		</div>}
		{!pending && (state.isStreaming || starting) && <div className="model-feedback" role="status">{t(starting ? "loadingSession" : "modelWaitIdle")}</div>}
		<footer className="model-form-actions">
			<small>{t("modelTestHint")}</small>
			<button className="btn primary" disabled={busy || tests.pending !== undefined} type="submit">{pending?.target ? t("modelSavePending") : t("save")}</button>
		</footer>
	</form>;
}
