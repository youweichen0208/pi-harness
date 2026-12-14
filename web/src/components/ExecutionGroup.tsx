import { useContext } from "react";
import { FiChevronRight } from "react-icons/fi";
import type { OmpAgent, OmpTodo, ToolStatus, UiMessage } from "../types";
import type { LiveToolOutput } from "../live-tool-output";
import { agentSnapshots, visibleAgents } from "../activity-history";
import { actionSummary, interrupted, latestCall, workDuration, type Action, type Work } from "../chat-transcript";
import { activeTool, chatToolState, showToolOutcome, type ToolView } from "../chat-tool-state";
import { elapsedLabel } from "../bash-presentation";
import { durationText } from "../tool-presentation";
import { ChatDisclosure, disclosureChoice, SearchReveal, useDisclosure } from "./ChatDisclosure";
import { StepProgress } from "./StepProgress";
import { ThinkingBlock } from "./ThinkingBlock";
import { ToolCallBlock } from "./ToolCallBlock";

export interface ExecutionProps {
	connected?: boolean;
	conversationId?: string;
	toolStatuses: ReadonlyMap<string, ToolStatus>;
	liveOutputs: ReadonlyMap<string, LiveToolOutput>;
	callOccurrences?: ReadonlyMap<string, number>;
	agents?: OmpAgent[];
	agentOwners?: ReadonlyMap<string, string>;
	todos?: OmpTodo[];
	currentTurn?: boolean;
	turnId?: string;
	latestWork?: string;
	streaming: boolean;
	thinkingWrap?: boolean;
	toolsWrap?: boolean;
}

function nestedCalls(parentId: string, statuses: ExecutionProps["toolStatuses"]): UiMessage["nestedCalls"] {
	const calls = [...statuses.values()].filter(status => status.parentToolCallId === parentId).slice(0, 256).map(status => ({
		skill: status.skill, id: status.toolCallId, name: status.toolName, argumentsText: status.argumentsText,
		status: status.running ? "unfinished" as const : status.isError ? "error" as const : "ok" as const,
		durationMs: status.durationMs,
	}));
	return calls.length ? { calls, complete: false } : undefined;
}

function evidence(action: Action, props: ExecutionProps): ToolView | undefined {
	const { block, source, result, jobs, retried } = action;
	if (block.type !== "toolCall") return;
	const latest = latestCall(action, props.callOccurrences);
	const status = latest ? props.toolStatuses.get(block.id) : undefined;
	const output = latest ? props.liveOutputs.get(block.id) : undefined;
	const live = props.agents?.filter(agent => {
		if (agent.parentToolCallId !== block.id) return false;
		// OMP keeps completed agents in its roster. A saved child ID pins
		// that agent to the launch result even if the parent ID repeats.
		const owner = props.agentOwners?.get(agent.id);
		return owner ? owner === result?.id : latest;
	});
	const saved = result?.agents && agentSnapshots(result.agents, jobs, props.streaming);
	const agents = live?.length ? visibleAgents(live, saved ?? [], props.streaming) : saved;
	return {
		status, result, jobs, retried,
		agents,
		nestedCalls: latest && !result && props.toolStatuses.size ? nestedCalls(block.id, props.toolStatuses) : undefined,
		liveOutput: output?.text, lastOutputAt: output?.lastOutputAt,
		connected: props.connected, generating: block.generating, streaming: props.streaming && (latest || !!result || !!action.live), abandoned: interrupted(source),
	};
}

function Summary({ text, open, toggle }: { text: string; open: boolean; toggle: () => void }) {
	return <button type="button" className="execution-disclosure execution-summary" onClick={toggle} aria-expanded={open}>
		<span>{text}</span><FiChevronRight className="execution-chevron" aria-hidden="true" />
	</button>;
}

export function ExecutionGroup({ work, ...props }: ExecutionProps & { work: Work }) {
	const { actions } = work;
	const saved = useContext(ChatDisclosure);
	const reveal = useContext(SearchReveal);
	const rows = actions.map(action => {
		const view = evidence(action, props);
		const thinking = action.block.type === "thinking" && action.live && !action.block.ended && action.index === action.source.content.length - 1;
		return { action, view, thinking, state: view && chatToolState(view) } as const;
	});
	const active = rows.some(({ thinking, state }) => thinking || state && activeTool(state));
	const hit = !!reveal && actions.some(a => reveal === a.source.id || reveal === a.result?.id || reveal === a.key);
	const explicit = actions.some(a => disclosureChoice(saved, a.disclosureId ?? a.key, a.disclosureSlot) === true);
	const preference = actions.some(a => a.block.type === "thinking" ? props.thinkingWrap : props.toolsWrap);
	const initial = explicit || preference;
	const groupId = actions[0].disclosureId ?? work.key;
	const [open, toggle] = useDisclosure("work:" + groupId, initial, hit);
	const [list, toggleList] = useDisclosure("actions:" + groupId, initial, hit);
	// A status can report failure before the corresponding result arrives.
	const group = actions.length > 1 && !active && !rows.some(({ state }) => state && showToolOutcome(state));
	const duration = group ? workDuration(actions, props.toolStatuses, props.callOccurrences) : undefined;
	const label = duration === undefined ? "" : "Worked for " + (duration < 1000 ? durationText(duration) : elapsedLabel(duration / 1000));
	const progress = props.latestWork === work.key && !!props.todos?.length &&
		<StepProgress id={props.turnId ?? work.key} todos={props.todos} conversationId={props.currentTurn ? props.conversationId : undefined} />;
	const details = <div className="execution-rows">
		{rows.map(({ action, view, thinking }) => {
			const { block, source, key } = action;
			return block.type === "thinking" ?
				<ThinkingBlock key={key} id={key} source={source.id} block={block} live={thinking} paused={props.connected === false}
					outcome={source.stopReason} wrap={props.thinkingWrap} /> :
				<ToolCallBlock key={action.disclosureSlot ?? key} disclosureId={action.disclosureId} disclosureSlot={action.disclosureSlot} source={source.id}
					block={block} view={view!} wrap={props.toolsWrap} conversationId={props.conversationId} />;
		})}
	</div>;
	return <section className="execution" data-work={work.key} data-live={active || undefined}>
		{group && <div className="execution-head">
			{label ? <Summary text={label} open={open} toggle={toggle} /> : <Summary text={actionSummary(actions)} open={list} toggle={toggleList} />}
			{progress}
		</div>}
		{(!group || !label || open) && <div className={group ? "execution-branch" : undefined}>
			{group && label && <Summary text={actionSummary(actions)} open={list} toggle={toggleList} />}
			{(!group || list) && details}
		</div>}
		{!group && progress && <div className="execution-head">{progress}</div>}
	</section>;
}
