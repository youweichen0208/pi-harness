import { useCallback, useEffect, useMemo, useState } from "react";
import { activityHistory, visibleAgents } from "./activity-history";
import type { OmpAgent, UiState } from "./types";

// OMP promotes the last agent to report progress to the front of its roster.
// Keep existing rows in place while reading, with new agents above the history.
export function useAgentRows(agents: OmpAgent[]) {
	const [order, setOrder] = useState(() => agents.map(agent => agent.id));
	const rows = useMemo(() => {
		const incoming = new Map(agents.map(agent => [agent.id, agent]));
		const retained: OmpAgent[] = [];
		for (const id of order) {
			const agent = incoming.get(id);
			if (agent) {
				retained.push(agent);
				incoming.delete(id);
			}
		}
		return [...incoming.values(), ...retained];
	}, [agents, order]);
	useEffect(() => {
		if (rows.length !== order.length || rows.some((row, index) => row.id !== order[index])) {
			setOrder(rows.map(agent => agent.id));
		}
	}, [rows, order]);
	return rows;
}

interface Tab {
	id: string;
	owner?: string;
	opener: HTMLElement | null;
}

export function useSubagentTabs(state: UiState | null) {
	const scope = JSON.stringify([state?.conversationId, state?.sessionId, state?.cwd]);
	const live = state?.activity?.agents;
	const history = useMemo(() => activityHistory(state?.messages ?? [], state?.isStreaming, live, state?.activity?.jobs), [state?.messages, state?.isStreaming, live, state?.activity?.jobs]);
	const merged = useMemo(() => visibleAgents(live ?? [], history.agents, !!state?.isStreaming), [live, history.agents, state?.isStreaming]);
	const agents = useAgentRows(merged);
	const byId = useMemo(() => new Map(agents.map(agent => [agent.id, agent])), [agents]);
	const [tabs, setTabs] = useState<Tab[]>([]);
	const [selected, select] = useState<string>();
	// Native child names can recur after switching branches or launching a new
	// task. Never carry a transcript or an unsent instruction across owners.
	const [previousScope, setPreviousScope] = useState(scope);
	const present = tabs.filter(tab => byId.has(tab.id) && byId.get(tab.id)?.parentToolCallId === tab.owner);
	if (previousScope !== scope || present.length !== tabs.length) {
		setPreviousScope(scope);
		const kept = scope === previousScope ? present : [];
		setTabs(kept);
		if (!kept.some(tab => tab.id === selected)) select(undefined);
	}
	const open = useCallback((agent: OmpAgent) => {
		const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const tab = { id: agent.id, owner: agent.parentToolCallId, opener };
		setTabs(current => current.some(t => t.id === tab.id)
			? current.map(t => t.id === tab.id ? tab : t) : [...current, tab]);
		select(tab.id);
	}, []);
	const close = (id: string) => {
		const index = tabs.findIndex(t => t.id === id);
		if (index < 0) return;
		setTabs(tabs.filter(t => t.id !== id));
		if (id !== selected) return;
		const next = tabs[index + 1] ?? tabs[index - 1];
		select(next?.id);
		if (!next) requestAnimationFrame(() => tabs[index].opener?.focus({ preventScroll: true }));
	};
	return { scope, agents, byId, jobs: history.jobs, tabs, selected, select, open, close };
}

export type SubagentTabs = ReturnType<typeof useSubagentTabs>;
