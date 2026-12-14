import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ActivitySection, ActivityTarget } from "../activity-links";
import { activityStatus, stepStatus } from "../activity-labels";
import { activityHistory, jobKey, jobLabels } from "../activity-history";
import { durationText } from "../tool-presentation";
import { FiX } from "react-icons/fi";
import { OmpSessionActions } from "./OmpSessionActions";
import { OmpActivityThreads } from "./OmpActivityThreads";
import type { ClientMessage, PromptResult, UiState } from "../types";
import { useT } from "../i18n";

type Action = Extract<ClientMessage, { type: "omp_activity" }>["action"];
type TodoStatus = "pending" | "in_progress" | "completed" | "abandoned";
type TodoItem = { phase: string; text: string; status: string };

function toPhases(todos: TodoItem[]) {
	const groups = new Map<string, { content: string; status: TodoStatus }[]>();
	for (const item of todos) {
		const phase = item.phase || "Tasks";
		const status: TodoStatus = item.status === "in_progress" || item.status === "completed" || item.status === "abandoned" ? item.status : "pending";
		const list = groups.get(phase) ?? [];
		list.push({ content: item.text, status });
		groups.set(phase, list);
	}
	return [...groups.entries()].map(([name, tasks]) => ({ name, tasks }));
}

function nextStatus(status: string): TodoStatus {
	if (status === "pending") return "in_progress";
	if (status === "in_progress") return "completed";
	return "pending";
}


interface ActivityProps {
	state: UiState;
	active: boolean;
	target?: ActivityTarget;
	connected: boolean;
	promptResult: PromptResult | null;
	send: (message: ClientMessage) => boolean;
	close: () => void;
}
const sections = {
	todos: "ompTodos", goal: "ompGoal", agents: "activityAgents", questions: "ompSideQuestion",
	jobs: "activityJobs", session: "activitySession",
} as const;

export function ActivityPanel({ state, active, target, connected, promptResult, send, close }: ActivityProps) {
	const t = useT(), id = state.conversationId;
	const panel = useRef<HTMLDivElement>(null);
	const [section, setSection] = useState<ActivitySection>("todos");
	const a = state.omp?.activity;
	const [goalInput, setGoalInput] = useState(""), [goalBudget, setGoalBudget] = useState("");
	const [handoffNote, setHandoffNote] = useState("");
	const [todoText, setTodoText] = useState(""), [todoPhase, setTodoPhase] = useState("");
	const history = useMemo(() => activityHistory(state.messages, state.isStreaming), [state.messages, state.isStreaming]);
	const jump = useCallback((name: ActivitySection, agentId?: string, jobId?: string) => {
		setSection(name);
		const root = panel.current;
		if (!root) return;
		const group = root.querySelector<HTMLElement>('[data-section="' + name + '"]');
		const item = agentId ? group?.querySelector<HTMLElement>('[data-agent-id="' + CSS.escape(agentId) + '"]')
			: jobId ? group?.querySelector<HTMLElement>('[data-job-key="' + CSS.escape(jobId) + '"]') : undefined;
		const node = item ?? group;
		if (node) {
			root.scrollTop += node.getBoundingClientRect().top - root.getBoundingClientRect().top;
			node.focus({ preventScroll: true });
		}
	}, []);
	useEffect(() => {
		if (active && connected) send({ type: "omp_activity", action: "refresh", conversationId: id });
	}, [active, connected, id, send, target]);
	useEffect(() => {
		if (!active) return;
		// Submitting can remove or disable the focused button. In that case
		// Escape lands on the page body, not in the panel's key handler.
		const onPageKey = (event: KeyboardEvent) => {
			if (event.target !== document.body || event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
			if (document.querySelector('dialog[open], [aria-modal="true"], .dd-menu, .dialog-inline')) return;
			event.preventDefault();
			close();
		};
		document.addEventListener("keydown", onPageKey);
		return () => document.removeEventListener("keydown", onPageKey);
	}, [active, close]);
	const lastJump = useRef<ActivityTarget | undefined>(undefined);
	useLayoutEffect(() => {
		if (!active || !a || !target?.section || target.conversationId !== id || target === lastJump.current) return;
		const { section, agentId, jobId } = target;
		const frame = requestAnimationFrame(() => {
			lastJump.current = target;
			jump(section, agentId, jobId);
		});
		return () => cancelAnimationFrame(frame);
	}, [target, active, id, !!a, jump]);
	if (!a) return <p className="panel-empty">{t("ompActivityEmpty")}</p>;
	const action = (action: Action, item?: string, text?: string) => send({ type: "omp_activity", conversationId: id, action, id: item, text });
	const goalOp = (op: "get" | "create" | "resume" | "pause" | "drop", objective?: string, tokenBudget?: number) =>
		send({ type: "omp_goal", conversationId: id, op, ...(objective ? { objective } : {}), ...(tokenBudget ? { tokenBudget } : {}) });
	const saveTodos = (next: TodoItem[]) => send({ type: "omp_set_todos", conversationId: id, phases: toPhases(next) });
	return <section className="activity-panel" aria-label={t("ompActivity")} onKeyDown={event => {
		if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
		event.preventDefault();
		event.stopPropagation();
		close();
	}}>
		<header>
			<select aria-label={t("activitySection")} value={section} onChange={event => jump(event.target.value as ActivitySection)}>
				{(Object.keys(sections) as ActivitySection[]).map(name => <option value={name} key={name}>{t(sections[name])}</option>)}
			</select>
			<button type="button" className="icon-btn" aria-label={t("close")} onClick={close}><FiX /></button>
		</header>
		<div className="omp-activity" ref={panel}>
			<section className="omp-activity-section" tabIndex={-1} data-section="todos">
				<h3>{t("ompTodos")}{!!a.todos.length && <small>{a.todos.filter(item => item.status === "completed").length}/{a.todos.length}</small>}</h3>
				{!a.todos.length && <p className="omp-note">{t("taskPanelEmpty")}</p>}
				{!!a.todos.length && <ul className="omp-todo-list">{a.todos.map((task, i) => <li key={task.phase + i} data-step={task.status}>
					{task.phase && task.phase !== a.todos[i - 1]?.phase && <h4>{task.phase}</h4>}
					<button type="button" className="step-check" disabled={!connected} aria-label={t("activityTodoStatus") + " · " + task.text + " · " + stepStatus(t, task.status)}
						title={stepStatus(t, task.status)} onClick={() => saveTodos(a.todos.map((item, idx) => idx === i ? { ...item, status: nextStatus(item.status) } : item))}>
						{task.status === "completed" ? "✓" : task.status === "abandoned" ? "−" : ""}
					</button>
					<span>{task.text}</span>
					<button type="button" className="icon-btn" aria-label={t("ompTodoRemove")} disabled={!connected} onClick={() => saveTodos(a.todos.filter((_, idx) => idx !== i))}>×</button>
				</li>)}</ul>}
				<form className="omp-inline-form" onSubmit={e => {
					e.preventDefault();
					if (!todoText.trim()) return;
					const next = [...a.todos, { phase: todoPhase.trim() || a.todos.at(-1)?.phase || "Tasks", text: todoText.trim(), status: "pending" }];
					if (saveTodos(next)) setTodoText("");
				}}>
					<input aria-label={t("ompTodoPhase")} placeholder={t("ompTodoPhase")} maxLength={240} value={todoPhase} onChange={e => setTodoPhase(e.target.value)} />
					<input aria-label={t("ompTodoAdd")} placeholder={t("ompTodoAdd")} maxLength={2000} value={todoText} onChange={e => setTodoText(e.target.value)} />
					<button className="btn" type="submit" disabled={!connected || !todoText.trim()}>{t("ompTodoAddBtn")}</button>
				</form>
			</section>
			<section className="omp-activity-section" tabIndex={-1} data-section="goal">
				<h3>{t("ompGoal")}</h3>
				{a.goal ? <div className="omp-goal-card">
					<p><strong>{a.goal.objective}</strong> · <span>{activityStatus(t, a.goal.status)}</span>{a.goal.tokensUsed !== undefined && <> · {a.goal.tokensUsed}{a.goal.tokenBudget ? ` / ${a.goal.tokenBudget}` : ""} tok</>}</p>
					<div className="omp-activity-actions">
						{a.goal.status === "active"
							? <button type="button" className="btn" disabled={!connected} onClick={() => goalOp("pause")}>{t("ompGoalPause")}</button>
							: <button type="button" className="btn" disabled={!connected} onClick={() => goalOp("resume")}>{t("ompGoalResume")}</button>}
						<button type="button" className="btn" disabled={!connected} onClick={() => goalOp("drop")}>{t("ompGoalDrop")}</button>
					</div>
				</div> : <form className="omp-inline-form" onSubmit={e => {
					e.preventDefault();
					const parsedBudget = goalBudget.trim() ? Number(goalBudget.trim()) : undefined;
					const budget = parsedBudget && Number.isInteger(parsedBudget) && parsedBudget > 0 ? parsedBudget : undefined;
					if (goalInput.trim() && goalOp("create", goalInput.trim(), budget)) { setGoalInput(""); setGoalBudget(""); }
				}}>
					<input aria-label={t("ompGoalObjective")} placeholder={t("ompGoalObjective")} maxLength={4000} value={goalInput} onChange={e => setGoalInput(e.target.value)} />
					<input aria-label={t("ompGoalBudget")} placeholder={t("ompGoalBudget")} type="number" min={1} value={goalBudget} onChange={e => setGoalBudget(e.target.value)} />
					<button className="btn" type="submit" disabled={!connected || !goalInput.trim()}>{t("ompGoalStart")}</button>
				</form>}
			</section>

			<OmpActivityThreads id={id} a={a} connected={connected} send={send} close={close}
				focus={active ? target : undefined} historyAgents={history.agents} streaming={state.isStreaming} />
			<section className="omp-activity-section" tabIndex={-1} data-section="jobs">
				<h3>{t("activityJobs")}</h3>
				{!history.jobs.length && <p className="omp-note">{t(a.pending ? "ompPending" : "ompActivityEmpty")}</p>}
				{history.jobs.map(job => <article key={jobKey(job.source, job.id)} tabIndex={-1} className="activity-job" data-job-id={job.id} data-job-key={jobKey(job.source, job.id)}>
					<strong>{job.label || job.type || job.id}</strong>
					<small>{t(jobLabels[job.status])}
						{job.durationMs !== undefined && " · " + durationText(job.durationMs)}
						{job.exitCode !== undefined && " · exit " + job.exitCode}</small>
					{job.delivery && <button type="button" className="btn" onClick={() => {
						window.dispatchEvent(new CustomEvent("pi:jump-message", { detail: { messageId: job.delivery } }));
						close();
					}}>{t("activityBack")}</button>}
				</article>)}
			</section>
			<section className="omp-activity-section" tabIndex={-1} data-section="session">
				<h3>{t("activitySession")}</h3>
				<p role="status">{t(state.omp?.bashRunning ? "ompBashBusy" : a.compacting ? "ompCompacting" : a.retrying ? "ompRetrying" : a.advisorWaiting?.length ? "ompAdvisorWaiting" : a.warming ? "ompWarming" : a.pending ? "ompPending" : state.isStreaming ? "ompRunning" : "ompSettled")}</p>
				{a.fallback && <p>{t("ompFallback")}: <code>{a.fallback}</code></p>}
				{a.advisorWaiting && a.advisorWaiting.length > 0 && <p>{t("ompAdvisorWaiting")}: <code>{a.advisorWaiting.join(", ")}</code></p>}
				{a.ttsrRules && a.ttsrRules.length > 0 && <p>{t("ompTtsrRules")}: <code>{a.ttsrRules.join(", ")}</code></p>}
				<div className="omp-activity-actions">
					<button className="btn" disabled={!connected || state.isStreaming || state.omp?.bashRunning} onClick={() => action("compact")}>{t("ompCompact")}</button>
					<button className="btn" disabled={!connected || state.isStreaming || state.omp?.bashRunning} onClick={() => action("clear_context")}>{t("ompClearContext")}</button>
					{state.isStreaming && !state.omp?.bashRunning && <button className="btn" disabled={!connected} onClick={() => action("abort_bash")}>{t("ompAbortBash")}</button>}
					{a.retrying && <button className="btn" disabled={!connected} onClick={() => action("abort_retry")}>{t("ompAbortRetry")}</button>}
				</div>
				<OmpSessionActions key={"actions-" + id} state={state} promptResult={promptResult} connected={connected} send={send} />
				<section className="omp-activity-section">
					<h3>{t("ompHandoff")}</h3>
					<form className="omp-inline-form" onSubmit={e => {
						e.preventDefault();
						if (action("handoff", undefined, handoffNote.trim() || undefined)) setHandoffNote("");
					}}>
						<input aria-label={t("ompHandoffHint")} placeholder={t("ompHandoffHint")} maxLength={4000} value={handoffNote} onChange={e => setHandoffNote(e.target.value)} />
						<button className="btn" type="submit" disabled={!connected || state.isStreaming || state.omp?.bashRunning}>{t("ompHandoff")}</button>
					</form>
				</section>
				<details><summary>{t("ompEvents")}</summary><ol>{[...a.events].reverse().map((e,i) => <li key={i}><time>{new Date(e.at).toLocaleTimeString()}</time> · <code>{e.name}</code></li>)}</ol></details>
			</section>
		</div>
	</section>;
}
