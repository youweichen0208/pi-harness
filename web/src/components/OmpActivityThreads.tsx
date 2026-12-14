import { visibleAgents } from "../activity-history";
import { ActivityAgent, runningAgent } from "./ActivityAgent";
import type { ActivityTarget } from "../activity-links";
import { activityStatus } from "../activity-labels";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FiArrowUp, FiX } from "react-icons/fi";
import { ActivityGroup, type ActivityGroups } from "./ActivityGroup";
import { appendComposerText } from "../composer-text";
import { useT } from "../i18n";
import type { ClientMessage, OmpActivity, OmpAgent, OmpSideTurn, ServerMessage } from "../types";
import { randomUuid } from "../uuid";

type History = Extract<ServerMessage, { type: "omp_btw_history" }>;
type Transcript = Extract<ServerMessage, { type: "omp_subagent_transcript" }>;
type Target = { kind: "steer" | "btw"; id: string; label: string };

// OMP promotes the last agent to report progress to the front of its roster.
// Keep existing rows in place while reading, with new agents above the history.
function useAgentRows(agents: OmpAgent[]) {
	const [order, setOrder] = useState(() => agents.map(agent => agent.id));
	const incoming = new Map(agents.map(agent => [agent.id, agent]));
	const retained: OmpAgent[] = [];
	for (const id of order) {
		const agent = incoming.get(id);
		if (agent) {
			retained.push(agent);
			incoming.delete(id);
		}
	}
	const rows = [...incoming.values(), ...retained];
	useEffect(() => {
		if (incoming.size || rows.length !== order.length) setOrder(rows.map(agent => agent.id));
	}, [incoming.size, rows, order.length]);
	return rows;
}

export function OmpActivityThreads({ id, a, connected, send, close, focus, historyAgents, streaming, groups }: {
	groups: ActivityGroups;
	focus?: ActivityTarget; historyAgents: OmpAgent[]; streaming: boolean;
	id: string; a: OmpActivity; connected: boolean; send: (m: ClientMessage) => boolean; close: () => void;
}) {
	const t = useT();
	const [target, setTarget] = useState<Target>();
	// A new question, a follow-up and a steering message have different recipients.
	const [drafts, setDrafts] = useState<Record<string, { text: string; inject: boolean }>>({});
	const draftKey = target ? target.kind + ":" + target.id : "new";
	const { text: question, inject } = drafts[draftKey] ?? { text: "", inject: false };
	function setDraft(text: string, inject: boolean) {
		setDrafts(current => {
			const next = { ...current };
			if (text || inject) next[draftKey] = { text, inject };
			else delete next[draftKey];
			return next;
		});
	}
	const [transcripts, setTranscripts] = useState(() => new Map<string, Transcript>());
	const [history, setHistory] = useState<History>();
	const childRequests = useRef(new Map<string, { requestId: string; append: boolean }>());
	const historyRequest = useRef<{ requestId: string; append: boolean } | undefined>(undefined);
	const input = useRef<HTMLTextAreaElement>(null);
	const agents = useAgentRows(visibleAgents(a.agents, historyAgents, streaming));
	const running = agents.filter(runningAgent).length;
	const asking = a.questions.some(q => q.status === "running");
	const sendLabel = t(target?.kind === "steer" ? "ompSteer" : target ? "ompAskAgain" : "activityAsk");
	const requestChild = (agent: string, before?: number) => {
		const requestId = randomUuid();
		if (send({ type: "omp_activity", action: "transcript", conversationId: id, id: agent, before, requestId })) {
			childRequests.current.set(agent, { requestId, append: before !== undefined });
		}
	};
	const requestHistory = (before?: string) => {
		const requestId = randomUuid();
		historyRequest.current = { requestId, append: !!before };
		send({ type: "omp_activity", action: "btw_history", conversationId: id, id: before, requestId });
	};
	useEffect(() => {
		const receiveChild = (e: Event) => {
			const msg = (e as CustomEvent<Transcript>).detail, req = childRequests.current.get(msg.subagentId);
			if (!req || msg.conversationId !== id || msg.requestId !== req.requestId) return;
			childRequests.current.delete(msg.subagentId);
			// The rows can be opened in parallel. A late page belongs to its own transcript.
			setTranscripts(logs => {
				const previous = logs.get(msg.subagentId);
				const page = req.append && previous ? { ...msg, messages: [...msg.messages, ...previous.messages] } : msg;
				return new Map(logs).set(msg.subagentId, page);
			});
		};
		const receiveHistory = (e: Event) => {
			const msg = (e as CustomEvent<History>).detail, req = historyRequest.current;
			if (!req || msg.conversationId !== id || msg.requestId !== req.requestId) return;
			historyRequest.current = undefined;
			setHistory(prev => req.append && prev ? { ...msg, records: [...prev.records, ...msg.records] } : msg);
		};
		window.addEventListener("omp_subagent_transcript", receiveChild);
		window.addEventListener("omp_btw_history", receiveHistory);
		return () => {
			window.removeEventListener("omp_subagent_transcript", receiveChild);
			window.removeEventListener("omp_btw_history", receiveHistory);
		};
	}, [id]);
	useEffect(() => {
		if (!connected || focus?.conversationId !== id || !focus.agentId) return;
		requestChild(focus.agentId);
	}, [focus, id, connected]);
	function select(next: Target) {
		groups.setOpen("questions", true);
		setTarget(next);
	}
	useLayoutEffect(() => {
		if (target) input.current?.focus();
	}, [target]);
	function reply(turn: OmpSideTurn) {
		return <>
			<p>{turn.inject ? turn.answer.replace(/<inject>([\s\S]*?)<\/inject>/g, "$1") : turn.answer}</p>
			{turn.error && <p role="alert">{turn.error}</p>}
			{turn.inject && <button type="button" className="btn" onClick={() => {
				appendComposerText(id, turn.inject!);
				close();
			}}>{t("ompUseDraft")}</button>}
		</>;
	}
	const follow = (topic: string, label: string) => <button type="button" className="btn" disabled={!connected || asking}
		onClick={() => select({ kind: "btw", id: topic, label })}>{t("ompAskAgain")}</button>;
	return <>
		<ActivityGroup name="agents" groups={groups} defaultOpen={!!a.agents.length}
			meta={running ? t("agentsRunning", { count: running, total: agents.length }) : agents.length || undefined}>
			{!agents.length && <p className="omp-note">{t("ompActivityEmpty")}</p>}
			{agents.map(agent => <ActivityAgent key={agent.id} agent={agent} connected={connected}
				active={a.agents.includes(agent) && runningAgent(agent)}
				focus={focus?.agentId === agent.id ? focus : undefined}
				events={a.agentEvents?.filter(e => e.id === agent.id)}
				transcript={transcripts.get(agent.id)}
				onTranscript={before => requestChild(agent.id, before)}
				onSteer={() => select({ kind: "steer", id: agent.id, label: agent.id })}
				onCancel={() => send({ type: "omp_activity", action: "cancel", conversationId: id, id: agent.id })} />)}
		</ActivityGroup>
		<ActivityGroup name="questions" groups={groups} meta={a.questionCount || a.questions.length || undefined}>
			<form className="omp-activity-section activity-composer" onSubmit={e => {
				e.preventDefault();
				const steering = target?.kind === "steer";
				if (!connected || !question.trim() || !steering && asking) return;
				if (send({ type: "omp_activity", conversationId: id, action: steering ? "steer" : "btw", id: target?.id, text: question, inject: !steering && inject })) {
					setDraft("", false); setTarget(undefined); setHistory(undefined); historyRequest.current = undefined;
				}
			}}>
				{target && <div className="activity-recipient">
					<span title={target.label}>{sendLabel} · {target.label}</span>
					<button type="button" className="icon-btn" aria-label={t("cancel")} title={t("cancel")} onClick={() => setTarget(undefined)}><FiX /></button>
				</div>}
				<textarea ref={input} required rows={2} maxLength={16000} value={question} onChange={e => setDraft(e.target.value, inject)}
					aria-label={target ? sendLabel + " · " + target.label : t("ompSideQuestion")}
					placeholder={t(target?.kind === "steer" ? "activitySteerHint" : target ? "activityFollowHint" : "activityAskHint")} />
				<div className="omp-activity-actions">
					{target?.kind !== "steer" && <label className="omp-check"><input type="checkbox" checked={inject} onChange={e => setDraft(question, e.target.checked)} />{t("ompComposeDraft")}</label>}
					<button type="submit" className="activity-send" aria-label={sendLabel} title={sendLabel}
						disabled={!connected || !question.trim() || target?.kind !== "steer" && asking}><FiArrowUp aria-hidden="true" /></button>
				</div>
			</form>
			{a.questions.map(q => <details key={q.id} open className="omp-side-topic">
				<summary>{q.question} ({activityStatus(t, q.status)}){(q.turnCount ?? 0) > 1 && " · " + t("ompMoreTurns", { n: q.turnCount! })}</summary>
				{reply(q)}{q.truncated && <p className="omp-note">{t("ompSideTruncated")}</p>}
				{q.status === "running" ? <button className="btn" disabled={!connected} onClick={() => send({ type: "omp_activity", action: "btw_cancel", conversationId: id, id: q.id })}>{t("cancel")}</button> : follow(q.id, q.question)}
			</details>)}
			{!!a.questions.length && <button className="btn" disabled={!connected} onClick={() => requestHistory()}>{t("ompHistory")} ({a.questionCount ?? a.questions.length})</button>}
			{history && <section className="omp-side-history">
				{history.records.map(record => <details key={record.id}>
					<summary>{record.turns[0].question} · {t("ompMoreTurns", { n: record.turns.length })}</summary>
					{record.turns.map((turn, i) => <section key={i}><strong>{turn.question} ({activityStatus(t, turn.status)})</strong>{reply(turn)}</section>)}
					{follow(record.id, record.turns[0].question)}
				</details>)}
				{history.before && <button className="btn" disabled={!connected} onClick={() => requestHistory(history.before)}>{t("ompEarlierTopics")}</button>}
			</section>}
		</ActivityGroup>
	</>;
}
