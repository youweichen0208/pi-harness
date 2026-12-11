import type { OmpActivity } from "../types";
import { useT } from "../i18n";

export function TaskProgressPanel({ activity, conversationId }: { activity?: OmpActivity; conversationId: string }) {
	const t = useT();
	return <section className="task-progress task-sections" tabIndex={-1} aria-label={t("taskProgress")}>
		<div className="task-sections-scroll">
			{activity?.pending && <p role="status">{t("ompPending")}</p>}
			{!activity?.todos.length && !activity?.agents.length && <p>{t("taskPanelEmpty")}</p>}
			{Boolean(activity?.todos.length) && <ul>{activity!.todos.map((task, i) => <li key={i}>{task.phase} · {task.text} ({task.status})</li>)}</ul>}
			{Boolean(activity?.agents.length) && <ul>{activity!.agents.map(agent => <li key={agent.id}>{agent.name} · {agent.task} ({agent.status})</li>)}</ul>}
			{activity && <button className="btn" onClick={() => window.dispatchEvent(new CustomEvent("omp_activity_open", { detail: { conversationId } }))}>{t("ompActivity")}</button>}
		</div>
	</section>;
}
