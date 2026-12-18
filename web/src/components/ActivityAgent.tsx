import { useId, useLayoutEffect, useState } from "react";
import {
	FiAlertCircle, FiArrowUp, FiCheckCircle, FiChevronRight, FiClock, FiFileText, FiGitBranch,
	FiLoader, FiMinusCircle, FiPauseCircle, FiSend, FiSidebar, FiStopCircle, FiX,
} from "react-icons/fi";
import { activityStatus } from "../activity-labels";
import type { ActivityTarget } from "../activity-links";
import { SubagentTranscript } from "./SubagentTranscript";
import { elapsedLabel } from "../bash-presentation";
import { executionText, useI18n, useT } from "../i18n";
import { taskPreview } from "../task-presentation";
import { durationText } from "../tool-presentation";
import type { PiActivity, PiAgent, ServerMessage } from "../types";

type Transcript = Extract<ServerMessage, { type: "pi_subagent_transcript" }>;
type AgentEvents = NonNullable<PiActivity["agentEvents"]>;

export function runningAgent(agent: PiAgent) {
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

export function AgentTimeline({ events }: { events: AgentEvents }) {
	const { t, locale } = useI18n();
	const [open, setOpen] = useState(false);
	const clock = open && new Intl.DateTimeFormat(locale, { timeStyle: "medium", hour12: false });
	return <details className="agent-events" onToggle={event => setOpen(event.currentTarget.open)}>
		<summary>{t("piChildEvents")}<small>{events.length}</small></summary>
		{clock && <ol className="activity-events">{events.slice().reverse().map((event, i) => {
			const key = Object.hasOwn(eventLabels, event.name) && eventLabels[event.name as keyof typeof eventLabels];
			return <li key={event.at + "-" + (events.length - i)}>
				<time>{clock.format(event.at)}</time>
				<span title={event.name}>{key ? executionText(key) : event.name}{event.detail && <code>{event.detail}</code>}</span>
			</li>;
		})}</ol>}
	</details>;
}

interface AgentProps {
	agent: PiAgent;
	events?: AgentEvents;
	focus?: ActivityTarget;
	transcript?: Transcript;
	active: boolean;
	connected: boolean;
	onOpen: () => void;
	onTranscript: (before?: number) => void;
	onSteer: (text: string) => boolean;
	onCancel: () => void;
}

export function ActivityAgent({ agent, events, focus, transcript, active, connected, onOpen, onTranscript, onSteer, onCancel }: AgentProps) {
	const t = useT(), id = useId();
	const [open, setOpen] = useState(!!focus);
	const [showLog, setShowLog] = useState(true);
	const [steering, setSteering] = useState(false);
	const [instruction, setInstruction] = useState("");
	// Only explicit navigation from chat reopens a row. Status updates leave it alone.
	useLayoutEffect(() => {
		if (focus) { setOpen(true); setShowLog(true); }
	}, [focus]);
	const Icon = statusIcon(agent.status);
	const title = agent.title || agent.id || agent.name;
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
			<button className="agent-side" type="button" aria-label={t("agentOpenTab", { name: title })}
				title={t("agentOpenTab", { name: title })} onClick={onOpen}><FiSidebar aria-hidden="true" /></button>
		</h4>
		<div id={id + "-body"} className="agent-inspector" hidden={!open}>
			{!agent.task && role && <p className="pi-note">{role}</p>}
			<div className="agent-controls">
				<button type="button" disabled={!connected} onClick={() => { setShowLog(true); onTranscript(); }}>
					<FiFileText aria-hidden="true" />{t("piTranscript")}
				</button>
				{active && <>
					<button type="button" aria-label={t("piSteer")} disabled={!connected} aria-expanded={steering} onClick={() => setSteering(value => !value)}>
						<FiSend aria-hidden="true" />{t("agentSteerShort")}
					</button>
					<button type="button" className="agent-cancel" disabled={!connected} onClick={onCancel}>
						<FiStopCircle aria-hidden="true" />{t("cancel")}
					</button>
				</>}
			</div>
			{active && steering && <form className="pi-activity-section activity-composer" onSubmit={event => {
				event.preventDefault();
				if (connected && instruction.trim() && onSteer(instruction)) {
					setInstruction("");
					setSteering(false);
				}
			}}>
				<div className="activity-recipient">
					<span title={title}>{t("piSteer")} · {title}</span>
					<button type="button" className="icon-btn" aria-label={t("cancel")} onClick={() => setSteering(false)}><FiX /></button>
				</div>
				<textarea autoFocus required rows={2} maxLength={16000} value={instruction} onChange={e => setInstruction(e.target.value)}
					aria-label={t("piSteer") + " · " + title} placeholder={t("activitySteerHint")} />
				<button type="submit" className="activity-send" aria-label={t("piSteer")} title={t("piSteer")}
					disabled={!connected || !instruction.trim()}><FiArrowUp aria-hidden="true" /></button>
			</form>}
			{agent.error && <p className="pi-note" role="alert">{agent.error}</p>}
			{agent.task && <details className="agent-assignment">
				<summary><span>{t("agentAssignment")}</span>{role && <small title={role}>{role}</small>}</summary>
				<p dir="auto">{agent.task}</p>
			</details>}
			{!!events?.length && <AgentTimeline events={events} />}
			{transcript && <details open={showLog} className="agent-transcript" onToggle={event => setShowLog(event.currentTarget.open)}>
				<summary>{t("agentTranscript")}<small>{transcript.messages.length}</small></summary>
				{transcript.before !== undefined && <button type="button" className="btn" disabled={!connected} onClick={() => onTranscript(transcript.before)}>{t("piEarlierMessages")}</button>}
				{!transcript.messages.length && <p className="pi-note">{t(transcript.unavailable ? "activityTranscriptMissing" : "piActivityEmpty")}</p>}
				<SubagentTranscript messages={transcript.messages} running={active} />
			</details>}
		</div>
	</article>;
}
