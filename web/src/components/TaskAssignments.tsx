import type { ReactNode } from "react";
import { FiArrowUpRight, FiChevronRight, FiCornerDownRight, FiGitBranch } from "react-icons/fi";
import ReactMarkdown from "react-markdown";
import { activityStatus } from "../activity-labels";
import { jobKey, jobLabels, jobState } from "../activity-history";
import { openActivity } from "../activity-links";
import { useT } from "../i18n";
import { taskPreview, type Assignment, type TaskAssignments } from "../task-presentation";
import { useDisclosure } from "./ChatDisclosure";

interface TaskLinks {
	conversationId?: string;
	onNavigate?: () => void;
	resultId?: string;
	streaming: boolean;
}

function AssignmentLinks({ row, conversationId, resultId, streaming, compact, onNavigate }: TaskLinks & { row: Assignment; compact?: boolean }) {
	const t = useT();
	const { agent, job, title, instructions } = row;
	const state = job && jobState(job, streaming);
	return <>
		{agent && <button type="button" className="execution-agent" data-agent-id={agent.id} data-status={agent.status}
			title={t("viewAgent") + " · " + title} disabled={!conversationId}
			onClick={() => { onNavigate?.(); if (conversationId) openActivity(conversationId, "agents", { agentId: agent.id }); }}>
			{!compact && <span className="tool-sr">{t("viewAgent")} · {title}</span>}
			{compact && <><FiGitBranch aria-hidden="true" /><strong>{title}</strong><span>{taskPreview(instructions)}</span></>}
			<small>{activityStatus(t, agent.status)}</small><FiArrowUpRight aria-hidden="true" />
		</button>}
		{job && state && <button type="button" className="execution-job" data-job-id={job.id} data-status={state} disabled={!conversationId}
			title={t("toolJobDetails") + " · " + (job.label || job.id)}
			onClick={() => { onNavigate?.(); if (conversationId) openActivity(conversationId, "jobs", { jobId: jobKey(resultId ?? "", job.id) }); }}>
			<FiCornerDownRight aria-hidden="true" />
			<span className="tool-sr">{t("toolJobDetails")} · {job.label || job.id}</span>
			<small className={agent && agent.status === state ? "tool-sr" : undefined}>{t(jobLabels[state])}</small>
			{job.exitCode !== undefined && <small>exit {job.exitCode}</small>}
		</button>}
	</>;
}

// One row per assignment, even when OMP also publishes a background job.
export function TaskShortcuts({ tasks, ...links }: TaskLinks & { tasks: TaskAssignments }) {
	return tasks.rows.map(row => (row.agent || row.job) && <div key={row.title} className="tool-task-shortcut">
		{!row.agent && <strong>{row.title}</strong>}
		<AssignmentLinks row={row} compact {...links} />
	</div>);
}

function TaskSection({ id, title, text, row, children }: {
	id: string; title: string; text: string; row?: Assignment; children?: ReactNode;
}) {
	const t = useT();
	const [open, toggle] = useDisclosure(id, false);
	return <section className={row ? "tool-task" : "tool-context"}>
		<div className="tool-task-line">
			<button type="button" className="tool-task-toggle" aria-expanded={open} onClick={toggle}>
				<FiChevronRight aria-hidden="true" />
				<strong title={title}>{title}</strong>
				{row?.role && row.role !== title && <small title={row.role}>{row.role}</small>}
				{!open && <span dir="auto">{taskPreview(text)}</span>}
			</button>
			{children}
		</div>
		{open && <div className="tool-task-body">
			{row?.scope && <p><strong>{t("toolTaskScope")}</strong> {row.scope}</p>}
			{!!row?.tools.length && <p><strong>{t("toolTaskTools")}</strong> {row.tools.join(", ")}</p>}
			{/* Treat tool input as a document, never as a source of remote images or interactive links. */}
			<ReactMarkdown allowedElements={["p", "em", "strong", "ul", "ol", "li", "code", "pre", "blockquote", "br", "h1", "h2", "h3", "h4", "h5", "h6"]} unwrapDisallowed>
				{text}
			</ReactMarkdown>
		</div>}
	</section>;
}

export function TaskList({ tasks, disclosureId, ...links }: TaskLinks & { tasks: TaskAssignments; disclosureId: string }) {
	const t = useT();
	return <div className="tool-assignments">
		{tasks.context && <TaskSection id={"context:" + disclosureId} title={t("toolSharedContext")} text={tasks.context} />}
		{tasks.rows.map(row => <TaskSection key={row.title} id={JSON.stringify(["assignment", disclosureId, row.title])}
			row={row} title={row.title} text={row.instructions}>
			<AssignmentLinks row={row} {...links} />
		</TaskSection>)}
	</div>;
}
