import { randomUUID } from "node:crypto";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { PiInteraction, PiPlanReview, PiInteractiveState } from "../../protocol.js";

export const planEntry = "harness:plan";
export const planTools = ["read", "grep", "find", "ls", "submit_plan", "ask"] as const;
export const canPlan = (name: string) => planTools.some(tool => name === tool);
export type ReviewAction = Extract<PiInteraction, { kind: "review" }>;
export type PlanDraft = Pick<PiPlanReview, "id" | "revision" | "title" | "text" | "comments">;
export type PlanRecord = { mode: "normal" | "planning" | "review" | "approved"; draft?: PlanDraft; previousTools?: string[] };
export const initialPlan = (): PlanRecord => ({ mode: "normal" });
export const isPlanning = (state: PlanRecord) => state.mode === "planning" || state.mode === "review";
const refinePrefix = "Revise the following plan and submit it again.";
const maxRequestChars = 64000;

/** User requests that the plan was written for: every user message since the
 * conversation last entered Plan mode, plus the message whose turn proposed it.
 * Host-generated refine prompts already live in the plan and are skipped. */
export function planRequests(branch: readonly SessionEntry[]): string[] {
	let start = -1, planning = false;
	branch.forEach((entry, i) => {
		if (entry.type !== "custom" || entry.customType !== planEntry) return;
		const mode = (entry.data as PlanRecord | undefined)?.mode;
		const now = mode === "planning" || mode === "review";
		if (now && !planning) start = i;
		planning = now;
	});
	if (start < 0) return [];
	let from = start;
	for (let i = start - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type !== "message") continue;
		if (entry.message.role === "user") { from = i; break; }
		if (entry.message.role === "assistant" && entry.message.stopReason !== "toolUse") break;
	}
	const requests: string[] = [];
	let budget = maxRequestChars;
	for (const entry of branch.slice(from)) {
		if (budget <= 0 || entry.type !== "message" || entry.message.role !== "user") continue;
		const content = entry.message.content;
		const text = (typeof content === "string" ? content : content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n")).trim();
		if (!text || text.startsWith(refinePrefix)) continue;
		requests.push(text.length > budget ? text.slice(0, budget) + "\n[truncated]" : text);
		budget -= text.length;
	}
	return requests;
}

export function executionPrompt(draft: PlanDraft, requests: readonly string[] = []) {
	const plan = "Implement the approved plan below.\n\n" + draft.text;
	if (!requests.length) return plan;
	return plan + "\n\n## Original request\n\nThe plan was written for the request below. Where the plan is silent or less specific, "
		+ "follow the exact names, interfaces, error codes and acceptance criteria in the request.\n\n"
		+ requests.map(text => "<request>\n" + text + "\n</request>").join("\n\n");
}

/** "keep" continues in the planning conversation, which already holds the request. */
export const approvalPrompt = (draft: PlanDraft, strategy: string, branch: readonly SessionEntry[]) =>
	executionPrompt(draft, strategy === "keep" ? [] : planRequests(branch));

function required(value: unknown, max = 256000): string {
	if (typeof value !== "string" || !value.trim() || value.length > max) throw Error("Missing or invalid plan text");
	return value;
}

function storedTools(value: unknown): string[] | undefined {
	if (value === undefined) return;
	if (!Array.isArray(value) || value.length > 512) throw Error("Invalid stored planning tools");
	const unique: string[] = [];
	for (const item of value) {
		const name = required(item, 200);
		if (name !== "submit_plan" && !unique.includes(name)) unique.push(name);
	}
	return unique.length ? unique : undefined;
}

export function fromPlanBranch(branch: readonly SessionEntry[]): PlanRecord {
	const entry = branch.findLast(e => e.type === "custom" && e.customType === planEntry);
	if (!entry || entry.type !== "custom") return initialPlan();
	const { mode, draft, previousTools } = entry.data as PlanRecord;
	if (!["normal", "planning", "review", "approved"].includes(mode) || mode === "review" && !draft) throw Error("Invalid stored planning mode");
	const tools = storedTools(previousTools);
	if (draft) {
		required(draft.id, 200);
		required(draft.title, 250);
		required(draft.text);
		if (!Number.isSafeInteger(draft.revision) || draft.revision < 1 || !Array.isArray(draft.comments) || draft.comments.length > 100) {
			throw Error("Invalid stored plan");
		}
		for (const c of draft.comments) {
			required(c.id, 200);
			required(c.note, 16000);
			required(c.quote);
			if (!Number.isSafeInteger(c.at) || !draft.text.startsWith(c.quote, c.at)) throw Error("Invalid stored plan comment");
		}
	}
	return { mode, draft, ...(tools ? { previousTools: tools } : {}) };
}

export function planView(state: PlanRecord, generation: string): PiInteractiveState | undefined {
	if (!isPlanning(state)) return;
	const draft = state.draft;
	return {
		generation, phase: "ready", modes: { plan: "active" }, cold: !generation,
		review: state.mode === "review" && draft ? {
			...draft, editable: true, commentable: true,
			options: (["execute", "compact", "keep"] as const).map(id => ({ id, label: id, disabled: false })),
		} : undefined,
	};
}

export function submitPlan(state: PlanRecord, text: string, title?: string): PlanRecord {
	if (state.mode !== "planning") throw Error("Enter plan mode before submitting a plan");
	const draft = state.draft;
	return { mode: "review", ...(state.previousTools ? { previousTools: state.previousTools } : {}), draft: {
		id: draft?.id ?? randomUUID(), revision: (draft?.revision ?? 0) + 1,
		title: required(title?.trim() || text.split("\n")[0].replace(/^#+\s*/, "").trim().slice(0, 150) || "Plan", 250),
		text: required(text), comments: [],
	} };
}

export function reviewDraft(state: PlanRecord, action: ReviewAction) {
	const draft = state.draft;
	if (!draft || state.mode !== "review" || draft.id !== action.reviewId || draft.revision !== action.revision) {
		throw Error("This plan revision is no longer open");
	}
	return draft;
}

export function updateReview(state: PlanRecord, action: ReviewAction): { state: PlanRecord; prompt?: string } {
	const previous = reviewDraft(state, action);
	const draft = { ...previous, revision: previous.revision + 1 };
	const keepTools = state.previousTools ? { previousTools: state.previousTools } : {};
	switch (action.action) {
		case "edit": {
			draft.text = required(action.text);
			draft.comments = draft.comments.map(c => {
				if (draft.text.startsWith(c.quote, c.at)) return c;
				const at = draft.text.indexOf(c.quote);
				if (at < 0 || at !== draft.text.lastIndexOf(c.quote)) throw Error("Remove comments on changed passages before editing");
				return { ...c, at };
			});
			break;
		}
		case "comment": {
			const quote = required(action.quote), at = action.at;
			if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0 || !draft.text.startsWith(quote, at)) throw Error("Plan selection has changed");
			if (draft.comments.length >= 100) throw Error("Too many plan comments");
			draft.comments = [...draft.comments, { id: randomUUID(), quote, at, note: required(action.text, 16000) }];
			break;
		}
		case "uncomment":
			draft.comments = previous.comments.filter(c => c.id !== action.commentId);
			if (draft.comments.length === previous.comments.length) throw Error("Unknown comment");
			break;
		case "cancel": return { state: { mode: "planning", ...keepTools, draft } };
		case "refine": {
			const notes = draft.comments.map(c => JSON.stringify({ quote: c.quote, comment: c.note }));
			if (action.text) notes.push(required(action.text, 16000));
			if (!notes.length) throw Error("Missing feedback");
			return { state: { mode: "planning", ...keepTools, draft },
				prompt: "Revise the following plan and submit it again.\n\n" + draft.text + "\n\nFeedback\n" + notes.join("\n") };
		}
		default: throw Error("Invalid plan operation");
	}
	return { state: { mode: "review", ...keepTools, draft } };
}
