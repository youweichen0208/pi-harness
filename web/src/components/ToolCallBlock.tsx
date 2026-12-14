import { memo, useContext, useId, useMemo } from "react";
import { FiChevronRight, FiCornerDownRight, FiGitBranch } from "react-icons/fi";
import type { UiToolCallBlock, UiToolDetails } from "../types";
import { useT } from "../i18n";
import { activeTool, chatToolState, toolStateLabel, type ToolView } from "../chat-tool-state";
import { durationText, emptyToolResult, field, grepSummary, operation, readSkill, readTarget, toolFiles } from "../tool-presentation";
import { useChangeLinks } from "../changes-context";
import { toolArguments, toolKey } from "../tool-results";
import { taskAssignments, taskPreview } from "../task-presentation";
import { outputPath } from "../task-outputs";
import { jobKey, jobLabels, jobState } from "../activity-history";
import { openActivity } from "../activity-links";
import { activityStatus } from "../activity-labels";
import { commandPreview, compactCommandLabel, elapsedLabel } from "../bash-presentation";
import { bashTaskCommand } from "../bash-steps";
import { latestOutputLine, outputSilenceSeconds } from "../live-tool-output";
import { browserAction, browserTarget } from "../browser-progress";
import { WorkspacePathContext } from "../workspace-context";
import { ChangeCounts } from "./ChangeSummaryCard";
import { SearchReveal, useDisclosure } from "./ChatDisclosure";
import { FileName, openToolFile } from "./ChatFile";
import { ToolDetails } from "./ToolDetails";
import { TaskShortcuts } from "./TaskAssignments";
import { useLiveClock } from "./ThinkingBlock";

const knowledgeLabels = {
	knowledge_sources: "knowledgeToolSources", source_list: "knowledgeToolList",
	source_search: "knowledgeToolSearch", source_read: "knowledgeToolRead",
	knowledge_investigate: "knowledgeToolInvestigate", knowledge_write: "knowledgeToolWrite",
	source_report: "knowledgeToolReport",
} as const;

type ToolCallBlockProps = {
	block: UiToolCallBlock;
	view: ToolView;
	source?: string;
	disclosureId?: string;
	disclosureSlot?: string;
	conversationId?: string;
	wrap?: boolean;
};

function notifyToolHover(toolCallId: string | null) {
	window.dispatchEvent(new CustomEvent("pi:tool-hover", { detail: { toolCallId } }));
}

// Wiki sources may contain restricted text. Keep their label and hover
// association without mounting an arguments or result preview.
function KnowledgeRow({ block, view, source }: ToolCallBlockProps) {
	const t = useT();
	const state = chatToolState(view);
	return <div className="execution-tool knowledge-tool" data-msg-id={source} data-tool-call-id={block.id} data-tool-name={block.name} data-tool-state={state}
		onMouseEnter={() => notifyToolHover(block.id)} onMouseLeave={() => notifyToolHover(null)}>
		<span className="execution-verb">{t(knowledgeLabels[block.name as keyof typeof knowledgeLabels])}</span>
		{state !== "success" && <span className="execution-status">{t(toolStateLabel[state])}</span>}
	</div>;
}

function ToolRow({ block, view, source, disclosureId, disclosureSlot, conversationId, wrap }: ToolCallBlockProps) {
	const t = useT();
	const hint = useId();
	const cwd = useContext(WorkspacePathContext);
	const links = useChangeLinks();
	const reveal = useContext(SearchReveal);
	const { result, status, agents = result?.agents, jobs = result?.jobs } = view;
	const state = chatToolState(view);
	const active = activeTool(state);
	const executing = view.connected !== false && (state === "running" || state === "background");
	const pending = state === "generating" || state === "queued";
	const success = state === "success";
	const key = toolKey(source, block.id);
	const hit = !!reveal && (reveal === source || reveal === result?.id || reveal === key);
	const [open, toggle] = useDisclosure(disclosureId ?? key, !!wrap || state === "failed" || state === "partial" || state === "interrupted", hit, disclosureSlot);
	const name = block.name;
	const args = useMemo(() => toolArguments(block.argumentsText), [block.argumentsText]);
	const tasks = useMemo(() => name === "task" ? taskAssignments(args, agents, jobs) : undefined, [name, args, agents, jobs]);
	const details = result?.details as UiToolDetails | undefined;
	const read = name === "read";
	const target = readTarget(args);
	const skill = readSkill(block, target.path);
	const files = useMemo(() => toolFiles(block, result).map(file => ({
		...file, path: outputPath(file.path, cwd), oldPath: file.oldPath && outputPath(file.oldPath, cwd),
	})), [block, result, cwd]);
	const first = files[0];
	const command = name === "bash" || name === "bash_task" || name === "remote_command";
	const search = ["grep", "find", "ast_grep", "glob", "search", "web_search", "mcp_search"].includes(name);
	const run = command || name === "eval" || name === "python";
	const match = search && (name === "grep" || details?.matchCount !== undefined) ? grepSummary(result) : undefined;
	const now = useLiveClock(state === "running" && view.connected !== false);
	const start = status?.startedAt ?? status?.startReceivedAt;
	const ms = result?.durationMs ?? status?.durationMs ?? (state === "running" && start !== undefined ? Math.max(0, now - start) : undefined);
	const exit = details?.exitCode ?? status?.exitCode;
	const browser = browserAction(name, t, block.argumentsText);
	const assignment = tasks && (tasks.rows.length === 1 ? tasks.rows[0].title : t("toolTaskCount", { count: tasks.rows.length }));
	const firstTask = Array.isArray(args.tasks) ? args.tasks[0] : undefined;
	const subject = field(block.intent, args.description, assignment, args.task, firstTask?.description, firstTask?.task, args.action, args.query, args.path, args.url, args.name);
	const label = skill ? (success ? "Used skill" : executing ? "Using skill" : "Skill") : read ? (success ? "Analyzed" : executing ? "Reading" : "Read")
		: files.length ? (success ? (files.length === 1 ? operation(first) : "Edited") : executing ? "Editing" : "Edit")
		: search ? (success ? "Searched" : executing ? "Searching" : "Search")
		: run ? (success || state === "failed" && exit !== undefined ? "Ran" : executing ? "Running" : "Run")
		: name === "task" ? (success ? "Delegated" : executing ? "Delegating" : "Delegate")
		: name === "todo" || name === "todo_write" ? (success ? "Updated steps" : executing ? "Updating steps" : "Steps")
		: browser || name;
	const rawCommand = name === "bash_task" ? bashTaskCommand(block.argumentsText) : field(args.command, args.code, args.script, block.intent);
	const description = name === "bash" ? field(args.description) : "";
	const caption = skill ? skill.name : read || first ? ""
		: search ? field(args.pattern, args.query, args.glob, subject)
		: run ? description || [command ? "" : name === "python" ? "Python" : "Eval", name === "bash_task" ? rawCommand.split(" ").slice(0, 2).join(" ") : compactCommandLabel(commandPreview(rawCommand, cwd))].filter(Boolean).join(" · ")
		: browser ? browserTarget(block.argumentsText) : subject;
	const path = first?.path || (read && !skill ? target.path : "");
	const changed = first && links?.files.find(file => file.toolIds?.includes(block.id) && file.path === first.path);
	// OMP reads directories too. Normalizing "." or the workspace root can
	// leave an empty relative path. These rows open the listing, not an editor.
	const relative = first?.path ?? (path ? outputPath(path, cwd) : "");
	const folder = read && !first && !target.external && (!relative || path === cwd || /[/\\]$|(?:^|[/\\])\.{1,2}$/.test(path));
	const fileLabel = path && <><FileName folder={folder} file={{ path: relative || cwd || ".", oldPath: first?.oldPath }} />{read && target.lines && <span className="execution-line">{target.lines}</span>}</>;
	const silence = view.lastOutputAt === undefined ? undefined : outputSilenceSeconds(view.lastOutputAt, now);
	const feedback = state === "running" && command && view.connected !== false
		? silence !== undefined ? t("bashNoOutputFor") : !view.liveOutput && (ms ?? 0) >= 30000 ? t("bashWaitingFirstOutput") : undefined
		: undefined;
	const lastLine = state === "running" && !open && run && view.liveOutput ? latestOutputLine(view.liveOutput) : "";
	const note = details?.proposal === "pending" ? t("toolProposal") : details?.proposal === "discarded" ? t("toolDiscarded")
		: active && view.connected === false ? t("toolLiveDisconnected")
		: state !== "success" && state !== "running" ? t(toolStateLabel[state])
		: !match && emptyToolResult(result) && !files.length && !run ? t("traceEmpty") : "";
	return <div className="execution-tool" data-tool-call-id={block.id} data-tool-name={name} data-tool-state={state} data-msg-id={source} data-paused={active && view.connected === false || undefined}
		onMouseEnter={() => notifyToolHover(block.id)} onMouseLeave={() => notifyToolHover(null)}>
		<div className="execution-line-head">
			<button type="button" className="execution-disclosure" title={block.intent || t("toolDetails")} aria-expanded={open} onClick={toggle}
				aria-describedby={[note && hint, exit !== undefined && hint + "-exit"].filter(Boolean).join(" ") || undefined}>
				<span className="execution-verb">{label}</span>
				{caption && <span className={run && !description ? "execution-command" : "execution-subject"} title={run ? rawCommand : caption}>{caption}</span>}
			</button>
			{fileLabel && (folder || path.startsWith("local://") ?
				<button className="execution-path" type="button" title={path} aria-expanded={open} onClick={toggle}>{fileLabel}</button>
				: target.external && !first ? <span className="execution-path">{fileLabel}</span> :
				<button className="execution-path" type="button" title={path}
					disabled={first?.op === "delete" && !changed}
					onClick={() => changed && links ? links.show(links.files, changed.path) : openToolFile(path, first?.firstChangedLine ?? target.start)}>
					{fileLabel}
				</button>)}
			{files.length > 1 && <button type="button" className="execution-extra" aria-label={t(files.length === 2 ? "oneMoreFile" : "changesMore", { n: files.length - 1 })} aria-expanded={open} onClick={toggle}>
				{t("toolMoreFiles", { n: files.length - 1 })}
			</button>}
			{files.length > 0 && !details?.omitted && <ChangeCounts files={files} />}
			{match && <span className="execution-count">{t(match.key, { n: match.n })}</span>}
			{ms !== undefined && !pending && (run || ms >= 1000) && <span className="execution-time">{ms < 1000 ? durationText(ms) : elapsedLabel(ms / 1000)}</span>}
			{exit !== undefined && <span id={hint + "-exit"} className="execution-exit" title={t("exitCode", { code: exit })}>exit {exit}</span>}
			{note && <span className="execution-status" id={hint}>{note}</span>}
			{view.retried && <span className="execution-retry">{t("toolLaterEdit")}</span>}
			<FiChevronRight className="execution-chevron" aria-hidden="true" />
		</div>
		{lastLine && <div className="execution-ticker">{lastLine}</div>}
		{!open && feedback && <small role="status">{feedback}</small>}
		{tasks && !open && <TaskShortcuts tasks={tasks} conversationId={conversationId} resultId={result?.id} streaming={view.streaming} />}
		{agents?.filter(agent => !tasks?.rows.some(row => row.agent === agent)).map(agent => {
			return <button key={agent.id} type="button" className="execution-agent" data-agent-id={agent.id} data-status={agent.status}
				disabled={!conversationId} title={t("viewAgent")} onClick={() => conversationId && openActivity(conversationId, "agents", { agentId: agent.id })}>
				<FiGitBranch /><strong>{agent.name || agent.id}</strong><span>{taskPreview(agent.task)}</span><small>{activityStatus(t, agent.status)}</small><FiChevronRight />
			</button>;
		})}
		{jobs?.filter(job => !tasks?.rows.some(row => row.job === job)).map(job => <button key={job.id} type="button" className="execution-job" data-job-id={job.id}
			data-status={jobState(job, view.streaming)}
			disabled={!conversationId} title={t("jobLabel")} onClick={() => conversationId && openActivity(conversationId, "jobs", { jobId: jobKey(result?.id ?? "", job.id) })}>
			<FiCornerDownRight /><span>{job.label || job.id}</span><small>{t(jobLabels[jobState(job, view.streaming)])}</small>
			{job.exitCode !== undefined && <small>exit {job.exitCode}</small>}<FiChevronRight />
		</button>)}
		{open && <ToolDetails block={block} args={args} view={view} files={files} disclosureId={disclosureId ?? key} tasks={tasks}
			conversationId={conversationId} reveal={hit} feedback={feedback} />}
	</div>;
}

export const ToolCallBlock = memo(function ToolCallBlock(props: ToolCallBlockProps) {
	return Object.hasOwn(knowledgeLabels, props.block.name) ? <KnowledgeRow {...props} /> : <ToolRow {...props} />;
});
