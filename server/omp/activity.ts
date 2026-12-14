import type { OmpActivity, OmpGoalInfo, OmpUsageLimit, UiState } from "../protocol.js";
import { nativeAgent, nativeTodos } from "./tool-presentation.js";
import { sideTurn } from "./inspection.js";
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
	a.todos = nativeTodos(state.todoPhases);
	if (isRecord(state.goal)) {
		a.goal = nativeGoal(state.goal.goal);
	} else if (state.goal === null) {
		a.goal = null;
	}
}

export { nativeAgent };

export function nativeQuestion(raw: Record<string, unknown>, draft?: unknown) {
	const followUps = rows(raw.followUps);
	const latest = sideTurn(followUps.at(-1) ?? raw, draft);
	const { question, answer, inject, error } = latest;
	const truncated = question.length > 4000 || answer.length > 12000 || (inject?.length ?? 0) > 12000;
	return { ...latest, id: label(raw.id), turnCount: followUps.length + 1, question: label(question, 4000),
		answer: label(answer, 12000), error: error && label(error, 2000), inject: truncated ? undefined : inject, truncated };
}

export function activityEvent(a: OmpActivity, type: string, frame: Record<string, unknown>) {
	if (type === "btw_record" && isRecord(frame.record)) {
		const record = nativeQuestion(frame.record, frame.inject);
		if (record.turnCount === 1 && !a.questions.some(q => q.id === record.id)) a.questionCount = (a.questionCount ?? a.questions.length) + 1;
		a.questions = [record, ...a.questions.filter(q => q.id !== record.id)].slice(0, 20);
	}
	if (type === "btw_delta") {
		const q = a.questions.find(q => q.id === frame.recordId);
		if (q) q.answer = (q.answer + label(frame.delta, 12000)).slice(0, 12000);
	}
	if (type === "subagent_event") {
		const p = frame.payload;
		if (!isRecord(p) || !isRecord(p.event) || !label(p.id) || !label(p.event.type)) return;
		const id = label(p.id), name = label(p.event.type, 100), event = p.event;
		const update = isRecord(event.assistantMessageEvent) ? event.assistantMessageEvent : undefined;
		const delta = update?.type === "text_delta" ? label(update.delta, 1000) : "";
		const log = a.agentEvents ??= [];
		const last = log.at(-1);
		// Keep token noise off the parent's lifecycle log. No raw child
		// payload, arguments, session path or thinking signature crosses here.
		if (name === "message_update" && last?.id === id && last.name === name) {
			last.detail = ((last.detail ?? "") + delta).slice(-1000);
			last.at = Date.now();
		} else {
			const detail = delta || label(event.toolName) || (isRecord(event.message) ? label(event.message.role) : "");
			a.agentEvents = [...log.slice(-63), { id, name, at: Date.now(), detail }];
		}
		return;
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
		if (agent.id) {
			const previous = a.agents.find(x => x.id === agent.id);
			a.agents = [{ ...previous, ...agent, name: agent.name || previous?.name || "", task: agent.task || previous?.task || "",
				status: agent.status || previous?.status || "" }, ...a.agents.filter(x => x.id !== agent.id)].slice(0, 100);
		}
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
