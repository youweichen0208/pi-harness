import type { OmpActivity, OmpGoalInfo, OmpUsageLimit, UiState } from "../protocol.js";
import { isRecord } from "./framing.js";

const label = (v: unknown, limit = 240) => typeof v === "string" ? v.slice(0, limit) : "";
const rows = (v: unknown) => Array.isArray(v) ? v.filter(isRecord) : [];
export const initialActivity = (): OmpActivity => ({ events: [], todos: [], agents: [], questions: [], pending: false, compacting: false, retrying: false, warming: false, goal: null, advisorWaiting: [], ttsrRules: [] });

export function nativeUsageLimit(raw: unknown): OmpUsageLimit | null {
	if (!isRecord(raw)) return null;
	if (raw.stage === "low_priority" && typeof raw.resetsAtSec === "number" && Number.isFinite(raw.resetsAtSec)) {
		return {
			stage: "low_priority",
			resetsAtSec: raw.resetsAtSec,
			...(typeof raw.allowanceLeftPercent === "number" && Number.isFinite(raw.allowanceLeftPercent) ? { allowanceLeftPercent: Math.round(raw.allowanceLeftPercent) } : {}),
		};
	}
	if (raw.stage === "wrap_up" && typeof raw.extraUsage === "boolean") {
		return {
			stage: "wrap_up",
			extraUsage: raw.extraUsage,
			...(typeof raw.resetsAtSec === "number" && Number.isFinite(raw.resetsAtSec) ? { resetsAtSec: raw.resetsAtSec } : {}),
		};
	}
	return null;
}

export function nativeGoal(raw: unknown): OmpGoalInfo | null {
	if (!isRecord(raw) || typeof raw.objective !== "string") return null;
	return {
		...(typeof raw.id === "string" ? { id: label(raw.id, 128) } : {}),
		objective: label(raw.objective, 500),
		status: label(raw.status, 60),
		...(typeof raw.tokensUsed === "number" && Number.isFinite(raw.tokensUsed) ? { tokensUsed: raw.tokensUsed } : {}),
		...(typeof raw.tokenBudget === "number" && Number.isFinite(raw.tokenBudget) ? { tokenBudget: raw.tokenBudget } : {}),
		...(typeof raw.timeUsedSeconds === "number" && Number.isFinite(raw.timeUsedSeconds) ? { timeUsedSeconds: raw.timeUsedSeconds } : {}),
	};
}

export function applyActivity(a: OmpActivity, state: Record<string, unknown>) {
	a.pending = state.hasPendingAsyncWork === true;
	a.compacting = state.isCompacting === true;
	a.todos = rows(state.todoPhases).flatMap(p => rows(p.tasks).map(t => ({ phase: label(p.name), text: label(t.content, 2000), status: label(t.status) }))).slice(0, 256);
	if (isRecord(state.goal)) {
		a.goal = nativeGoal(state.goal.goal);
	} else if (state.goal === null) {
		a.goal = null;
	}
}

export function nativeAgent(raw: Record<string, unknown>) {
	return { id: label(raw.id), name: label(raw.agent), task: label(raw.description ?? raw.task, 2000), status: label(raw.status) };
}

export function nativeQuestion(raw: Record<string, unknown>) {
	return { id: label(raw.id), question: label(raw.question, 4000), answer: label(raw.answer, 12000), status: label(raw.status) };
}

export function activityEvent(a: OmpActivity, type: string, frame: Record<string, unknown>) {
	if (type === "btw_record" && isRecord(frame.record)) {
		const record = nativeQuestion(frame.record);
		a.questions = [record, ...a.questions.filter(q => q.id !== record.id)].slice(0, 20);
	}
	if (type === "btw_delta") {
		const q = a.questions.find(q => q.id === frame.recordId);
		if (q) q.answer = (q.answer + label(frame.delta, 12000)).slice(0, 12000);
	}
	if (type === "auto_compaction_start" || type === "manual_compaction_start") a.compacting = true;
	if (type === "auto_compaction_end" || type === "manual_compaction_end") a.compacting = false;
	if (type === "auto_retry_start" || type === "auto_retry_end") a.retrying = type.endsWith("_start");
	if (type === "cache_warming_start" || type === "cache_warming_end") a.warming = type === "cache_warming_start";
	if (type === "retry_fallback_applied") {
		const route = [label(frame.from, 120), label(frame.to, 120)].filter(Boolean).join(" → ");
		if (route) a.fallback = route;
	}
	if (type === "retry_fallback_succeeded") {
		const model = label(frame.model, 120);
		if (model) a.fallback = model;
	}
	if (type === "goal_updated") {
		if (isRecord(frame.goal)) a.goal = nativeGoal(frame.goal);
		else if (frame.goal === null) a.goal = null;
	}
	if (type === "advisor_catchup_start") {
		const list = Array.isArray(frame.advisors) ? frame.advisors.filter((v): v is string => typeof v === "string" && !!v.trim()).map(v => label(v, 120)) : [];
		a.advisorWaiting = list.length ? list.slice(0, 16) : ["advisor"];
	}
	if (type === "advisor_catchup_end") a.advisorWaiting = [];
	if (type === "ttsr_triggered" && Array.isArray(frame.rules)) {
		const names = frame.rules.filter(isRecord).map(r => label(r.name ?? r.path, 160)).filter(Boolean);
		if (names.length) a.ttsrRules = [...new Set([...(a.ttsrRules ?? []), ...names])].slice(-32);
	}
	if (type === "todo_auto_clear") a.todos = [];
	if ((type === "subagent_lifecycle" || type === "subagent_progress") && isRecord(frame.payload)) {
		const p = frame.payload;
		const agent = nativeAgent(isRecord(p.progress) ? { ...p, ...p.progress } : p);
		if (agent.id) a.agents = [agent, ...a.agents.filter(x => x.id !== agent.id)].slice(0, 100);
	}
	if (type === "session_settled" || type === "prompt_result" && frame.sessionSettled === true) {
		a.pending = false;
		a.retrying = false;
		a.advisorWaiting = [];
	}
	if (!["message_update","tool_execution_update","tool_stream_update","subagent_progress","btw_delta"].includes(type)) {
		a.events = [...a.events.slice(-63), { name: label(type, 100), at: Date.now() }];
	}
}

export function applyUsage(state: UiState, data: unknown) {
	if (!isRecord(data) || !isRecord(data.tokens)) return;
	const tokens = data.tokens;
	for (const k of ["input","output","cacheRead","cacheWrite","total"] as const)
		if (typeof tokens[k] === "number" && Number.isFinite(tokens[k])) state.stats.tokens[k] = tokens[k];
	if (typeof data.cost === "number") state.stats.cost = data.cost;
	if (typeof data.totalMessages === "number") state.stats.totalMessages = data.totalMessages;
}
