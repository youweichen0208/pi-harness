import { useEffect, useState } from "react";
import { FiActivity, FiCornerUpRight, FiMinimize2, FiStopCircle, FiTarget, FiTrash2, FiX } from "react-icons/fi";
import { activityStatus } from "../activity-labels";
import { useT } from "../i18n";
import type { ClientMessage, PromptResult, UiState } from "../types";
import { isTopDialog, useDialogFocus } from "../use-dialog-focus";
import { OmpQuestions } from "./OmpQuestions";
import { OmpSessionActions } from "./OmpSessionActions";

const controls = { session: "activitySession", goal: "ompGoal", questions: "ompSideQuestion" } as const;
export type ActivityControl = keyof typeof controls;
type Action = Extract<ClientMessage, { type: "omp_activity" }>["action"];

export function GoalActions({ status, connected, onAction, className }: {
	status: string; connected: boolean; onAction: (op: "pause" | "resume" | "drop") => void; className: string;
}) {
	const t = useT();
	const running = status === "active";
	return <>
		{(running || status === "paused" || status === "budget-limited") &&
			<button type="button" className={className} disabled={!connected} onClick={() => onAction(running ? "pause" : "resume")}>
				{t(running ? "ompGoalPause" : "ompGoalResume")}
			</button>}
		<button type="button" className={className} disabled={!connected} onClick={() => onAction("drop")}>{t("ompGoalDrop")}</button>
	</>;
}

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
	const [goalInput, setGoalInput] = useState(""), [goalBudget, setGoalBudget] = useState("");
	const [handoffNote, setHandoffNote] = useState("");
	const action = (action: Action, item?: string, text?: string) => send({ type: "omp_activity", conversationId: id, action, id: item, text });
	const goalOp = (op: "get" | "create" | "resume" | "pause" | "drop", objective?: string, tokenBudget?: number) =>
		send({ type: "omp_goal", conversationId: id, op, ...(objective ? { objective } : {}), ...(tokenBudget ? { tokenBudget } : {}) });
	useEffect(() => {
		if (section && connected) send({ type: "omp_activity", action: "refresh", conversationId: id });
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
	// Retain question and handoff drafts while the session controls are closed.
	return <div hidden={!section} className={section ? "modal-backdrop" : undefined} onClick={close}>
		<div ref={ref} role={section ? "dialog" : undefined} aria-modal={section ? true : undefined} aria-label={t("activitySession")} tabIndex={-1}
			className={section ? "modal activity-dialog" : undefined} onClick={e => e.stopPropagation()}>
			<div className="modal-head">
				{(Object.keys(controls) as ActivityControl[]).map(key => <button key={key} type="button"
					className="activity-tab" aria-pressed={key === section} data-control={key} onClick={() => select(key)}>{t(controls[key])}</button>)}
				<button className="icon-btn" type="button" aria-label={t("close")} onClick={close}><FiX /></button>
			</div>
			<div className={section ? "modal-body omp-activity" : undefined}>
				<section data-section="session" hidden={section !== "session"}>
					<div className="activity-body">
						{a.fallback && <p>{t("ompFallback")}: <code>{a.fallback}</code></p>}
						{a.advisorWaiting && a.advisorWaiting.length > 0 && <p>{t("ompAdvisorWaiting")}: <code>{a.advisorWaiting.join(", ")}</code></p>}
						{a.ttsrRules && a.ttsrRules.length > 0 && <p>{t("ompTtsrRules")}: <code>{a.ttsrRules.join(", ")}</code></p>}
						<div className="activity-commands">
							<button disabled={!connected || state.isStreaming || state.runtime?.bashRunning} onClick={() => action("compact")}><FiMinimize2 />{t("ompCompact")}</button>
							<button className="activity-destructive" disabled={!connected || state.isStreaming || state.runtime?.bashRunning} onClick={() => action("clear_context")}><FiTrash2 />{t("ompClearContext")}</button>
							{state.isStreaming && !state.runtime?.bashRunning && <button disabled={!connected} onClick={() => action("abort_bash")}><FiStopCircle />{t("ompAbortBash")}</button>}
							{a.retrying && <button disabled={!connected} onClick={() => action("abort_retry")}><FiStopCircle />{t("ompAbortRetry")}</button>}
						</div>
						<OmpSessionActions key={"actions-" + id} state={state} promptResult={promptResult} connected={connected} send={send} />
						<details className="omp-options">
							<summary><FiCornerUpRight />{t("ompHandoff")}</summary>
							<form onSubmit={e => {
								e.preventDefault();
								if (action("handoff", undefined, handoffNote.trim() || undefined)) setHandoffNote("");
							}}>
								<input aria-label={t("ompHandoffHint")} placeholder={t("ompHandoffHint")} maxLength={4000} value={handoffNote} onChange={e => setHandoffNote(e.target.value)} />
								<button className="btn" type="submit" disabled={!connected || state.isStreaming || state.runtime?.bashRunning}>{t("ompHandoff")}</button>
							</form>
						</details>
						<details className="omp-options">
							<summary><FiActivity />{t("ompEvents")}{!!a.events.length && <small>{a.events.length}</small>}</summary>
							{a.events.length ? <ol className="activity-events">{[...a.events].reverse().map((e,i) => <li key={i}><time>{new Date(e.at).toLocaleTimeString()}</time><code>{e.name}</code></li>)}</ol> : <p className="omp-note">{t("ompActivityEmpty")}</p>}
						</details>
					</div>
				</section>
				<section data-section="goal" hidden={section !== "goal"}>
					<div className="activity-body">
						{a.goal ? <div className="omp-goal-card" data-status={a.goal.status}>
							<strong><FiTarget aria-hidden="true" />{activityStatus(t, a.goal.status)}</strong>
							<p>{a.goal.objective}</p>
							{a.goal.tokensUsed !== undefined && <label className="goal-usage">
								<span>{t("goalTokensUsed")}</span>
								<span>{a.goal.tokensUsed.toLocaleString()}{a.goal.tokenBudget ? ` / ${a.goal.tokenBudget.toLocaleString()}` : ""}</span>
								{!!a.goal.tokenBudget && <progress max={a.goal.tokenBudget} value={a.goal.tokensUsed} />}
							</label>}
							<div className="omp-activity-actions">
								<GoalActions status={a.goal.status} connected={connected} onAction={goalOp} className="btn" />
							</div>
						</div> : <form className="goal-form" onSubmit={e => {
							e.preventDefault();
							const budget = goalBudget.trim() ? Number(goalBudget) : undefined;
							if (goalInput.trim() && goalOp("create", goalInput.trim(), budget)) { setGoalInput(""); setGoalBudget(""); }
						}}>
							<label><span><FiTarget aria-hidden="true" />{t("ompGoalObjective")}</span>
								<textarea rows={4} placeholder={t("goalObjectiveHint")} maxLength={4000} value={goalInput} onChange={e => setGoalInput(e.target.value)} />
							</label>
							<label>{t("ompGoalBudget")}
								<input placeholder={t("goalBudgetDefault")} type="number" inputMode="numeric" min={1} max={100_000_000} step={1} value={goalBudget} onChange={e => setGoalBudget(e.target.value)} />
							</label>
							<button className="btn" type="submit" disabled={!connected || !goalInput.trim()}>{t("ompGoalStart")}</button>
						</form>}
					</div>
				</section>
				<section data-section="questions" hidden={section !== "questions"}>
					<div className="activity-body">
						<OmpQuestions id={id} a={a} connected={connected} send={send} close={close} />
					</div>
				</section>
			</div>
		</div>
	</div>;
}
