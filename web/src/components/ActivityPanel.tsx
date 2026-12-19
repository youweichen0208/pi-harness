import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ActivitySection, ActivityTarget } from "../activity-links";
import { stepStatus } from "../activity-labels";
import { activityHistory, jobKey, jobLabels, jobTitle } from "../activity-history";
import { CommandReader } from "./CommandReader";
import { matchToolResults, toolArguments } from "../tool-results";
import { durationText } from "../tool-presentation";
import { FiCheck, FiChevronDown, FiChevronRight, FiCornerUpRight, FiMinus, FiTrash2, FiX } from "react-icons/fi";
import { ActivityGroup, activityPreview, activitySections, type ActivityGroups } from "./ActivityGroup";
import { WorkStatus } from "./WorkspaceOverview";
import { elapsedLabel } from "../bash-presentation";
import { PiActivityThreads } from "./PiActivityThreads";
import type { ClientMessage, UiState } from "../types";
import { useT } from "../i18n";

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

export function EmptyTaskPanel({ title }: { title?: ReactNode }) {
	const t = useT();
	return <section className="activity-panel" aria-label={t("workspaceTasks")}>
		{title && <header>{title}</header>}
		<p className="panel-empty">{t("taskPanelEmpty")}</p>
	</section>;
}

interface ActivityProps {
	state: UiState;
	active: boolean;
	title?: ReactNode;
	target?: ActivityTarget;
	connected: boolean;
	send: (message: ClientMessage) => boolean;
	close: () => void;
	onShowChat: () => void;
}

export function ActivityPanel({ state, active, title, target, connected, send, close, onShowChat }: ActivityProps) {
	const t = useT(), id = state.conversationId;
	const docked = !!title;
	const panel = useRef<HTMLDivElement>(null);
	const [expanded, setExpanded] = useState<ActivityGroups["expanded"]>({});
	const setOpen = useCallback((section: ActivitySection, open: boolean) => {
		setExpanded(prev => ({ ...prev, [section]: open }));
	}, []);
	const [full, setFullList] = useState<ActivityGroups["full"]>({});
	const setFull = useCallback((section: ActivitySection, showAll: boolean) => {
		setFullList(prev => ({ ...prev, [section]: showAll }));
	}, []);
	const groups = { expanded, setOpen, full, setFull };
	const [destination, setDestination] = useState<Pick<ActivityTarget, "section" | "agentId" | "jobId">>();
	const a = state.activity;
	const [todoText, setTodoText] = useState(""), [todoPhase, setTodoPhase] = useState("");
	const [addingTodo, setAddingTodo] = useState(false);
	const todoFormId = useId();
	const addButton = useRef<HTMLButtonElement>(null);
	const todoInput = useRef<HTMLInputElement>(null);
	const returnToAdd = useRef(false);
	const editingTodo = addingTodo && expanded.todos;
	useLayoutEffect(() => {
		if (editingTodo) todoInput.current?.focus();
		else if (returnToAdd.current) {
			returnToAdd.current = false;
			const trigger = addButton.current ?? panel.current?.querySelector<HTMLElement>('[data-section="todos"]');
			trigger?.focus({ preventScroll: true });
		}
	}, [editingTodo]);
	function hideTodoForm() {
		returnToAdd.current = true;
		setAddingTodo(false);
	}
	const [log, setLog] = useState<{ key: string; command: string }>();
	const history = useMemo(() => activityHistory(state.messages, state.isStreaming, a?.agents, a?.jobs), [state.messages, state.isStreaming, a?.agents, a?.jobs]);
	const logJob = log && history.jobs.find(job => jobKey(job.source, job.id) === log.key);
	useEffect(() => { if (!active || !logJob) setLog(undefined); }, [active, logJob]);
	const jump = useCallback((name: ActivitySection, agentId?: string, jobId?: string) => {
		setOpen(name, true);
		if (agentId || jobId) setFull(name, true);
		setDestination({ section: name, agentId, jobId });
	}, [setOpen, setFull]);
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
			if (node instanceof HTMLDetailsElement) node.open = true;
			const inset = parseFloat(getComputedStyle(root).paddingTop);
			root.scrollTop += node.getBoundingClientRect().top - root.getBoundingClientRect().top - inset;
			node.focus({ preventScroll: true });
		}
	}, [destination]);
	useEffect(() => {
		if (active && connected && target && !target.revealOnly) send({ type: "pi_activity", action: "refresh", conversationId: id });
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
		if (target.revealOnly) {
			lastJump.current = target;
			setOpen(section, true);
			if (panel.current) panel.current.scrollTop = 0;
			return;
		}
		const frame = requestAnimationFrame(() => {
			lastJump.current = target;
			jump(section, agentId, jobId);
		});
		return () => cancelAnimationFrame(frame);
	}, [target, active, id, !!a, jump, setOpen]);
	if (!a) return <EmptyTaskPanel title={title} />;
	const status = !connected ? "toolLiveDisconnected" : state.runtime?.bashRunning ? "piBashBusy" : a.compacting ? "piCompacting"
		: a.retrying ? "piRetrying"
		: a.pending ? "piPending" : state.isStreaming ? "piRunning" : "piSettled";
	function openLog(source: string, key: string) {
		const launch = [...matchToolResults(state.messages).values()].find(m => m.result.id === source && m.call.name === "bash_task");
		const command = toolArguments(launch?.call.argumentsText).command;
		setLog({ key, command: typeof command === "string" ? command : "" });
	}
	function showResult(messageId: string) {
		onShowChat();
		close();
		// Tool results have no standalone row. Reveal the precise call, even
		// if another turn reused the provider's call ID.
		for (const match of matchToolResults(state.messages).values()) {
			if (match.result.id !== messageId) continue;
			const detail = { messageId: state.messages[match.callIndex].id, toolCallId: match.call.id };
			window.dispatchEvent(new CustomEvent("pi:jump-tool", { detail }));
			return;
		}
		window.dispatchEvent(new CustomEvent("pi:jump-message", { detail: { messageId } }));
	}
	// The socket can be connected before Pi can accept edits. Keep the draft
	// editable during startup, but don't clear it by submitting too early.
	const jobCancelBlocker = !connected ? t("toolLiveDisconnected")
		: state.runtime?.tui ? t("piReturnWeb")
		: !state.runtime?.ready ? t(state.runtime?.needsModel ? "piSetupTitle" : "loadingSession") : undefined;
	const todoBlocker = jobCancelBlocker ?? (state.plan ? t("slashLimit_normal") : undefined);
	const saveTodos = (next: TodoItem[]) => !todoBlocker && send({ type: "pi_set_todos", conversationId: id, phases: toPhases(next) });
	// Pi uses "Tasks" for an ungrouped list. Preserve it in writes and in
	// mixed lists, but don't repeat the section heading for a single default phase.
	const completed = a.todos.filter(item => item.status === "completed").length;
	const showPhases = a.todos.some(item => item.phase && item.phase !== "Tasks");
	const current = a.todos.findIndex(t => t.status === "in_progress");
	const todoIndexes = activityPreview(a.todos.map((_, i) => i), full.todos,
		current >= 0 ? current : a.todos.findIndex(t => t.status === "pending"));
	return <section className="activity-panel" aria-label={t("workspaceTasks")} onKeyDown={event => {
		if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
		event.preventDefault();
		event.stopPropagation();
		dismiss();
	}}>
		<header>
			{title}
			<span role="status" aria-label={t(status)} title={t(status)} data-state={!connected ? "offline" : status === "piSettled" ? "idle" : "busy"} />
			{!docked && <label className="activity-jump" title={t("activitySection")}>
				<select aria-label={t("activitySection")} value="" onChange={event => jump(event.target.value as ActivitySection)}>
					<option value="" disabled>{t("activityJump")}</option>
					{(Object.keys(activitySections) as (keyof typeof activitySections)[]).map(name => <option value={name} key={name}>{t(activitySections[name].title)}</option>)}
				</select>
				<FiChevronDown aria-hidden="true" />
			</label>}
		</header>
		{active && log && logJob?.outputUrl && <CommandReader key={logJob.outputUrl} source={{ command: log.command, job: logJob }} close={() => setLog(undefined)} />}
		<div className="pi-activity" ref={panel}>
			<ActivityGroup name="todos" groups={groups} count={a.todos.length} meta={!!a.todos.length && <>
				<span>{completed}/{a.todos.length}</span>
				<progress className={completed === a.todos.length ? "complete" : undefined} aria-hidden="true" value={completed} max={a.todos.length} />
			</>}>
				{!!a.todos.length && <ul className="pi-todo-list">{todoIndexes.map(i => {
					const task = a.todos[i];
					return <li key={JSON.stringify([task.phase, task.text, i])} data-step={task.status}>
						{showPhases && task.phase && (i === todoIndexes[0] || task.phase !== a.todos[i - 1]?.phase) && <h4>{task.phase}</h4>}
						<button type="button" className="step-check" disabled={!!todoBlocker} aria-label={t("activityTodoStatus") + " · " + task.text + " · " + stepStatus(t, task.status)}
							title={todoBlocker ?? stepStatus(t, task.status)} onClick={() => saveTodos(a.todos.map((item, idx) => idx === i ? { ...item, status: nextStatus(item.status) } : item))}>
							{task.status === "completed" ? <FiCheck /> : task.status === "abandoned" ? <FiMinus /> : null}
						</button>
						<details className="todo-details" onKeyDown={event => {
							if (event.key !== "Escape" || !event.currentTarget.open || event.nativeEvent.isComposing) return;
							event.preventDefault();
							event.stopPropagation();
							event.currentTarget.open = false;
							event.currentTarget.querySelector("summary")?.focus();
						}}>
							<summary title={task.text}>
								<span>{task.text.split("/").map((part, j) => (
									<Fragment key={j}>{j > 0 && <>/<wbr /></>}{part}</Fragment>
								))}</span>
							</summary>
							<button type="button" className="icon-btn todo-remove" disabled={!!todoBlocker} title={todoBlocker} onClick={() => {
								if (saveTodos(a.todos.filter((_, idx) => idx !== i))) jump("todos");
							}}>
								<FiTrash2 aria-hidden="true" />{t("piTodoRemove")}
							</button>
						</details>
					</li>;
				})}</ul>}
				{!addingTodo && <div className="pi-note todo-actions">
					{!a.todos.length && <span>{t("taskPanelEmpty")}</span>}
					<button type="button" className="activity-new-task" ref={addButton} aria-label={t("piTodoAdd")}
						aria-controls={todoFormId} onClick={() => { setOpen("todos", true); setAddingTodo(true); }}>{t("taskAddInline")}</button>
				</div>}
				<form className="pi-inline-form" id={todoFormId} hidden={!addingTodo} onKeyDown={event => {
					if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
					event.preventDefault();
					event.stopPropagation();
					hideTodoForm();
				}} onSubmit={e => {
					e.preventDefault();
					if (!todoText.trim()) return;
					const next = [...a.todos, { phase: todoPhase.trim() || a.todos.at(-1)?.phase || "Tasks", text: todoText.trim(), status: "pending" }];
					if (saveTodos(next)) {
						setFull("todos", true);
						setTodoText("");
						setAddingTodo(false);
						jump("todos");
					}
				}}>
					<input ref={todoInput} aria-label={t("piTodoAdd")} placeholder={t("piTodoAdd")} maxLength={2000} value={todoText} onChange={e => setTodoText(e.target.value)} />
					<input aria-label={t("piTodoPhase")} placeholder={t("piTodoPhase")} maxLength={240} value={todoPhase} onChange={e => setTodoPhase(e.target.value)} />
					<div className="todo-form-actions">
						<button className="btn" type="submit" disabled={!!todoBlocker || !todoText.trim()}>{t("piTodoAddBtn")}</button>
						<button type="button" className="icon-btn" aria-label={t("close")} onClick={hideTodoForm}><FiX /></button>
					</div>
					{todoBlocker && <p className="pi-note" aria-live="polite">{todoBlocker}</p>}
				</form>
			</ActivityGroup>
			<PiActivityThreads id={id} a={a} connected={connected} send={send} groups={groups}
				focus={active ? target : undefined} historyAgents={history.agents} streaming={state.isStreaming} />
			<ActivityGroup name="jobs" groups={groups} count={history.jobs.length} meta={history.jobs.length || undefined}>
				{!history.jobs.length && <p className="pi-note">{t(a.pending ? "piPending" : "piActivityEmpty")}</p>}
				{history.jobs.some(j => j.status === "running") && <p className="pi-note">{t("jobHoldsWorker")}</p>}
				{activityPreview(history.jobs, full.jobs, job => job.status === "running").map(job => {
					const title = jobTitle(job);
					const status = t(jobLabels[job.status]);
					const duration = job.durationMs;
					const key = jobKey(job.source, job.id);
					return <details key={key} tabIndex={-1} className="activity-job" data-job-id={job.id} data-job-key={key} data-status={job.status}>
						<summary title={title + " · " + status}>
							<WorkStatus status={job.status} />
							<span className="job-name" dir="auto">{title}</span>
							<span className="tool-sr">{status}</span>
							{duration !== undefined && <small>{duration < 1000 ? durationText(duration) : elapsedLabel(duration / 1000)}</small>}
							<FiChevronRight className="job-chevron" aria-hidden="true" />
						</summary>
						<div className="job-info">
							<small>{status}{job.exitCode !== undefined && " · exit " + job.exitCode}</small>
							{job.label && job.label !== title && <p dir="auto">{job.label}</p>}
							{job.truncated && <small>{t("jobTruncated")}</small>}
							{job.outputUrl && job.type === "bash_task" && <button type="button" onClick={() => openLog(job.source, key)}>{t("viewCommandLog")}</button>}
							{job.outputUrl && <a href={job.outputUrl} download>{t("downloadFile")}</a>}
							{job.outputUrl && job.status === "running" && <button type="button" disabled={!!jobCancelBlocker}
								onClick={() => send({ type: "job_cancel", conversationId: id, id: job.id })}>{t("stop")}</button>}
							{job.source && <button type="button" onClick={() => showResult(job.delivery ?? job.report ?? job.source)}>
								<FiCornerUpRight aria-hidden="true" />{t("activityBack")}
							</button>}
						</div>
					</details>;
				})}
			</ActivityGroup>
		</div>
	</section>;
}
