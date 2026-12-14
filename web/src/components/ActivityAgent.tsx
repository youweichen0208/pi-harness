import { memo, useId, useLayoutEffect, useState } from "react";
import {
	FiAlertCircle, FiCheckCircle, FiChevronRight, FiClock, FiFileText, FiGitBranch,
	FiLoader, FiMinusCircle, FiPauseCircle, FiSend, FiStopCircle,
} from "react-icons/fi";
import { activityStatus } from "../activity-labels";
import type { ActivityTarget } from "../activity-links";
import { thinkingText } from "../assistant-content";
import { elapsedLabel } from "../bash-presentation";
import { useI18n, useT } from "../i18n";
import { taskPreview } from "../task-presentation";
import { durationText } from "../tool-presentation";
import type { OmpActivity, OmpAgent, ServerMessage, UiMessage } from "../types";

type Transcript = Extract<ServerMessage, { type: "omp_subagent_transcript" }>;
type AgentEvents = NonNullable<OmpActivity["agentEvents"]>;

export function runningAgent(agent: OmpAgent) {
	return agent.status === "running" || agent.status === "started";
}

function statusIcon(status: string) {
	switch (status) {
		case "started": case "running": return FiLoader;
		case "completed": case "complete": return FiCheckCircle;
		case "failed": case "error": return FiAlertCircle;
		case "pending": case "queued": return FiClock;
		case "interrupted": case "paused": return FiPauseCircle;
		case "aborted": case "cancelled": case "dropped": return FiMinusCircle;
		default: return FiGitBranch;
	}
}

const eventLabels = {
	agent_start: "childEventStarted", agent_end: "childEventEnded",
	turn_start: "childTurnStarted", turn_end: "childTurnEnded",
	tool_execution_start: "childToolStarted", tool_execution_update: "childToolUpdate", tool_execution_end: "childToolEnded",
	message_start: "childMessageStarted", message_update: "childMessageUpdate", message_end: "childMessageEnded",
} as const;

function AgentTimeline({ events }: { events: AgentEvents }) {
	const { t, locale } = useI18n();
	const [open, setOpen] = useState(false);
	const clock = open && new Intl.DateTimeFormat(locale, { timeStyle: "medium", hour12: false });
	return <details className="agent-events" onToggle={event => setOpen(event.currentTarget.open)}>
		<summary>{t("ompChildEvents")}<small>{events.length}</small></summary>
		{clock && <ol className="activity-events">{events.slice().reverse().map((event, i) => {
			const key = Object.hasOwn(eventLabels, event.name) && eventLabels[event.name as keyof typeof eventLabels];
			return <li key={event.at + "-" + (events.length - i)}>
				<time>{clock.format(event.at)}</time>
				<span title={event.name}>{key ? t(key) : event.name}{event.detail && <code>{event.detail}</code>}</span>
			</li>;
		})}</ol>}
	</details>;
}

const ChildMessage = memo(function ChildMessage({ message }: { message: UiMessage }) {
	const t = useT();
	const role = message.role === "user" ? t("agentInstruction") : message.role === "assistant" ? t("agentReply")
		: message.role === "toolResult" ? t("agentToolResult") : message.role;
	const label = <>{role}{message.toolName && " · " + message.toolName}</>;
	const fold = (message.role === "user" || message.role === "toolResult") && message.content.some(b =>
		b.type === "text" && typeof b.text === "string" && (b.text.length > 120 || b.text.split("\n", 4).length >= 4));
	const body = message.content.map((b, i) => {
		if (b.type === "thinking") {
			if (b.redacted) return <p key={i}>{t("thinkingRedacted")}</p>;
			const text = thinkingText(b);
			return text && <details key={i}><summary>{t("waitThinking")}</summary><pre>{text}</pre></details>;
		}
		if (b.type === "toolCall" && typeof b.name === "string") return <p key={i}><code>{b.name}</code> {typeof b.argumentsText === "string" && b.argumentsText}</p>;
		if (b.type === "text" && typeof b.text === "string") return <p key={i}>{b.text}</p>;
		if (b.type === "image" && typeof b.dataUrl === "string") return <img key={i} src={b.dataUrl} alt={message.role} loading="lazy" />;
		if (b.type === "bash" && typeof b.command === "string") return <pre key={i}>{b.command}{"\n"}{typeof b.output === "string" && b.output}</pre>;
		if (b.type === "serverTool" && typeof b.preview === "string") return <pre key={i}>{b.preview}</pre>;
		return null;
	});
	return <div className="omp-subagent-msg">
		{fold ? <details className="agent-context"><summary>{label}</summary>{body}</details> : <><strong>{label}</strong>{body}</>}
		{message.errorMessage && <p role="alert">{message.errorMessage}</p>}
	</div>;
});

interface AgentProps {
	agent: OmpAgent;
	events?: AgentEvents;
	focus?: ActivityTarget;
	transcript?: Transcript;
	active: boolean;
	connected: boolean;
	onTranscript: (before?: number) => void;
	onSteer: () => void;
	onCancel: () => void;
}

export function ActivityAgent({ agent, events, focus, transcript, active, connected, onTranscript, onSteer, onCancel }: AgentProps) {
	const t = useT(), id = useId();
	const [open, setOpen] = useState(!!focus);
	const [showLog, setShowLog] = useState(true);
	// Only explicit navigation from chat reopens a row. Status updates leave it alone.
	useLayoutEffect(() => {
		if (focus) { setOpen(true); setShowLog(true); }
	}, [focus]);
	const Icon = statusIcon(agent.status);
	const title = agent.id || agent.name;
	const task = taskPreview(agent.task);
	const duration = agent.durationMs;
	const role = agent.name !== title ? agent.name : "";
	const status = activityStatus(t, agent.status);
	return <article className="activity-child" tabIndex={-1} data-agent-id={agent.id} data-status={agent.status} aria-labelledby={id}>
		<h4>
			<button type="button" className="agent-toggle" aria-expanded={open} aria-controls={id + "-body"}
				aria-labelledby={id + " " + id + "-status"} onClick={() => setOpen(value => !value)}>
				<Icon className="agent-indicator" aria-hidden="true" />
				<span className="agent-name" id={id} title={title}>{title}</span>
				<small className="agent-status" id={id + "-status"} title={status}>{status}</small>
				<FiChevronRight className="agent-chevron" aria-hidden="true" />
				{task && <span className="agent-preview" dir="auto">{task}</span>}
				{duration !== undefined && <small className="agent-time">{duration < 1000 ? durationText(duration) : elapsedLabel(duration / 1000)}</small>}
			</button>
		</h4>
		<div id={id + "-body"} className="agent-inspector" hidden={!open}>
			{!agent.task && role && <p className="omp-note">{role}</p>}
			<div className="agent-controls">
				<button type="button" disabled={!connected} onClick={() => { setShowLog(true); onTranscript(); }}>
					<FiFileText aria-hidden="true" />{t("ompTranscript")}
				</button>
				{active && <>
					<button type="button" aria-label={t("ompSteer")} disabled={!connected} onClick={onSteer}>
						<FiSend aria-hidden="true" />{t("agentSteerShort")}
					</button>
					<button type="button" className="agent-cancel" disabled={!connected} onClick={onCancel}>
						<FiStopCircle aria-hidden="true" />{t("cancel")}
					</button>
				</>}
			</div>
			{agent.task && <details className="agent-assignment">
				<summary><span>{t("agentAssignment")}</span>{role && <small title={role}>{role}</small>}</summary>
				<p dir="auto">{agent.task}</p>
			</details>}
			{!!events?.length && <AgentTimeline events={events} />}
			{transcript && <details open={showLog} className="agent-transcript" onToggle={event => setShowLog(event.currentTarget.open)}>
				<summary>{t("agentTranscript")}<small>{transcript.messages.length}</small></summary>
				{transcript.before !== undefined && <button type="button" className="btn" disabled={!connected} onClick={() => onTranscript(transcript.before)}>{t("ompEarlierMessages")}</button>}
				{!transcript.messages.length && <p className="omp-note">{t(transcript.unavailable ? "activityTranscriptMissing" : "ompActivityEmpty")}</p>}
				{transcript.messages.map(m => <ChildMessage key={m.id} message={m} />)}
			</details>}
		</div>
	</article>;
}
