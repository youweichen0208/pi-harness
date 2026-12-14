import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ActivitySection, ActivityTarget } from "../activity-links";
import { activityStatus, stepStatus } from "../activity-labels";
import { activityHistory, jobKey, jobLabels } from "../activity-history";
import { durationText } from "../tool-presentation";
import { FiActivity, FiCheck, FiChevronDown, FiCornerUpRight, FiMinimize2, FiMinus, FiPlus, FiStopCircle, FiTrash2, FiX } from "react-icons/fi";
import { ActivityGroup, activitySections, type ActivityGroups } from "./ActivityGroup";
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

const shortStatus = {
	toolLiveDisconnected: "taskOffline", ompBashBusy: "taskBash", ompCompacting: "taskCompacting",
	ompRetrying: "ompRetrying", ompAdvisorWaiting: "taskReview", ompWarming: "taskWarming",
	ompPending: "taskWaiting", ompRunning: "ompRunning", ompSettled: "taskIdle",
} as const;

export function EmptyTaskPanel({ docked }: { docked: boolean }) {
	const t = useT();
	return <section className="activity-panel" aria-label={t("rightPanelTask")}>
		{docked && <header><h2>{t("rightPanelTask")}</h2></header>}
		<p className="panel-empty">{t("taskPanelEmpty")}</p>
	</section>;
}

interface ActivityProps {
	state: UiState;
	active: boolean;
	docked: boolean;
	target?: ActivityTarget;
	connected: boolean;
	promptResult: PromptResult | null;
	send: (message: ClientMessage) => boolean;
	close: () => void;
}

export function ActivityPanel({ state, active, docked, target, connected, promptResult, send, close }: ActivityProps) {
	const t = useT(), id = state.conversationId;
	const panel = useRef<HTMLDivElement>(null);
	const [expanded, setExpanded] = useState<ActivityGroups["expanded"]>(() => target ? { [target.section ?? "todos"]: true } : {});
	const setOpen = useCallback((section: ActivitySection, open: boolean) => {
		setExpanded(prev => ({ ...prev, [section]: open }));
	}, []);
	const groups = { expanded, setOpen };
	const [destination, setDestination] = useState<Pick<ActivityTarget, "section" | "agentId" | "jobId">>();
	const a = state.omp?.activity;
	const [goalInput, setGoalInput] = useState(""), [goalBudget, setGoalBudget] = useState("");
	const [handoffNote, setHandoffNote] = useState("");
	const [todoText, setTodoText] = useState(""), [todoPhase, setTodoPhase] = useState("");
	const [addingTodo, setAddingTodo] = useState(false);
	const todoFormId = useId();
	const addButton = useRef<HTMLButtonElement>(null);
	const todoInput = useRef<HTMLInputElement>(null);
	const editingTodo = addingTodo && expanded.todos;
	useLayoutEffect(() => {
		if (editingTodo) todoInput.current?.focus();
	}, [editingTodo]);
	function hideTodoForm() {
		setAddingTodo(false);
		addButton.current?.focus({ preventScroll: true });
	}
	const history = useMemo(() => activityHistory(state.messages, state.isStreaming), [state.messages, state.isStreaming]);
	const jump = useCallback((name: ActivitySection, agentId?: string, jobId?: string) => {
		setOpen(name, true);
		setDestination({ section: name, agentId, jobId });
	}, [setOpen]);
	// Measure only after the destination is visible, including a previously collapsed group.
	useLayoutEffect(() => {
		const root = panel.current;
		if (!root || !destination) return;
		const { section: name, agentId, jobId } = destination;
		const group = root.querySelector<HTMLElement>('[data-section="' + name + '"]');
		const item = agentId ? group?.querySelector<HTMLElement>('[data-agent-id="' + CSS.escape(agentId) + '"]')
			: jobId ? group?.querySelector<HTMLElement>('[data-job-key="' + CSS.escape(jobId) + '"]') : undefined;
		const node = item ?? group;
		if (node) {
			const inset = parseFloat(getComputedStyle(root).paddingTop);
			root.scrollTop += node.getBoundingClientRect().top - root.getBoundingClientRect().top - inset;
			node.focus({ preventScroll: true });
		}
	}, [destination]);
	useEffect(() => {
		// The dock follows snapshots. Only an explicit visit requests a refresh.
		if (active && connected && target) send({ type: "omp_activity", action: "refresh", conversationId: id });
	}, [active, connected, id, send, target]);
	const dismiss = useCallback(() => {
		close();
		if (docked) document.querySelector<HTMLButtonElement>(".workspace-tasks-toggle")?.focus({ preventScroll: true });
	}, [close, docked]);
	useEffect(() => {
		if (!active || !target) return;
		// Submitting can remove or disable the focused button. In that case
		// Escape lands on the page body, not in the panel's key handler.
		const onPageKey = (event: KeyboardEvent) => {
			if (event.target !== document.body || event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
			if (document.querySelector('dialog[open], [aria-modal="true"], .dd-menu, .dialog-inline')) return;
			event.preventDefault();
			dismiss();
		};
		document.addEventListener("keydown", onPageKey);
		return () => document.removeEventListener("keydown", onPageKey);
	}, [active, target, dismiss]);
	const lastJump = useRef<ActivityTarget | undefined>(undefined);
	useLayoutEffect(() => {
		if (!active || !a || !target || target.conversationId !== id || target === lastJump.current) return;
		// Remembering a pane for the narrow layout must not move focus or scroll.
		if (!target.section) return;
		const { section, agentId, jobId } = target;
		const frame = requestAnimationFrame(() => {
			lastJump.current = target;
			jump(section, agentId, jobId);
		});
		return () => cancelAnimationFrame(frame);
	}, [target, active, id, !!a, jump]);
	if (!a) return <EmptyTaskPanel docked={docked} />;
	const status = !connected ? "toolLiveDisconnected" : state.omp?.bashRunning ? "ompBashBusy" : a.compacting ? "ompCompacting"
		: a.retrying ? "ompRetrying" : a.advisorWaiting?.length ? "ompAdvisorWaiting" : a.warming ? "ompWarming"
		: a.pending ? "ompPending" : state.isStreaming ? "ompRunning" : "ompSettled";
	const action = (action: Action, item?: string, text?: string) => send({ type: "omp_activity", conversationId: id, action, id: item, text });
	const goalOp = (op: "get" | "create" | "resume" | "pause" | "drop", objective?: string, tokenBudget?: number) =>
		send({ type: "omp_goal", conversationId: id, op, ...(objective ? { objective } : {}), ...(tokenBudget ? { tokenBudget } : {}) });
	const saveTodos = (next: TodoItem[]) => send({ type: "omp_set_todos", conversationId: id, phases: toPhases(next) });
	// OMP uses "Tasks" for an ungrouped list. Preserve it in writes and in
	// mixed lists, but don't repeat the section heading for a single default phase.
	const showPhases = a.todos.some(item => item.phase && item.phase !== "Tasks");
	return <section className="activity-panel" aria-label={t("rightPanelTask")} onKeyDown={event => {
		if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
		event.preventDefault();
		event.stopPropagation();
		dismiss();
	}}>
		<header>
			{docked && <h2>{t("rightPanelTask")}</h2>}
			<p role="status" aria-label={t(status)} title={t(status)} data-state={!connected ? "offline" : status === "ompSettled" ? "idle" : "busy"}>
				<span>{t(docked ? shortStatus[status] : status)}</span>
			</p>
			<button type="button" className="icon-btn activity-new-task" ref={addButton} aria-label={t("ompTodoAdd")}
				aria-controls={todoFormId} aria-expanded={!!editingTodo} title={t(editingTodo ? "close" : "ompTodoAdd")}
				onClick={() => {
					if (editingTodo) hideTodoForm();
					else { setOpen("todos", true); setAddingTodo(true); }
				}}>
				{editingTodo ? <FiX aria-hidden="true" /> : <FiPlus aria-hidden="true" />}
			</button>
			<label className="activity-jump" title={t("activitySection")}>
				<select aria-label={t("activitySection")} value="" onChange={event => jump(event.target.value as ActivitySection)}>
					<option value="" disabled>{t("activityJump")}</option>
					{(Object.keys(activitySections) as ActivitySection[]).map(name => <option value={name} key={name}>{t(activitySections[name].title)}</option>)}
				</select>
				<FiChevronDown aria-hidden="true" />
			</label>
		</header>
		<div className="omp-activity" ref={panel}>
			<ActivityGroup name="todos" groups={groups} defaultOpen={a.todos.length > 0} meta={!!a.todos.length && <>{a.todos.filter(item => item.status === "completed").length}/{a.todos.length}</>}>
				{!a.todos.length && !addingTodo && <p className="omp-note">{t("taskPanelEmpty")}</p>}
				{!!a.todos.length && <ul className="omp-todo-list">{a.todos.map((task, i) => <li key={task.phase + i} data-step={task.status}>
					{showPhases && task.phase && task.phase !== a.todos[i - 1]?.phase && <h4>{task.phase}</h4>}
					<button type="button" className="step-check" disabled={!connected} aria-label={t("activityTodoStatus") + " · " + task.text + " · " + stepStatus(t, task.status)}
						title={stepStatus(t, task.status)} onClick={() => saveTodos(a.todos.map((item, idx) => idx === i ? { ...item, status: nextStatus(item.status) } : item))}>
						{task.status === "completed" ? <FiCheck /> : task.status === "abandoned" ? <FiMinus /> : null}
					</button>
					<span>{task.text}</span>
					<button type="button" className="icon-btn" aria-label={t("ompTodoRemove")} disabled={!connected} onClick={() => saveTodos(a.todos.filter((_, idx) => idx !== i))}><FiX /></button>
				</li>)}</ul>}
				<form className="omp-inline-form" id={todoFormId} hidden={!addingTodo} onKeyDown={event => {
					if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
					event.preventDefault();
					event.stopPropagation();
					hideTodoForm();
				}} onSubmit={e => {
					e.preventDefault();
					if (!todoText.trim()) return;
					const next = [...a.todos, { phase: todoPhase.trim() || a.todos.at(-1)?.phase || "Tasks", text: todoText.trim(), status: "pending" }];
					if (saveTodos(next)) { setTodoText(""); hideTodoForm(); }
				}}>
					<input ref={todoInput} aria-label={t("ompTodoAdd")} placeholder={t("ompTodoAdd")} maxLength={2000} value={todoText} onChange={e => setTodoText(e.target.value)} />
					<input aria-label={t("ompTodoPhase")} placeholder={t("ompTodoPhase")} maxLength={240} value={todoPhase} onChange={e => setTodoPhase(e.target.value)} />
					<button className="btn" type="submit" disabled={!connected || !todoText.trim()}><FiPlus />{t("ompTodoAddBtn")}</button>
				</form>
			</ActivityGroup>
			<ActivityGroup name="goal" groups={groups} meta={a.goal && activityStatus(t, a.goal.status)}>
				{a.goal ? <div className="omp-goal-card">
					<p>{a.goal.objective}</p>
					{a.goal.tokensUsed !== undefined && <small>{a.goal.tokensUsed}{a.goal.tokenBudget ? ` / ${a.goal.tokenBudget}` : ""} tok</small>}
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
			</ActivityGroup>

			<OmpActivityThreads id={id} a={a} connected={connected} send={send} close={close} groups={groups}
				focus={active ? target : undefined} historyAgents={history.agents} streaming={state.isStreaming} />
			<ActivityGroup name="jobs" groups={groups} meta={history.jobs.length || undefined}>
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
			</ActivityGroup>
			<ActivityGroup name="session" groups={groups}>
				{a.fallback && <p>{t("ompFallback")}: <code>{a.fallback}</code></p>}
				{a.advisorWaiting && a.advisorWaiting.length > 0 && <p>{t("ompAdvisorWaiting")}: <code>{a.advisorWaiting.join(", ")}</code></p>}
				{a.ttsrRules && a.ttsrRules.length > 0 && <p>{t("ompTtsrRules")}: <code>{a.ttsrRules.join(", ")}</code></p>}
				<div className="activity-commands">
					<button disabled={!connected || state.isStreaming || state.omp?.bashRunning} onClick={() => action("compact")}><FiMinimize2 />{t("ompCompact")}</button>
					<button className="activity-destructive" disabled={!connected || state.isStreaming || state.omp?.bashRunning} onClick={() => action("clear_context")}><FiTrash2 />{t("ompClearContext")}</button>
					{state.isStreaming && !state.omp?.bashRunning && <button disabled={!connected} onClick={() => action("abort_bash")}><FiStopCircle />{t("ompAbortBash")}</button>}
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
						<button className="btn" type="submit" disabled={!connected || state.isStreaming || state.omp?.bashRunning}>{t("ompHandoff")}</button>
					</form>
				</details>
				<details className="omp-options">
					<summary><FiActivity />{t("ompEvents")}{!!a.events.length && <small>{a.events.length}</small>}</summary>
					{a.events.length ? <ol className="activity-events">{[...a.events].reverse().map((e,i) => <li key={i}><time>{new Date(e.at).toLocaleTimeString()}</time><code>{e.name}</code></li>)}</ol> : <p className="omp-note">{t("ompActivityEmpty")}</p>}
				</details>
			</ActivityGroup>
		</div>
	</section>;
}
