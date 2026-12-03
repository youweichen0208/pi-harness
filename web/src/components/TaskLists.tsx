import { useEffect, useMemo, useState } from "react";
import { FiCheckCircle, FiCircle, FiClock, FiMinusCircle, FiChevronRight } from "react-icons/fi";
import { useT } from "../i18n";
import type { BackgroundCommand, EngineeringTodo, UiMessage } from "../types";
import { elapsedLabel } from "../bash-presentation";

const marks = { pending: FiCircle, completed: FiCheckCircle, in_progress: FiClock, cancelled: FiMinusCircle };
const todoLabels = { pending: "todoPending", completed: "progressCompleted", in_progress: "taskStepCurrent", cancelled: "progressCancelled" } as const;

export function TodoList({ list }: { list: EngineeringTodo }) {
	const t = useT();
	const [open, setOpen] = useState(true);
	const total = list.items.filter(item => item.status !== "cancelled").length;
	const done = list.items.filter(item => item.status === "completed").length;
	return <section className="task-section engineering-list">
		<button type="button" className="task-section-heading" aria-expanded={open} onClick={() => setOpen(!open)}>
			<FiChevronRight className={open ? "open" : ""} />{t("progressTodo")}<span className="task-section-count">{total ? t("progressCount", { done, total }) : t("progressCancelled")}</span>
		</button>
		{open && <ul className="task-outcomes">{list.items.map(item => {
			const Mark = marks[item.status];
			return <li key={item.id} className={item.status} title={item.evidence}><span role="img" aria-label={t(todoLabels[item.status])}><Mark aria-hidden="true" /></span>{item.title}</li>;
		})}</ul>}
	</section>;
}

const commandLabels = {
	foreground: "progressRunning", background: "progressBackgroundRunning", done: "progressCompleted", failed: "progressFailed",
	interrupted: "progressInterrupted", timed_out: "progressTimeout", stopped: "progressStopped",
} as const;

export function BackgroundList({ commands, messages }: { commands: BackgroundCommand[]; messages: UiMessage[] }) {
	const t = useT();
	const [open, setOpen] = useState(true);
	const [now, setNow] = useState(Date.now);
	const calls = useMemo(() => new Map(messages.filter(m => m.role === "assistant" && m.entryId).map(m => [m.entryId!, m])), [messages]);
	const ticking = open && commands.some(command => command.state === "background");
	useEffect(() => {
		if (!ticking) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [ticking]);
	function row(command: BackgroundCommand) {
		const message = command.assistantEntryId && calls.get(command.assistantEntryId);
		const jump = message && message.content.some(b => b.type === "toolCall" && b.id === command.id && b.name === (command.nodeId ? "remote_exec" : "bash"));
		const label = command.command?.replace(/\s+/g, " ").trim() || command.id;
		const end = command.endedAt ?? (command.state === "background" || command.state === "foreground" ? now : undefined);
		return <li key={command.id}>
			{jump ? <button type="button" title={label} onClick={() => window.dispatchEvent(new CustomEvent("pi:jump-tool", { detail: { messageId: message.id, toolCallId: command.id } }))}>{label}</button> : <code title={label}>{label}</code>}
			<small>{t(commandLabels[command.state])} · {command.nodeId ?? t("progressLocal")} · {end === undefined ? t("progressUnknownDuration") : elapsedLabel((end - command.startedAt) / 1000)}</small>
		</li>;
	}
	return <section className="task-section task-background">
		<button type="button" className="task-section-heading" aria-expanded={open} onClick={() => setOpen(!open)}><FiChevronRight className={open ? "open" : ""} />{t("progressBackground")}</button>
		{open && <ul className="task-command-list">{commands.map(row)}</ul>}
	</section>;
}
