import { FiArrowUpRight, FiCheck, FiCheckCircle, FiChevronRight, FiMinus } from "react-icons/fi";
import { useState } from "react";
import { openActivity } from "../activity-links";
import { stepStatus } from "../activity-labels";
import { executionText, useT } from "../i18n";
import type { OmpTodo } from "../types";
import { useDisclosure } from "./ChatDisclosure";

function StepRows({ todos }: { todos: OmpTodo[] }) {
	const t = useT();
	return todos.map((task, i) => <div key={i} data-step={task.status}>
		{task.phase && task.phase !== todos[i - 1]?.phase && <h4>{task.phase}</h4>}
		<div className="execution-step"><span className="step-check" role="img"
			aria-label={stepStatus(t, task.status)}>
			{task.status === "completed" && <FiCheck />}{task.status === "abandoned" && <FiMinus />}
		</span><span>{task.text}</span></div>
	</div>);
}

/** The tool's own snapshot can differ from the conversation's current checklist. */
export function ToolSteps({ todos, requested, full }: { todos: OmpTodo[]; requested: boolean; full: boolean }) {
	const t = useT();
	const [showAll, setShowAll] = useState(false);
	const limit = 5;
	const done = todos.filter(item => item.status === "completed").length;
	return <section className="tool-steps">
		<div className="tool-steps-label">{requested ? executionText("toolRequestedSteps") : executionText("stepsProgress", { done, total: todos.length })}</div>
		<StepRows todos={full || showAll ? todos : todos.slice(0, limit)} />
		{!full && todos.length > limit && <button type="button" className="tool-fields-more" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
			{showAll ? t("collapseCode") : t("toolMoreFields", { count: todos.length - limit })}
		</button>}
	</section>;
}

export function StepProgress({ id, todos, conversationId }: { id: string; todos: OmpTodo[]; conversationId?: string }) {
	const t = useT();
	const [open, toggle] = useDisclosure("steps:" + id, false);
	const done = todos.filter(task => task.status === "completed").length;
	const total = todos.length;
	if (!total) return null;
	return <>
		<button type="button" className="execution-disclosure execution-progress" aria-expanded={open} onClick={toggle}
			aria-label={t("stepsProgress", { done, total })}>
			{done === total ? <FiCheckCircle className="progress-complete" aria-hidden="true" /> : <svg viewBox="0 0 18 18" aria-hidden="true" width="17" height="17" fill="none" strokeWidth="2.25" stroke="currentColor">
				<circle cx="9" cy="9" r="7" opacity=".23" />
				<circle cx="9" cy="9" r="7" pathLength="100" strokeDasharray={String(done / total * 100) + " 100"} transform="rotate(-90 9 9)" />
			</svg>}
			<span>{done}/{total} {total === 1 ? "step" : "steps"}</span><FiChevronRight className="execution-chevron" />
		</button>
		{open && <section className="execution-checklist" aria-label={t("ompTodos")}>
			<StepRows todos={todos} />
			{conversationId && <button type="button" className="execution-open-tasks" onClick={() => openActivity(conversationId, "todos")}>{t("openActivity")} <FiArrowUpRight /></button>}
		</section>}
	</>;
}
