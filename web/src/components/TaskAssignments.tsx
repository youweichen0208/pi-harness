import type { ReactNode } from "react";
import { FiArrowUpRight, FiChevronRight, FiCornerDownRight, FiGitBranch } from "react-icons/fi";
import ReactMarkdown from "react-markdown";
import { activityStatus } from "../activity-labels";
import { jobKey, jobLabels, jobState, jobTitle } from "../activity-history";
import { openActivity } from "../activity-links";
import { executionText, useT } from "../i18n";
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
			<small>{activityStatus(executionText, agent.status)}</small><FiArrowUpRight aria-hidden="true" />
		</button>}
		{job && state && <button type="button" className="execution-job" data-job-id={job.id} data-status={state} disabled={!conversationId}
			title={t("toolJobDetails") + " · " + jobTitle(job)}
			onClick={() => { onNavigate?.(); if (conversationId) openActivity(conversationId, "jobs", { jobId: jobKey(resultId ?? "", job.id) }); }}>
			<FiCornerDownRight aria-hidden="true" />
			<span className="tool-sr">{t("toolJobDetails")} · {jobTitle(job)}</span>
			<small className={agent && agent.status === state ? "tool-sr" : undefined}>{executionText(jobLabels[state])}</small>
			{job.exitCode !== undefined && <small>exit {job.exitCode}</small>}
		</button>}
	</>;
}

// One row per assignment, even when OMP also publishes a background job.
export function TaskShortcuts({ rows, disclosureId, ...links }: TaskLinks & { rows: Assignment[]; disclosureId: string }) {
	return <ExecutionLinks id={"assignments:" + disclosureId}>
		{rows.map(row => <div key={row.title} className="tool-task-shortcut">
			{!row.agent && <strong>{row.title}</strong>}
			<AssignmentLinks row={row} compact {...links} />
		</div>)}
	</ExecutionLinks>;
}

export function ExecutionLinks({ id, children: rows }: { id: string; children: ReactNode[] }) {
	const [expanded, toggle] = useDisclosure(id, false);
	const limit = 4;
	if (!rows.length) return null;
	return <div className="tool-task-links">
		{expanded ? rows : rows.slice(0, limit)}
		{rows.length > limit && <button type="button" className="execution-disclosure tool-task-more" aria-expanded={expanded} onClick={toggle}>
			<FiChevronRight className="execution-chevron" aria-hidden="true" />
			{expanded ? "Show fewer" : `Show ${rows.length - limit} more`}
		</button>}
	</div>;
}

function TaskSection({ id, title, text, row, children }: {
	id: string; title: string; text: string; row?: Assignment; children?: ReactNode;
}) {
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
			{row?.scope && <p><strong>{executionText("toolTaskScope")}</strong> {row.scope}</p>}
			{!!row?.tools.length && <p><strong>{executionText("toolTaskTools")}</strong> {row.tools.join(", ")}</p>}
			{/* Treat tool input as a document, never as a source of remote images or interactive links. */}
			<ReactMarkdown allowedElements={["p", "em", "strong", "ul", "ol", "li", "code", "pre", "blockquote", "br", "h1", "h2", "h3", "h4", "h5", "h6"]} unwrapDisallowed>
				{text}
			</ReactMarkdown>
		</div>}
	</section>;
}

export function TaskList({ tasks, disclosureId, ...links }: TaskLinks & { tasks: TaskAssignments; disclosureId: string }) {
	return <div className="tool-assignments">
		{tasks.context && <TaskSection id={"context:" + disclosureId} title={executionText("toolSharedContext")} text={tasks.context} />}
		{tasks.rows.map(row => <TaskSection key={row.title} id={JSON.stringify(["assignment", disclosureId, row.title])}
			row={row} title={row.title} text={row.instructions}>
			<AssignmentLinks row={row} {...links} />
		</TaskSection>)}
	</div>;
}
