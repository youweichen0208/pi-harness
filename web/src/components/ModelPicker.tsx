import { ThinkingLabel } from "./ThinkingLabel";
import { UiIcon } from "./UiIcon";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { FiAlertCircle, FiCpu, FiSearch } from "react-icons/fi";
import { LuBrain } from "react-icons/lu";
import type { ClientMessage, ModelInfo, ServerMessage, UiState } from "../types";
import { Dropdown, DropdownItem } from "./Dropdown";
import { useT } from "../i18n";
import { randomUuid } from "../uuid";

/** Messages this component sends (a subset shared by TopBar and ChatInput). */
export type ModelPickerMsg =
	| Extract<ClientMessage, { type: "login_provider" }>
	| Extract<ClientMessage, { type: "list_logout_accounts" }>
	| Extract<ClientMessage, { type: "logout_provider" }>
	| Extract<ClientMessage, { type: "omp_model_picker" }>
	| { type: "list_models" }
	| Extract<ClientMessage, { type: "set_thinking" | "set_model" | "set_cache_warming" }>
	| Extract<ClientMessage, { type: "set_run_settings" }>;

/** Props are deliberately NARROW (no whole-ChatState object): every field is
 *  stable while tokens stream in, so the shallow-compared memo() below keeps
 *  both toolbars idle during streaming. */
interface Props {
	state: Pick<UiState, "thinkingStatus" | "model" | "routedModel" | "conversationId" | "runSettings" | "wiki">
		& Partial<Pick<UiState, "thinkingLevel" | "availableThinkingLevels">> | null;
	accounts?: import("../types").ModelAccount[];
	models: ModelInfo[];
	modelsLoading: boolean;
	send: (msg: ModelPickerMsg) => boolean;
	/** Opens the custom-model config modal (App-level state). */
	onManageModels: () => void;
	onOpenPresets?: () => void;
	/** Compact triggers for narrow toolbars (mobile input row). */
	compact?: boolean;
	separateEffort?: boolean;
}

export function isCurrentModelUnavailable(model: UiState["model"] | undefined, models: ModelInfo[], loading: boolean): boolean {
	return !!model && !loading && models.length > 0 && !models.some(item => item.id === `${model.provider}/${model.id}`);
}

/** The current OMP session supplies both the allowed levels and the confirmed selection. */
function ComposerEffort({ state, send }: { state: NonNullable<Props["state"]>; send: Props["send"] }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	const levels = state.availableThinkingLevels ?? [];
	const status = state.thinkingStatus;
	if (!status) return null;
	const label = <><LuBrain aria-hidden="true" /><span className="visually-hidden">{t("ompPickerEffort")} </span><ThinkingLabel status={status} /></>;
	if (levels.length < 2 || status.mode === "fixed" || status.mode === "adaptive") {
		return <span className="composer-effort-static" title={t("ompPickerEffort")}>{label}</span>;
	}
	return <div className="composer-effort" ref={root}>
		<Dropdown trigger={label} triggerTitle={t("ompPickerEffort")} triggerClassName="composer-effort-trigger"
			direction="up" keyboardNavigation open={open} onOpenChange={setOpen} menuClassName="composer-effort-menu">
			{levels.map(level => (
				<DropdownItem key={level} active={level === state.thinkingLevel} onClick={() => {
					setOpen(false);
					root.current?.querySelector<HTMLButtonElement>(".composer-effort-trigger")?.focus({ preventScroll: true });
					if (level !== state.thinkingLevel) send({ type: "set_thinking", conversationId: state.conversationId, level });
				}}>
					<ThinkingLabel status={{ mode: level === "auto" ? "auto" : "level", level }} />
				</DropdownItem>
			))}
		</Dropdown>
	</div>;
}

/** Shared model picker and native run settings. */
export const ModelPicker = memo(function ModelPicker({ state, models, accounts, modelsLoading, send, onManageModels, onOpenPresets, compact = false, separateEffort = false }: Props) {
	const t = useT();
	const warmingHint = useId();
	const model = state?.model;
	// snapshot model.id is the bare id; list ids are "provider/id".
	const currentModelId = model ? `${model.provider}/${model.id}` : null;
	const modelUnavailable = isCurrentModelUnavailable(model, models, modelsLoading);
	const [modelOpen, setModelOpen] = useState(false);
	// Model dropdown filter — the list can be long (all providers × models),
	// so a type-to-filter box sits above it. Reset when the dropdown closes.
	const [modelFilter, setModelFilter] = useState("");
	const [response, setResponse] = useState<Extract<ServerMessage, { type: "omp_model_picker_result" }> & { query: string }>();
	const [refreshId, refreshPicker] = useState(0);
	const query = modelFilter.trim();
	const conversationId = state?.conversationId;
	const ready = !!model || models.length > 0;
	useEffect(() => {
		if (!modelOpen) { setModelFilter(""); setResponse(undefined); return; }
		if (!conversationId || !ready) return;
		const requestId = randomUuid();
		const onResult = (event: Event) => {
			const msg = (event as CustomEvent<Extract<ServerMessage, { type: "omp_model_picker_result" }>>).detail;
			if (msg?.requestId === requestId && msg.conversationId === conversationId) setResponse({ ...msg, query });
		};
		window.addEventListener("omp_model_picker_result", onResult);
		const timer = window.setTimeout(() => {
			if (!send({ type: "omp_model_picker", conversationId, requestId, query, limit: 200 })) setModelOpen(false);
		}, query ? 120 : 0);
		return () => {
			window.clearTimeout(timer);
			window.removeEventListener("omp_model_picker_result", onResult);
		};
	}, [modelOpen, query, conversationId, ready, send, refreshId]);
	const picker = response && response.conversationId === conversationId && response.query === query ? response : undefined;
	// Only decorate OMP's rows. The catalog can differ from the live picker
	// (roles, provider scopes, recency, or a stale background refresh).
	const details = useMemo(() => new Map(models.map(m => [m.id, m])), [models]);
	const current = picker?.rows.find(row => row.current && !row.role);
	const loginRows = accounts?.filter(a => !query || a.name.toLowerCase().includes(query.toLowerCase()) || picker?.rows.some(m => m.provider === a.provider));

	const runSettings = state?.runSettings && <details className="model-run-settings"><summary>{t("modelMenuSettings")}</summary><div className="model-run-settings-body">
		{current?.thinking?.length && current.thinkingLevel ? <label className="model-cache-warming">
			<span>{t("ompPickerEffort")}</span>
			<select value={current.thinkingLevel} aria-label={t("ompPickerEffort")} onChange={event => {
				send({ type: "set_thinking", conversationId, level: event.target.value });
				setModelOpen(false);
			}}>
				{current.thinking.map(level => <option key={level} value={level}>{level}</option>)}
			</select>
		</label> : null}
		<label>
			<input type="checkbox" checked={state.runSettings.autoCompaction} onChange={event => send({ type: "set_run_settings", conversationId: state.conversationId, autoCompaction: event.target.checked })} />
			{t("conversationAutoCompaction")}
		</label>
		<label className="model-cache-warming">
			<span>{t("conversationAutoRetry")}</span>
			<select value={state.runSettings.autoRetry === undefined ? "" : state.runSettings.autoRetry ? "on" : "off"} aria-label={t("conversationAutoRetry")}
				onChange={event => send({ type: "set_run_settings", conversationId: state.conversationId, autoRetry: event.target.value === "on" })}>
				<option disabled value="">{t("ompManaged")}</option>
				<option value="on">{t("ompEnabled")}</option>
				<option value="off">{t("cacheWarmingOff")}</option>
			</select>
		</label>
		{typeof state.runSettings.fastMode === "boolean" && <label>
			<input type="checkbox" checked={state.runSettings.fastMode} onChange={event => send({ type: "set_run_settings", conversationId: state.conversationId, fastMode: event.target.checked })} />
			{t("ompFastMode")}
		</label>}
		{state.runSettings.slowModeSupported && typeof state.runSettings.slowMode === "boolean" && <label>
			<input type="checkbox" checked={state.runSettings.slowMode} onChange={event => send({ type: "set_run_settings", conversationId: state.conversationId, slowMode: event.target.checked })} />
			{t("ompSlowMode")}
		</label>}
		{state.runSettings.steeringMode && <label className="model-cache-warming">
			<span>{t("ompSteeringMode")}</span>
			<select value={state.runSettings.steeringMode} aria-label={t("ompSteeringMode")} onChange={event => send({ type: "set_run_settings", conversationId: state.conversationId, steeringMode: event.target.value as "all" | "one-at-a-time" })}>
				<option value="one-at-a-time">{t("ompQueueModeOne")}</option>
				<option value="all">{t("ompQueueModeAll")}</option>
			</select>
		</label>}
		{state.runSettings.followUpMode && <label className="model-cache-warming">
			<span>{t("ompFollowUpMode")}</span>
			<select value={state.runSettings.followUpMode} aria-label={t("ompFollowUpMode")} onChange={event => send({ type: "set_run_settings", conversationId: state.conversationId, followUpMode: event.target.value as "all" | "one-at-a-time" })}>
				<option value="one-at-a-time">{t("ompQueueModeOne")}</option>
				<option value="all">{t("ompQueueModeAll")}</option>
			</select>
		</label>}
		{state.runSettings.interruptMode && <label className="model-cache-warming">
			<span>{t("ompInterruptMode")}</span>
			<select value={state.runSettings.interruptMode} aria-label={t("ompInterruptMode")} onChange={event => send({ type: "set_run_settings", conversationId: state.conversationId, interruptMode: event.target.value as "immediate" | "wait" })}>
				<option value="immediate">{t("ompInterruptImmediate")}</option>
				<option value="wait">{t("ompInterruptWait")}</option>
			</select>
		</label>}
		<label className="model-cache-warming">
			<span>{t("cacheWarmingSession")}</span>
			<select value={state.runSettings.cacheWarming ?? ""} aria-label={t("cacheWarmingSession")} aria-describedby={warmingHint} onChange={event => send({ type: "set_cache_warming", conversationId, mode: event.target.value as "off" | "streaming" | "idle" })}>
				<option disabled value="">{t("ompManaged")}</option>
				<option value="off">{t("cacheWarmingOff")}</option>
				<option value="streaming">{t("cacheWarmingStreaming")}</option>
				<option value="idle">{t("cacheWarmingIdle")}</option>
			</select>
		</label>
		<p id={warmingHint} className="model-cache-hint">{t("cacheWarmingHint")}</p>
	</div></details>;

	useEffect(() => {
		if (!modelOpen) return;
		const refresh = () => { send({ type: "list_models" }); refreshPicker(value => value + 1); };
		window.addEventListener("focus", refresh);
		return () => window.removeEventListener("focus", refresh);
	}, [modelOpen, send]);

	return (
		<>
			<Dropdown
				disabled={!conversationId}
				trigger={
					<>
						<FiCpu aria-hidden="true" />
						{modelUnavailable && <FiAlertCircle className="chip-model-alert" aria-hidden="true" />}
						<span className="chip-model">
							{model ? model.name : t("selectModel")}
							{state?.routedModel && <span className="chip-routed-model" title={`${state.routedModel.provider}/${state.routedModel.id}`}> → {state.routedModel.name}</span>}
						</span>
						{!separateEffort && <ThinkingLabel status={state?.thinkingStatus} />}
						{!compact && model?.vision && (
							<span className="chip-vision" title={t("vision")}>
								<UiIcon name="image" />
							</span>
						)}
						{!compact && model && (
							<span className="chip-sub">{model.provider}</span>
						)}
					</>
				}
				open={modelOpen}
				triggerClassName={modelUnavailable ? "chip-model-unavailable" : undefined}
				triggerTitle={modelUnavailable ? t("modelUnavailableSelectAnother") : model?.name ?? t("selectModel")}
				onOpenChange={open => { setModelOpen(open); if (open) send({ type: "list_models" }); }}
				menuClassName="dd-menu-model"
			>
				<div className="dd-header">{t("availableModels")} <span className="model-count">{picker?.rows.length ?? 0}{picker && picker.total > picker.rows.length ? " / " + picker.total : ""}</span></div>
				{modelUnavailable && <p className="dd-model-unavailable" role="status">{t("modelUnavailableSelectAnother")}</p>}
				<div className="dd-search-row">
					<FiSearch aria-hidden="true" />
					<input
						className="dd-search"
						type="text"
						placeholder={t("searchModels")}
						aria-label={t("searchModels")}
						value={modelFilter}
						onChange={(e) => setModelFilter(e.target.value)}
					/>
				</div>
				{/* Scrollable model list (middle band) — the header/search above
				    and the footer below stay fixed while this scrolls. */}
				<div className="dd-model-scroll">
					{(modelsLoading || ready && !picker) && <div className="dd-loading">{t("loading")}</div>}
					{!ready && !modelsLoading && <div className="dd-loading">{t("noModels")}</div>}
					{picker?.error && <div className="dd-loading" role="alert">{picker.error}</div>}
					{picker && !picker.error && !picker.rows.length && !loginRows?.length && <div className="dd-loading">{t("noModelMatches")}</div>}
					{picker?.rows.map(row => {
						const id = row.provider + "/" + row.id;
						const meta = details.get(id);
						return <DropdownItem
							key={(row.role ?? "") + ":" + id}
							title={row.name + " · " + row.provider}
							active={row.current === true}
							onClick={() => {
								if (row.role || currentModelId !== id) send({
									type: "set_model", conversationId, modelId: id,
									...(row.role && { role: row.role, thinkingLevel: row.thinkingLevel }),
								});
								setModelOpen(false);
							}}
						>
							<span className="dd-model-cell">
								<span className="dd-model-name">{row.role ? "@" + row.role + " · " : ""}{row.name}</span>
								<span className="dd-model-meta">
									<span className="dd-model-provider">{row.provider}</span>
									<span className="dd-model-badges">
										{row.roles?.map(role => <span key={role.role} className="dd-model-badge">{role.label}</span>)}
										{row.thinkingLevel ? <span className="dd-model-badge">{row.thinkingLevel}</span>
											: meta?.reasoning && <span className="dd-model-badge">{t("reasoning")}</span>}
										{meta?.vision && <span className="dd-model-badge">{t("vision")}</span>}
										{meta?.audio && <span className="dd-model-badge">{t("audioInput")}</span>}
										{row.overContext && <span className="dd-model-badge">{t("ompOverContext")}</span>}
									</span>
								</span>
							</span>
						</DropdownItem>;
					})}
					{loginRows?.map(a => <button
						key={a.provider}
						type="button"
						className="model-account-entry"
						aria-label={`${a.name} · ${t(!a.enabled || a.loggedIn ? "modelMenuManage" : "providerLogin")}`}
						onClick={() => {
							setModelOpen(false);
							if (!a.enabled || a.loggedIn) { onManageModels(); return; }
							if (conversationId) send({ type: "login_provider", provider: a.provider, conversationId });
						}}
					><span>{a.name}</span><span aria-hidden="true">{a.loggedIn ? "✓" : "›"}</span></button>)}
					</div>
					{runSettings}
					{/* Fixed footer — refresh / manage never scroll away. */}
					<div className="dd-footer">
						{onOpenPresets && <button type="button" className="dd-refresh" title={t("ompPresetHint")}
							onClick={() => { setModelOpen(false); onOpenPresets(); }}>{t("ompPresets")}</button>}
						<button
							type="button"
							className="dd-refresh"
							title={t("refreshModels")}
							onClick={() => { send({ type: "list_models" }); refreshPicker(value => value + 1); }}
						>
							{t("modelMenuRefresh")}
						</button>
						<button
							type="button"
							className="dd-refresh"
							onClick={() => {
								setModelOpen(false);
								onManageModels();
							}}
						>
							<UiIcon name="settings" /> {t("modelMenuManage")}
						</button>
					</div>
				</Dropdown>
			{separateEffort && state?.model && <ComposerEffort key={`${conversationId}:${currentModelId}`} state={state} send={send} />}
		</>
	);
});
