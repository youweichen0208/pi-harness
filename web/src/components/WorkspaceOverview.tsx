import { useId, useState, type ReactNode } from "react";
import {
	LuBookOpenText, LuChevronRight, LuCircleCheck, LuCircleDashed, LuCirclePause, LuCircleStop, LuCircleX,
	LuClock3, LuFileText, LuListChecks,
} from "react-icons/lu";
import { jobKey, jobLabels, jobTitle } from "../activity-history";
import type { SubagentTabs } from "../use-subagents";
import { runningAgent } from "./ActivityAgent";
import { activityStatus } from "../activity-labels";
import type { ActivityTarget } from "../activity-links";
import { useChanges } from "../changes-context";
import { useT } from "../i18n";
import type { ClientMessage, ServerMessage, UiState } from "../types";
import { useWorkspaceArtifacts } from "../use-workspace-artifacts";
import type { WorkspaceArtifact } from "../workspace-artifacts";
import { ChangeCounts } from "./ChangeSummaryCard";

interface TaskOverviewProps {
	roster: Pick<SubagentTabs, "agents" | "jobs" | "selected">;
	active: boolean;
	send: (message: ClientMessage) => boolean;
	onShowChat: () => void;
	state: UiState | null;
	checked: Extract<ServerMessage, { type: "conversation_files_checked" }> | null;
	changed: { path: string } | null;
	onTask: (target: ActivityTarget) => void;
	onPreview: (path: string, name: string) => void;
}

const previewCount = 4;

function OverviewGroup<T>({ name, label, entries, initialOpen, keep, render, action }: {
	action?: ReactNode;
	name: string; label: string; entries: T[]; initialOpen?: boolean; keep?: (entry: T) => boolean; render: (entry: T) => ReactNode;
}) {
	const t = useT();
	// Data can arrive after the first paint. Only a user toggle overrides the default.
	const [expanded, setExpanded] = useState<boolean>();
	const open = expanded ?? (!!initialOpen && entries.length > 0);
	const [all, setAll] = useState(false);
	const id = useId();
	// Leave room for every running or selected child before filling with recent
	// results. Keep the same relative order in the preview and the full list.
	const pinned = new Set(keep ? entries.filter(keep) : []);
	let remaining = previewCount - pinned.size;
	const preview = entries.filter(entry => pinned.has(entry) || remaining-- > 0);
	return <section className="overview-group" data-group={name}>
		<h3><button type="button" className="overview-heading" aria-expanded={open} aria-controls={id} onClick={() => setExpanded(!open)}>
			{label}<span className="overview-count">{entries.length}</span><LuChevronRight aria-hidden="true" />
		</button>{action}</h3>
		<div id={id} className="overview-reveal" aria-hidden={!open}>
			<div><div className="overview-entries">
				{!entries.length && <p>{t(name === "artifacts" ? "overviewEmpty" : "ompActivityEmpty")}</p>}
				{(all ? entries : preview).map(render)}
				{entries.length > preview.length && <button type="button" className="overview-all" aria-expanded={all}
					onClick={() => setAll(!all)}>{t(all ? "overviewLess" : "overviewAll")}</button>}
			</div></div>
		</div>
	</section>;
}

export function FileReview({ notRepo, onOpen }: { notRepo: boolean; onOpen: () => void }) {
	const t = useT(), changes = useChanges();
	const turn = changes?.turns.findLast(item => item.files.length || item.omitted);
	return <button type="button" className="tree-review" title={turn?.title} disabled={!changes}
		onClick={() => {
			onOpen();
			if (turn) changes?.show(turn.files);
			else changes?.set({ open: true, scope: notRepo ? "turn" : "work", list: true, selected: "" });
		}}>
		{t("overviewReview")}
		{turn && !turn.omitted && <ChangeCounts files={turn.files} />}
	</button>;
}

// Keep distinguishing suffixes visible when several plans share a long prefix.
function ArtifactName({ title }: { title: string }) {
	const parts = /^(.+) (\S{1,12} \S{1,8})$/u.exec(title);
	return <span className="overview-name artifact-name">
		{parts ? <><span>{parts[1]}</span><span>{" " + parts[2]}</span></> : title}
	</span>;
}

export function WorkStatus({ status }: { status: string }) {
	const Icon = status === "complete" || status === "completed" ? LuCircleCheck
		: status === "failed" || status === "error" ? LuCircleX
		: status === "cancelled" || status === "aborted" || status === "dropped" ? LuCircleStop
		: status === "interrupted" || status === "paused" ? LuCirclePause
		: status === "running" || status === "started" || status === "active" ? LuCircleDashed : LuClock3;
	return <Icon aria-hidden="true" data-status={status} />;
}

export function TaskOverview({ state, roster, active, send, checked, changed, onShowChat, onTask, onPreview }: TaskOverviewProps) {
	const t = useT(), changes = useChanges();
	const artifacts = useWorkspaceArtifacts(state, changes?.turns ?? [], active, send, checked, changed);
	const openTask = (section: "agents" | "jobs", target: Pick<ActivityTarget, "agentId" | "jobId">) => {
		if (state) onTask({ conversationId: state.conversationId, section, ...target });
	};
	const openArtifact = (item: WorkspaceArtifact) => {
		if (item.kind === "file") { onPreview(item.path, item.path.split("/").at(-1)!); return; }
		onShowChat();
		if (item.kind === "plan") {
			requestAnimationFrame(() => {
				const plan = document.querySelector<HTMLElement>(".omp-plan-card :is(.omp-plan-body, .omp-plan-source)");
				plan?.focus({ preventScroll: true });
				plan?.scrollIntoView({ block: "nearest" });
			});
		} else {
			window.dispatchEvent(new CustomEvent("pi:preview-session-file", { detail: { conversationId: state?.conversationId, name: item.path } }));
		}
	};

	return <>
		<OverviewGroup name="agents" label={t("activityAgents")} entries={roster.agents} initialOpen
			action={<button type="button" className="overview-list" title={t("openTasks")} aria-label={t("openTasks")}
				onClick={() => onTask({ conversationId: state?.conversationId ?? "", section: "todos" })}><LuListChecks aria-hidden="true" /></button>}
			keep={agent => runningAgent(agent) || agent.id === roster.selected} render={agent => {
			const title = agent.title || agent.id || agent.name;
			const status = activityStatus(t, agent.status);
			return <button type="button" key={agent.id} className="overview-row" title={title + " · " + status}
				data-agent-id={agent.id} aria-current={roster.selected === agent.id ? "true" : undefined}
				onClick={() => openTask("agents", { agentId: agent.id })}>
				<WorkStatus status={agent.status} /><span className="overview-name">{title}</span>
				<span className="visually-hidden">{status}</span>
			</button>;
		}} />
		<OverviewGroup name="jobs" label={t("overviewJobs")} entries={roster.jobs} render={job => {
			const title = jobTitle(job);
			const status = t(jobLabels[job.status]);
			const jobId = jobKey(job.source, job.id);
			return <button type="button" key={jobId} className="overview-row" title={title + " · " + status}
				onClick={() => openTask("jobs", { jobId })}>
				<WorkStatus status={job.status} /><span className="overview-name">{title}</span>
				<span className="visually-hidden">{status}</span>
			</button>;
		}} />
		<OverviewGroup name="artifacts" label={t("overviewArtifacts")} entries={artifacts} initialOpen render={item => {
			const Icon = /^(?:walkthrough|guide|readme)\b/i.test(item.title) ? LuBookOpenText : LuFileText;
			return <button type="button" key={item.kind + ":" + item.path} className="overview-row" disabled={item.kind !== "plan" && (!active || (item.kind === "local" && !!state?.runtime?.tui))}
				title={item.kind === "plan" ? item.title : (item.kind === "local" ? "local://" : "") + item.path} onClick={() => openArtifact(item)}>
				<Icon aria-hidden="true" /><ArtifactName title={item.kind === "local" && item.path === "PLAN.md" ? t("overviewPlan") : item.title} />
			</button>;
		}} />
	</>;
}
