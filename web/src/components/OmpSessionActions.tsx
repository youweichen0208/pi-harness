import { useEffect, useState } from "react";
import { FiCpu, FiPlay, FiStopCircle, FiTerminal } from "react-icons/fi";
import { useT } from "../i18n";
import type { ClientMessage, OmpStreamSettings, PromptResult, UiState } from "../types";
import { randomUuid } from "../uuid";
import { ThinkingLabel } from "./ThinkingLabel";

type Send = (message: ClientMessage) => boolean;
type Props = {
	state: UiState;
	connected: boolean;
	promptResult: PromptResult | null;
	send: Send;
};

function EventSettings({ state, stream, disabled, send }: { state: UiState; stream: OmpStreamSettings; disabled: boolean; send: Send }) {
	const t = useT();
	const [draft, setDraft] = useState(stream);
	const applied = JSON.stringify(stream);
	const optionalEvents = state.omp?.activity?.optionalEvents?.filter(name => name !== "cache_warming_end") ?? [];
	useEffect(() => { setDraft(JSON.parse(applied) as OmpStreamSettings); }, [applied]);
	const changed = draft.subagents !== stream.subagents || draft.messageUpdates !== stream.messageUpdates ||
		draft.omitted.length !== stream.omitted.length || draft.omitted.some(name => !stream.omitted.includes(name));
	const adjust = (name: string, enabled: boolean) => {
		const group = name.startsWith("cache_warming_") ? ["cache_warming_start", "cache_warming_end"] : [name];
		setDraft(d => ({ ...d, omitted: enabled ? d.omitted.filter(e => !group.includes(e)) : [...d.omitted, ...group] }));
	};
	return <details className="omp-options">
		<summary><FiCpu />{t("ompNativeControls")}</summary>
		{state.model && <p><strong>{state.model.name || state.model.id}</strong> · <ThinkingLabel
			status={state.thinkingStatus ?? { mode: state.thinkingLevel === "auto" ? "auto" : "level", level: state.thinkingLevel }} /></p>}
		<div className="omp-activity-actions">
			<button className="btn" type="button" disabled={disabled} onClick={() => send({ type: "cycle_model", conversationId: state.conversationId })}>{t("ompNextModel")}</button>
			<button className="btn" type="button" disabled={disabled || state.availableThinkingLevels.length < 2}
				onClick={() => send({ type: "cycle_thinking", conversationId: state.conversationId })}>{t("ompNextThinking")}</button>
		</div>
		<p className="omp-note">{t("ompEventNote")}</p>
		<form onSubmit={e => {
			e.preventDefault();
			if (!disabled && changed) send({ type: "omp_stream_settings", conversationId: state.conversationId, settings: draft });
		}}>
			<div className="omp-option-grid">
				<label>{t("ompSubagentLevel")}
					<select disabled={disabled} value={draft.subagents} onChange={e => setDraft({ ...draft, subagents: e.target.value as OmpStreamSettings["subagents"] })}>
						<option value="events">{t("ompAllEvents")}</option>
						<option value="progress">{t("ompOnlyProgress")}</option>
						<option value="off">{t("ompNoEvents")}</option>
					</select>
				</label>
				<label>{t("ompMessageMode")}
					<select disabled={disabled} value={draft.messageUpdates} onChange={e => setDraft({ ...draft, messageUpdates: e.target.value as OmpStreamSettings["messageUpdates"] })}>
						<option value="delta">{t("ompDeltaMode")}</option>
						<option value="full">{t("ompFullMode")}</option>
					</select>
				</label>
			</div>
			{!!optionalEvents.length && <fieldset disabled={disabled}>
				<legend>{t("ompEventFilter")}</legend>
				<div className="omp-option-grid">{optionalEvents.map(name =>
					<label className="omp-check" key={name}>
						<input type="checkbox" checked={!draft.omitted.includes(name)} onChange={e => adjust(name, e.target.checked)} />
						<code>{name === "cache_warming_start" ? "cache_warming_start/end" : name}</code>
					</label>)}</div>
			</fieldset>}
			<button className="btn" type="submit" disabled={disabled || !changed}>{t("ompSubmitSettings")}</button>
		</form>
	</details>;
}

export function OmpSessionActions({ state, connected, promptResult, send }: Props) {
	const t = useT();
	const [command, setCommand] = useState("");
	const [share, setShare] = useState(false);
	const [pending, setPending] = useState<{ id: string; command?: string }>();
	const [failed, setFailed] = useState(false);
	const id = state.conversationId, info = state.omp;
	const stream = info?.activity?.stream;
	const shortcuts = info?.continueShortcuts?.length
		? t("activityResumeHint", { keys: info.continueShortcuts.map(key => "“" + key + "”").join(t("activityOr")) })
		: undefined;
	const locked = !connected || !info?.ready || !!info.tui || !!pending || !!info.bashRunning;
	const submit = (operation: "resume" | "bash") => {
		if (locked || !state.sessionId) return;
		const requestId = randomUuid();
		const target = { cwd: state.cwd, conversationId: id, sessionId: state.sessionId };
		const bash = operation === "bash";
		if (send({ type: "prompt", requestId, operation, target, text: bash ? command : "", ...(bash ? { excludeFromContext: !share } : {}) })) {
			setPending({ id: requestId, command: bash ? command : undefined });
			setFailed(false);
		}
	};
	useEffect(() => {
		if (!pending || promptResult?.requestId !== pending.id || promptResult.receipt === "processing") return;
		if (promptResult.ok && promptResult.conversationId === id) {
			if (pending.command !== undefined) {
				setCommand(value => value === pending.command ? "" : value);
				setShare(false);
			}
		} else setFailed(true);
		setPending(undefined);
	}, [id, pending, promptResult]);
	useEffect(() => {
		if (!pending || !connected) return;
		// A reconnect can only ask for the receipt. Never reissue a shell command.
		const timer = window.setInterval(() => send({ type: "query_prompt_receipt", requestId: pending.id }), 2500);
		return () => window.clearInterval(timer);
	}, [pending, connected, send]);
	return <>
		<div className="activity-commands">
			<button disabled={locked || !state.messages.length && !state.isStreaming} title={shortcuts}
				onClick={() => submit("resume")}><FiPlay />{t(state.isStreaming ? "ompInterruptAndContinue" : "ompContinue")}</button>
			{info?.bashRunning && <button disabled={!connected} onClick={() => send({ type: "omp_activity", action: "abort_bash", conversationId: id })}><FiStopCircle />{t("ompAbortBash")}</button>}
		</div>
		{failed && <p role="alert">{t("ompOperationFailed")}</p>}
		<details className="omp-options">
			<summary><FiTerminal />{t("ompUserBash")}</summary>
			<p className="omp-note">{t("ompInFolder", { path: state.cwd })}</p>
			<form onSubmit={e => { e.preventDefault(); if (!state.isStreaming && command.trim()) submit("bash"); }}>
				<textarea aria-label={t("ompCommand")} placeholder={t("ompCommand")} rows={2} maxLength={16000} value={command} onChange={e => setCommand(e.target.value)} disabled={locked} />
				<label className="omp-check"><input type="checkbox" checked={share} disabled={locked} onChange={e => setShare(e.target.checked)} />{t("ompBashShare")}</label>
				<button type="submit" className="btn" disabled={locked || state.isStreaming || !command.trim()}>{t("ompBashRun")}</button>
			</form>
		</details>
		{stream && <EventSettings state={state} stream={stream} disabled={locked || state.isStreaming} send={send} />}
	</>;
}
