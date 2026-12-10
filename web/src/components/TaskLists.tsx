import { Fragment, useMemo, useState } from "react";
import { FiCheckCircle, FiCircle, FiClock, FiMinusCircle, FiChevronRight } from "react-icons/fi";
import { UiIcon } from "./UiIcon";
import { useT } from "../i18n";
import type { BackgroundCommand, EngineeringTodo, UiMessage } from "../types";

const marks = { pending: FiCircle, completed: FiCheckCircle, in_progress: FiClock, cancelled: FiMinusCircle };
export const todoLabels = { pending: "todoPending", completed: "progressCompleted", in_progress: "taskStepCurrent", cancelled: "progressCancelled" } as const;
export type TodoStatus = keyof typeof marks;

export function isTodoStatus(value: unknown): value is TodoStatus {
	return typeof value === "string" && Object.hasOwn(marks, value);
}

function todoItems(value: unknown): EngineeringTodo["items"] | undefined {
	return Array.isArray(value) && value.every(item => item && typeof item.id === "string" &&
		typeof item.title === "string" && isTodoStatus(item.status) &&
		(item.evidence === undefined || typeof item.evidence === "string")) ? value : undefined;
}

export function parseTodoItems(output: string): EngineeringTodo["items"] | undefined {
	try { return todoItems(JSON.parse(output)?.items); } catch { /* Partial or legacy output stays available in tool details. */ }
}

/** A rejected update answers with the list as it is now; the chat shows that list instead of its JSON. */
export function parseTodoConflict(output: string): { error: string; revision?: number; items: EngineeringTodo["items"] } | undefined {
	try {
		const parsed = JSON.parse(output) as { error?: unknown; current?: { revision?: unknown; items?: unknown } } | null;
		const items = todoItems(parsed?.current?.items);
		if (typeof parsed?.error !== "string" || !items) return undefined;
		return { error: parsed.error.trim(), revision: typeof parsed.current?.revision === "number" ? parsed.current.revision : undefined, items };
	} catch { /* Other failures keep their plain error text. */ }
}

export function TodoStatusMark({ status }: { status: TodoStatus }) {
	const Mark = marks[status];
	return <span className={`todo-status-mark ${status}`} aria-hidden="true"><Mark /></span>;
}

export function TodoItems({ items }: { items: EngineeringTodo["items"] }) {
	const t = useT();
	return <ul className="task-outcomes">{items.map(item => {
		const Mark = marks[item.status];
		return <li key={item.id} className={item.status} title={item.evidence}>
			<span role="img" aria-label={t(todoLabels[item.status])}><Mark aria-hidden="true" /></span>
			<div>{item.title.split(/([/\\])/u).map((part, i) =>
				part === "/" || part === "\\" ? <Fragment key={i}>{part}<wbr /></Fragment> : part)}</div>
		</li>;
	})}</ul>;
}

export function TodoProgress({ done, total }: { done: number; total: number }) {
	const t = useT();
	return <small className="todo-row-count todo-progress">
		<span className="todo-progress-track" aria-hidden="true"><i style={{ width: `${total ? 100 * done / total : 0}%` }} /></span>
		{t("progressCount", { done, total })}
	</small>;
}

export function TodoList({ list }: { list: EngineeringTodo }) {
	const t = useT();
	const [open, setOpen] = useState(true);
	const total = list.items.filter(item => item.status !== "cancelled").length;
	const done = list.items.filter(item => item.status === "completed").length;
	return <section className="task-section engineering-list">
		<button type="button" className="task-section-heading" aria-expanded={open} onClick={() => setOpen(!open)}>
			<UiIcon name="checklist" />{t("progressTodo")}
			<span className="task-section-count">{total ? <TodoProgress done={done} total={total} /> : t("progressCancelled")}</span>
			<FiChevronRight aria-hidden="true" className={open ? "open" : ""} />
		</button>
		{open && <TodoItems items={list.items} />}
	</section>;
}

const commandLabels = {
	foreground: "progressRunning", background: "progressBackgroundRunning", done: "progressCompleted", failed: "progressFailed",
	interrupted: "progressInterrupted", timed_out: "progressTimeout", stopped: "progressStopped",
} as const;
/** The panel reuses the chat command status dots, so a command reads the same in both places. */
const commandDots = {
	foreground: "running", background: "background", done: "success",
	failed: "failed", interrupted: "failed", timed_out: "failed", stopped: "cancelled",
} as const;

export function BackgroundList({ commands, messages }: { commands: BackgroundCommand[]; messages: UiMessage[] }) {
	const t = useT();
	const [open, setOpen] = useState(true);
	const calls = useMemo(() => new Map(messages.filter(m => m.role === "assistant" && m.entryId).map(m => [m.entryId!, m])), [messages]);
	function row(command: BackgroundCommand) {
		const message = command.assistantEntryId && calls.get(command.assistantEntryId);
		const jump = message && message.content.some(b => b.type === "toolCall" && b.id === command.id && b.name === (command.nodeId ? "remote_exec" : "bash"));
		const label = command.description || command.command?.replace(/\s+/g, " ").trim() || command.id;
		const active = command.state === "background" || command.state === "foreground";
		const state = t(commandLabels[command.state]);
		return <li key={command.id} data-state={command.state}>
			<span className={`command-status-dot ${commandDots[command.state]}`} role="img" aria-label={state} title={state} />
			<div className="task-command-body">
				{jump ? <button type="button" title={label} onClick={() => window.dispatchEvent(new CustomEvent("pi:jump-tool", { detail: { messageId: message.id, toolCallId: command.id } }))}><span className={active ? "tool-live-flow" : undefined}>{label}</span><UiIcon name="external" /></button> : <code title={label}><span className={active ? "tool-live-flow" : undefined}>{label}</span></code>}
				<small>{!active && command.state !== "done" && <span className="task-command-state">{state} · </span>}{command.nodeId ?? t("progressLocal")}</small>
			</div>
		</li>;
	}
	const running = commands.filter(command => command.state === "background");
	const history = commands.filter(command => command.state !== "background");
	return <section className="task-section task-background">
		<button type="button" className="task-section-heading" aria-expanded={open} onClick={() => setOpen(!open)}>
			<UiIcon name="squareTerminal" />{t("progressBackground")}
			<span className="task-section-count">{running.length ? t("progressRunningCount", { count: running.length }) : null}</span>
			<FiChevronRight aria-hidden="true" className={open ? "open" : ""} />
		</button>
		{open && !!running.length && <ul className="task-command-list">{running.map(row)}</ul>}
		{open && !!history.length && <details className="task-command-history">
			<summary><FiChevronRight aria-hidden="true" /><span>{t("taskCommandHistory")} ({history.length})</span></summary>
			<ul className="task-command-list">{history.map(row)}</ul>
		</details>}
	</section>;
}
