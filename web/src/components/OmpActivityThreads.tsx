import { useAgentRows } from "../use-subagents";
import { visibleAgents } from "../activity-history";
import { ActivityAgent, runningAgent } from "./ActivityAgent";
import { openActivity, type ActivityTarget } from "../activity-links";
import { useEffect, useRef, useState } from "react";
import { ActivityGroup, activityPreview, type ActivityGroups } from "./ActivityGroup";
import { useT } from "../i18n";
import type { ClientMessage, OmpActivity, OmpAgent, ServerMessage } from "../types";
import { randomUuid } from "../uuid";

type Transcript = Extract<ServerMessage, { type: "omp_subagent_transcript" }>;

export function OmpActivityThreads({ id, a, connected, send, focus, historyAgents, streaming, groups }: {
	groups: ActivityGroups;
	focus?: ActivityTarget; historyAgents: OmpAgent[]; streaming: boolean;
	id: string; a: OmpActivity; connected: boolean; send: (m: ClientMessage) => boolean;
}) {
	const t = useT();
	const [transcripts, setTranscripts] = useState(() => new Map<string, Transcript>());
	const childRequests = useRef(new Map<string, { requestId: string; append: boolean }>());
	const agents = useAgentRows(visibleAgents(a.agents, historyAgents, streaming));
	const running = agents.filter(runningAgent).length;
	const requestChild = (agent: string, before?: number) => {
		const requestId = randomUuid();
		if (send({ type: "omp_activity", action: "transcript", conversationId: id, id: agent, before, requestId })) {
			childRequests.current.set(agent, { requestId, append: before !== undefined });
		}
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
		window.addEventListener("omp_subagent_transcript", receiveChild);
		return () => window.removeEventListener("omp_subagent_transcript", receiveChild);
	}, [id]);
	useEffect(() => {
		if (!connected || focus?.conversationId !== id || !focus.agentId) return;
		requestChild(focus.agentId);
	}, [focus, id, connected]);
	return <ActivityGroup name="agents" groups={groups} count={agents.length}
		meta={running ? t("agentsRunning", { count: running, total: agents.length }) : agents.length || undefined}>
		{running > 1 && <button type="button" className="btn" disabled={!connected}
			onClick={() => send({ type: "omp_activity", action: "cancel", conversationId: id })}>{t("stopAllAgents")}</button>}
		{!agents.length && <p className="omp-note">{t("ompActivityEmpty")}</p>}
		{activityPreview(agents, groups.full.agents, runningAgent).map(agent => <ActivityAgent key={JSON.stringify([agent.id, agent.parentToolCallId])} agent={agent} connected={connected}
			active={a.agents.includes(agent) && runningAgent(agent)}
			focus={focus?.agentId === agent.id ? focus : undefined}
			events={a.agentEvents?.filter(e => e.id === agent.id)}
			transcript={transcripts.get(agent.id)}
			onOpen={() => openActivity(id, "agents", { agentId: agent.id })}
			onTranscript={before => requestChild(agent.id, before)}
			onSteer={text => send({ type: "omp_activity", action: "steer", conversationId: id, id: agent.id, text, inject: false })}
			onCancel={() => send({ type: "omp_activity", action: "cancel", conversationId: id, id: agent.id })} />)}
	</ActivityGroup>;
}
