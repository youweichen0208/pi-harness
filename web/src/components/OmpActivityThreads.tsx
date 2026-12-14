import { visibleAgents } from "../activity-history";
import { thinkingText } from "../assistant-content";
import type { ActivityTarget } from "../activity-links";
import { activityStatus } from "../activity-labels";
import { useEffect, useRef, useState } from "react";
import { appendComposerText } from "../composer-text";
import { useT } from "../i18n";
import type { ClientMessage, OmpActivity, OmpAgent, OmpSideTurn, ServerMessage, UiMessage } from "../types";
import { randomUuid } from "../uuid";

type History = Extract<ServerMessage, { type: "omp_btw_history" }>;
type Transcript = Extract<ServerMessage, { type: "omp_subagent_transcript" }>;
type Target = { kind: "steer" | "btw"; id: string; label: string };

function ChildMessage({ message }: { message: UiMessage }) {
	const t = useT();
	return <div className="omp-subagent-msg">
		<strong>{message.role}{message.toolName && " · " + message.toolName}</strong>
		{message.content.map((b, i) => {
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
		})}
		{message.errorMessage && <p role="alert">{message.errorMessage}</p>}
	</div>;
}

export function OmpActivityThreads({ id, a, connected, send, close, focus, historyAgents, streaming }: {
	focus?: ActivityTarget; historyAgents: OmpAgent[]; streaming: boolean;
	id: string; a: OmpActivity; connected: boolean; send: (m: ClientMessage) => boolean; close: () => void;
}) {
	const t = useT();
	const [target, setTarget] = useState<Target>();
	const [question, setQuestion] = useState("");
	const [inject, setInject] = useState(false);
	const [transcript, setTranscript] = useState<Transcript>();
	const [history, setHistory] = useState<History>();
	const childRequest = useRef<{ requestId: string; agent: string; append: boolean } | undefined>(undefined);
	const historyRequest = useRef<{ requestId: string; append: boolean } | undefined>(undefined);
	const input = useRef<HTMLTextAreaElement>(null);
	const asking = a.questions.some(q => q.status === "running");
	const requestChild = (agent: string, before?: number) => {
		const requestId = randomUuid();
		childRequest.current = { requestId, agent, append: before !== undefined };
		send({ type: "omp_activity", action: "transcript", conversationId: id, id: agent, before, requestId });
	};
	const requestHistory = (before?: string) => {
		const requestId = randomUuid();
		historyRequest.current = { requestId, append: !!before };
		send({ type: "omp_activity", action: "btw_history", conversationId: id, id: before, requestId });
	};
	useEffect(() => {
		const receiveChild = (e: Event) => {
			const msg = (e as CustomEvent<Transcript>).detail, req = childRequest.current;
			if (!req || msg.conversationId !== id || msg.requestId !== req.requestId || msg.subagentId !== req.agent) return;
			childRequest.current = undefined;
			setTranscript(prev => req.append && prev?.subagentId === msg.subagentId ? { ...msg, messages: [...msg.messages, ...prev.messages] } : msg);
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
		setTarget(next);
		setInject(false);
		input.current?.focus();
	}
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
		<section className="omp-activity-section" data-section="agents" tabIndex={-1}>
		<h3>{t("activityAgents")}</h3>
		{!a.agents.length && !historyAgents.length && <p className="omp-note">{t("ompActivityEmpty")}</p>}
		{visibleAgents(a.agents, historyAgents, streaming).map(agent => {
			const active = a.agents.includes(agent) && (agent.status === "running" || agent.status === "started");
			const events = a.agentEvents?.filter(e => e.id === agent.id);
			return <article key={agent.id} tabIndex={-1} data-agent-id={agent.id} className="activity-child">
				<h4>{agent.name} · {agent.id}</h4>
				<p>{agent.task} ({activityStatus(t, agent.status)})</p>
				{events && events.length > 0 && <details><summary>{t("ompChildEvents")} · {events.at(-1)?.name}</summary>
					<ol>{events.map((e, i) => <li key={i}><code>{e.name}</code> {e.detail}</li>)}</ol>
				</details>}
				<div className="omp-activity-actions">
					<button className="btn" disabled={!connected} onClick={() => requestChild(agent.id)}>{t("ompTranscript")}</button>
					{active && <button className="btn" disabled={!connected} onClick={() => select({ kind: "steer", id: agent.id, label: agent.id })}>{t("ompSteer")}</button>}
					{active && <button className="btn" disabled={!connected} onClick={() => send({ type: "omp_activity", action: "cancel", conversationId: id, id: agent.id })}>{t("cancel")}</button>}
				</div>
				{transcript?.subagentId === agent.id && <details open>
					<summary>{agent.id}</summary>
					{transcript.before !== undefined && <button className="btn" disabled={!connected} onClick={() => requestChild(agent.id, transcript.before)}>{t("ompEarlierMessages")}</button>}
					{!transcript.messages.length && <p>{t(transcript.unavailable ? "activityTranscriptMissing" : "ompActivityEmpty")}</p>}
					{transcript.messages.map(m => <ChildMessage key={m.id} message={m} />)}
				</details>}
			</article>;
		})}
		</section>
		<section className="omp-activity-section" data-section="questions" tabIndex={-1}>
		<form className="omp-activity-section" onSubmit={e => {
			e.preventDefault();
			const steering = target?.kind === "steer";
			if (!connected || !question.trim() || !steering && asking) return;
			if (send({ type: "omp_activity", conversationId: id, action: steering ? "steer" : "btw", id: target?.id, text: question, inject: !steering && inject })) {
				setQuestion(""); setTarget(undefined); setInject(false); setHistory(undefined); historyRequest.current = undefined;
			}
		}}>
			<label>{target ? t(target.kind === "steer" ? "ompSteer" : "ompAskAgain") + " · " + target.label : t("ompSideQuestion")}
				<textarea ref={input} required maxLength={16000} value={question} onChange={e => setQuestion(e.target.value)} />
			</label>
			{target?.kind !== "steer" && <label className="omp-check"><input type="checkbox" checked={inject} onChange={e => setInject(e.target.checked)} />{t("ompComposeDraft")}</label>}
			<div className="omp-activity-actions">
				<button type="submit" className="btn primary" disabled={!connected || !question.trim() || target?.kind !== "steer" && asking}>{t("ok")}</button>
				{target && <button type="button" className="btn" onClick={() => setTarget(undefined)}>{t("cancel")}</button>}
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
		</section>
	</>;
}
