import { useEffect, useState } from "react";
import { FiX } from "react-icons/fi";
import type { ClientMessage, ServerMessage, UiState } from "../types";
import { useT } from "../i18n";
import { isTopDialog, useDialogFocus } from "../use-dialog-focus";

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

export function OmpActivity({ state, connected, send }: { state: UiState | null; connected: boolean; send: (m: ClientMessage) => boolean }) {
	const t = useT(), id = state?.conversationId;
	const [open, setOpen] = useState(false), [question, setQuestion] = useState(""), [target, setTarget] = useState("");
	const [goalInput, setGoalInput] = useState(""), [goalBudget, setGoalBudget] = useState("");
	const [handoffNote, setHandoffNote] = useState("");
	const [todoText, setTodoText] = useState(""), [todoPhase, setTodoPhase] = useState("");
	const [transcript, setTranscript] = useState<Extract<ServerMessage, { type: "omp_subagent_transcript" }>>();
	const ref = useDialogFocus<HTMLElement>(open);
	useEffect(() => {
		setOpen(false); setQuestion(""); setTarget(""); setGoalInput(""); setGoalBudget(""); setHandoffNote(""); setTodoText(""); setTodoPhase(""); setTranscript(undefined);
		const show = (e: Event) => { if (!(e instanceof CustomEvent) || e.detail.conversationId === id) setOpen(true); };
		const receive = (e: Event) => { const msg = (e as CustomEvent).detail; if (msg.conversationId === id) setTranscript(msg); };
		window.addEventListener("omp_activity_open", show); window.addEventListener("omp_subagent_transcript", receive);
		return () => { window.removeEventListener("omp_activity_open", show); window.removeEventListener("omp_subagent_transcript", receive); };
	}, [id]);
	useEffect(() => {
		if (!open || !id) return;
		if (connected) send({ type: "omp_activity", action: "refresh", conversationId: id });
		const key = (e: KeyboardEvent) => { if (e.key === "Escape" && isTopDialog(ref.current)) setOpen(false); };
		document.addEventListener("keydown", key); return () => document.removeEventListener("keydown", key);
	}, [open, connected, id, send, ref]);
	const a = state?.omp?.activity;
	if (!open || !id || !a || state.wiki) return null;
	const action = (action: Action, item?: string, text?: string) => send({ type: "omp_activity", conversationId: id, action, id: item, text });
	const goalOp = (op: "get" | "create" | "resume" | "pause" | "drop", objective?: string, tokenBudget?: number) =>
		send({ type: "omp_goal", conversationId: id, op, ...(objective ? { objective } : {}), ...(tokenBudget ? { tokenBudget } : {}) });
	const saveTodos = (next: TodoItem[]) => send({ type: "omp_set_todos", conversationId: id, phases: toPhases(next) });
	return <div className="modal-backdrop"><section className="modal" ref={ref} role="dialog" aria-modal="true" aria-labelledby="omp-activity-title" tabIndex={-1}>
		<div className="modal-head"><h2 id="omp-activity-title">{t("ompActivity")}</h2><button className="icon-btn" aria-label={t("close")} onClick={() => setOpen(false)}><FiX /></button></div>
		<div className="modal-body omp-activity"><p role="status">{t(a.compacting ? "ompCompacting" : a.retrying ? "ompRetrying" : a.advisorWaiting?.length ? "ompAdvisorWaiting" : a.warming ? "ompWarming" : a.pending ? "ompPending" : state.isStreaming ? "ompRunning" : "ompSettled")}</p>
			{a.fallback && <p>{t("ompFallback")}: <code>{a.fallback}</code></p>}
			{a.advisorWaiting && a.advisorWaiting.length > 0 && <p>{t("ompAdvisorWaiting")}: <code>{a.advisorWaiting.join(", ")}</code></p>}
			{a.ttsrRules && a.ttsrRules.length > 0 && <p>{t("ompTtsrRules")}: <code>{a.ttsrRules.join(", ")}</code></p>}
			<div className="omp-activity-actions">
				<button className="btn" disabled={!connected || state.isStreaming} onClick={() => action("compact")}>{t("ompCompact")}</button>
				<button className="btn" disabled={!connected || state.isStreaming} onClick={() => action("clear_context")}>{t("ompClearContext")}</button>
				{state.isStreaming && <button className="btn" disabled={!connected} onClick={() => action("abort_bash")}>{t("ompAbortBash")}</button>}
				{a.retrying && <button className="btn" disabled={!connected} onClick={() => action("abort_retry")}>{t("ompAbortRetry")}</button>}
			</div>
			<section className="omp-activity-section">
				<h3>{t("ompGoal")}</h3>
				{a.goal ? <div className="omp-goal-card">
					<p><strong>{a.goal.objective}</strong> · <span>{a.goal.status}</span>{a.goal.tokensUsed !== undefined && <> · {a.goal.tokensUsed}{a.goal.tokenBudget ? ` / ${a.goal.tokenBudget}` : ""} tok</>}</p>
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
			<section className="omp-activity-section">
				<h3>{t("ompHandoff")}</h3>
				<form className="omp-inline-form" onSubmit={e => {
					e.preventDefault();
					if (action("handoff", undefined, handoffNote.trim() || undefined)) setHandoffNote("");
				}}>
					<input aria-label={t("ompHandoffHint")} placeholder={t("ompHandoffHint")} maxLength={4000} value={handoffNote} onChange={e => setHandoffNote(e.target.value)} />
					<button className="btn" type="submit" disabled={!connected || state.isStreaming}>{t("ompHandoff")}</button>
				</form>
			</section>
			<section className="omp-activity-section">
				<h3>{t("ompTodos")}</h3>
				{a.todos.length > 0 && <ul className="omp-todo-list">{a.todos.map((task, i) => <li key={`${task.phase}-${i}`}>
					<button type="button" className="btn" disabled={!connected} onClick={() => saveTodos(a.todos.map((item, idx) => idx === i ? { ...item, status: nextStatus(item.status) } : item))}>{task.status}</button>
					<span>{task.phase} · {task.text}</span>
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
			{a.agents.map(agent => <article key={agent.id}><h3>{agent.name} · {agent.id}</h3><p>{agent.task} ({agent.status})</p>
				<button className="btn" disabled={!connected} onClick={() => action("transcript", agent.id)}>{t("ompTranscript")}</button>
				<button className="btn" disabled={!connected} onClick={() => setTarget(agent.id)}>{t("ompSteer")}</button>
				<button className="btn" disabled={!connected} onClick={() => action("cancel", agent.id)}>{t("cancel")}</button></article>)}
			{transcript && <details open><summary>{transcript.subagentId}</summary>{transcript.messages.map(m => <div key={m.id} className="omp-subagent-msg"><strong>{m.role}</strong>{m.content.map((b, idx) => {
				if (b.type === "thinking" && "thinking" in b && typeof b.thinking === "string") return <details key={idx}><summary>{b.redacted ? t("thinkingRedacted") : t("waitThinking")}</summary>{b.thinking && <pre>{b.thinking}</pre>}</details>;
				if (b.type === "toolCall" && "name" in b && typeof b.name === "string") return <p key={idx}><code>{b.name}</code>{"argumentsText" in b && typeof b.argumentsText === "string" ? ` ${b.argumentsText}` : ""}</p>;
				if (b.type === "text" && "text" in b && typeof b.text === "string") return <p key={idx}>{b.text}</p>;
				return null;
			})}</div>)}</details>}
			<form onSubmit={e => { e.preventDefault(); if (action(target ? "steer" : "btw", target || undefined, question)) { setQuestion(""); setTarget(""); } }}>
				<label>{target ? t("ompSteer") + " · " + target : t("ompSideQuestion")}<textarea required maxLength={16000} value={question} onChange={e => setQuestion(e.target.value)} /></label>
				<button className="btn primary" disabled={!connected || !question.trim()}>{t("ok")}</button>{target && <button type="button" className="btn" onClick={() => setTarget("")}>{t("cancel")}</button>}
			</form>
			{a.questions.map(q => <details key={q.id} open><summary>{q.question} ({q.status})</summary><p>{q.answer}</p>{q.status === "running" && <button className="btn" disabled={!connected} onClick={() => action("btw_cancel", q.id)}>{t("cancel")}</button>}</details>)}
			<details><summary>{t("ompEvents")}</summary><ol>{[...a.events].reverse().map((e,i) => <li key={i}><time>{new Date(e.at).toLocaleTimeString()}</time> · <code>{e.name}</code></li>)}</ol></details>
		</div></section></div>;
}
