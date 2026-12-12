import { ThinkingLabel } from "./ThinkingLabel";
import { UiIcon } from "./UiIcon";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { FiAlertCircle, FiCpu, FiSearch } from "react-icons/fi";
import type { ClientMessage, ModelInfo, OmpModelPickerRow, ServerMessage, UiState } from "../types";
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
	| { type: "set_model"; modelId: string; role?: string; thinkingLevel?: string }
	| Extract<ClientMessage, { type: "set_cache_warming" }>
	| Extract<ClientMessage, { type: "set_run_settings" }>;

/** Props are deliberately NARROW (no whole-ChatState object): every field is
 *  stable while tokens stream in, so the shallow-compared memo() below keeps
 *  both toolbars idle during streaming. */
interface Props {
	state: Pick<UiState, "thinkingStatus" | "model" | "routedModel" | "conversationId" | "runSettings" | "wiki"> | null;
	accounts?: import("../types").ModelAccount[];
	models: ModelInfo[];
	modelsLoading: boolean;
	send: (msg: ModelPickerMsg) => boolean;
	/** Opens the custom-model config modal (App-level state). */
	onManageModels: () => void;
	/** Compact triggers for narrow toolbars (mobile input row). */
	compact?: boolean;
}

export function isCurrentModelUnavailable(model: UiState["model"] | undefined, models: ModelInfo[], loading: boolean): boolean {
	return !!model && !loading && models.length > 0 && !models.some(item => item.id === `${model.provider}/${model.id}`);
}

/** Shared model picker and native run settings. */
export const ModelPicker = memo(function ModelPicker({ state, models, accounts, modelsLoading, send, onManageModels, compact = false }: Props) {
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
	const [roleRows, setRoleRows] = useState<OmpModelPickerRow[] | null>(null);
	const pickerReq = useRef("");
	const isRoleQuery = !state?.wiki && modelFilter.trim().startsWith("@");
	useEffect(() => {
		if (!modelOpen) { setModelFilter(""); setRoleRows(null); pickerReq.current = ""; }
	}, [modelOpen]);
	useEffect(() => {
		const onResult = (e: Event) => {
			const msg = (e as CustomEvent<Extract<ServerMessage, { type: "omp_model_picker_result" }>>).detail;
			if (!msg || msg.requestId !== pickerReq.current) return;
			setRoleRows(msg.rows);
		};
		window.addEventListener("omp_model_picker_result", onResult);
		return () => window.removeEventListener("omp_model_picker_result", onResult);
	}, []);
	useEffect(() => {
		if (!modelOpen || !isRoleQuery || !state?.conversationId) { setRoleRows(null); return; }
		const timer = window.setTimeout(() => {
			const id = randomUuid();
			pickerReq.current = id;
			send({ type: "omp_model_picker", conversationId: state.conversationId, requestId: id, query: modelFilter.trim(), limit: 50 });
		}, 120);
		return () => window.clearTimeout(timer);
	}, [modelOpen, isRoleQuery, modelFilter, state?.conversationId, send]);
	const filteredModels = useMemo(() => {
		const q = modelFilter.trim().toLowerCase();
		if (!q) return models;
		return models.filter(
			(m) =>
				accounts?.some(a => a.loggedIn && a.provider === m.provider && a.name.toLowerCase().includes(q)) ||
				m.name.toLowerCase().includes(q) ||
				m.provider.toLowerCase().includes(q) ||
				m.id.toLowerCase().includes(q),
		);
	}, [models, modelFilter, accounts]);


	const runSettings = state?.runSettings && <details className="model-run-settings"><summary>{t("modelMenuSettings")}</summary><div className="model-run-settings-body">
		{(["autoCompaction", "autoRetry"] as const).filter(key => typeof state.runSettings?.[key] === "boolean").map(key => <label key={key}>
			<input type="checkbox" checked={state.runSettings![key]} onChange={event => send({ type: "set_run_settings", conversationId: state.conversationId, [key]: event.target.checked })} />
			{t(key === "autoCompaction" ? "conversationAutoCompaction" : "conversationAutoRetry")}
		</label>)}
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
		{state.runSettings.cacheWarming && <><label className="model-cache-warming">
			<span>{t("cacheWarmingGlobal")}</span>
			<select value={state.runSettings.cacheWarming ?? "streaming"} aria-label={t("cacheWarmingGlobal")} aria-describedby={warmingHint} onChange={event => send({ type: "set_cache_warming", mode: event.target.value as "off" | "streaming" | "idle" })}>
				<option value="off">{t("cacheWarmingOff")}</option>
				<option value="streaming">{t("cacheWarmingStreaming")}</option>
				<option value="idle">{t("cacheWarmingIdle")}</option>
			</select>
		</label>
		<p id={warmingHint} className="model-cache-hint">{t("cacheWarmingHint")}</p></>}
	</div></details>;

	useEffect(() => {
		if (!modelOpen) return;
		const refresh = () => send({ type: "list_models" });
		window.addEventListener("focus", refresh);
		return () => window.removeEventListener("focus", refresh);
	}, [modelOpen, send]);

	return (
		<>
			<Dropdown
				trigger={
					<>
						<FiCpu />
						{modelUnavailable && <FiAlertCircle className="chip-model-alert" aria-hidden="true" />}
						<span className="chip-model">
							{model ? model.name : t("selectModel")}
							{state?.routedModel && <span className="chip-routed-model" title={`${state.routedModel.provider}/${state.routedModel.id}`}> → {state.routedModel.name}</span>}
						</span>
						<ThinkingLabel status={state?.thinkingStatus} />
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
				triggerTitle={modelUnavailable ? t("modelUnavailableSelectAnother") : undefined}
				onOpenChange={open => { setModelOpen(open); if (open) send({ type: "list_models" }); }}
				menuClassName="dd-menu-model"
			>
				<div className="dd-header">{t("availableModels")} <span className="model-count">{isRoleQuery && roleRows ? roleRows.length : filteredModels.length}{!isRoleQuery && modelFilter ? " / " + models.length : ""}</span></div>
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
					{accounts?.filter(a => !modelFilter.trim() || a.name.toLowerCase().includes(modelFilter.trim().toLowerCase()) || filteredModels.some(m => m.provider === a.provider)).map(a => <button
						key={a.provider}
						type="button"
						className="model-account-entry"
						aria-label={`${a.name} · ${t(a.error ? "accountRetry" : !a.enabled || a.loggedIn ? "modelMenuManage" : "providerLogin")}`}
						onClick={() => {
							if (a.error) { send({ type: "list_models" }); return; }
							if (!a.enabled || a.loggedIn) { setModelOpen(false); onManageModels(); return; }
							if (a.replaceKey && !window.confirm(t("accountReplaceKey"))) return;
							send({ type: "login_provider", provider: a.provider, confirmReplaceKey: a.replaceKey });
						}}
					><span>{a.name}</span><span aria-hidden="true">{a.error ? "↻" : a.loggedIn ? "✓" : "›"}</span></button>)}
					{modelsLoading && (
						<div className="dd-loading">{t("loading")}</div>
					)}
					{models.length === 0 &&
						!modelsLoading && (
							<div className="dd-loading">{t("noModels")}</div>
						)}
					{!isRoleQuery && filteredModels.length === 0 && models.length > 0 && !accounts?.some(a => a.name.toLowerCase().includes(modelFilter.trim().toLowerCase())) && (
						<div className="dd-loading">{t("noModelMatches")}</div>
					)}
					{isRoleQuery && roleRows ? (
						roleRows.length === 0 ? <div className="dd-loading">{t("noModelMatches")}</div> : roleRows.map((row) => {
							const id = `${row.provider}/${row.id}`;
							return (
								<DropdownItem
									key={`${row.role ?? ""}:${id}`}
									title={`${row.name} · ${row.provider}`}
									active={row.current === true || (!row.role && currentModelId === id)}
									onClick={() => {
										send({ type: "set_model", modelId: id, ...(row.role ? { role: row.role } : {}), ...(row.thinkingLevel ? { thinkingLevel: row.thinkingLevel } : {}) });
										setModelOpen(false);
									}}
								>
									<span className="dd-model-cell">
										<span className="dd-model-name">{row.role ? `@${row.role} · ` : ""}{row.name}</span>
										<span className="dd-model-meta">
											<span className="dd-model-provider">{row.provider}</span>
											<span className="dd-model-badges">
												{row.thinkingLevel && <span className="dd-model-badge">{row.thinkingLevel}</span>}
												{row.overContext && <span className="dd-model-badge">{t("ompOverContext")}</span>}
											</span>
										</span>
									</span>
								</DropdownItem>
							);
						})
					) : filteredModels.map((m) => (
						<DropdownItem
							key={m.id}
							title={`${m.name} · ${m.provider}`}
							active={currentModelId === m.id}
							onClick={() => {
								if (currentModelId !== m.id) {
									send({ type: "set_model", modelId: m.id });
								}
								setModelOpen(false);
							}}
						>
							<span className="dd-model-cell">
								<span className="dd-model-name">{m.name}</span>
								<span className="dd-model-meta">
									<span className="dd-model-provider">{m.provider}</span>
									{(m.reasoning || m.vision) && (
										<span className="dd-model-badges">
											{m.reasoning && (
													<span className="dd-model-badge">{t("reasoning")}</span>
											)}
											{m.vision && (
													<span className="dd-model-badge">{t("vision")}</span>
												)}
											</span>
										)}
									</span>
								</span>
							</DropdownItem>
						))}
					</div>
					{runSettings}
					{/* Fixed footer — refresh / manage never scroll away. */}
					<div className="dd-footer">
						<button
							type="button"
							className="dd-refresh"
							title={t("refreshModels")}
							onClick={() => send({ type: "list_models" })}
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

		</>
	);
});
