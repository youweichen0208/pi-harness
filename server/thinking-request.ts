import type { AgentSession, SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels, type Api, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { AgentContext, AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { owningAssistant, todoProjection } from "./engineering-todo.js";
import { consumedBatch } from "./consumed-request.js";

export const thinkingEntry = "pi-harness:request-thinking";
type Level = ModelThinkingLevel;
export interface ThinkingDecision {
	version: 1;
	request: string;
	owner: string;
	model: string;
	adapter: string;
	capability?: string;
	fixedSetting?: Level;
	path: "adaptive" | "single" | "restatement" | "classifier" | "fallback" | "fixed" | "native";
	level: Level;
	sentLevel?: Level;
	upgraded: boolean;
}

function latestThinkingDecision(
	branch: SessionEntry[],
	key: string,
	matches?: (decision: ThinkingDecision) => boolean,
): ThinkingDecision | undefined {
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type !== "custom" || entry.customType !== thinkingEntry) continue;
		const decision = entry.data as ThinkingDecision | undefined;
		if (decision?.version === 1 && decision.request === key && (!matches || matches(decision))) return decision;
	}
}

type Choice = Pick<ThinkingDecision, "path" | "level" | "fixedSetting">;

export interface ThinkingPolicy {
	capability?(model: Model<Api>): string;
	enabled(model: Model<Api>): boolean;
	select(
		model: Model<Api>,
		batch: NonNullable<ReturnType<typeof consumedBatch>>,
		native: Level,
		signal?: AbortSignal,
	): Promise<Choice>;
	reroute(model: Model<Api>, previous: ThinkingDecision, native: Level): Choice;
	preparing?(model: Model<Api>, native: Level): void;
	upgradeAllowed?(model: Model<Api>, decision: ThinkingDecision): boolean;
	prepared?(decision: ThinkingDecision): void;
}

function withUpgrade(
	context: AgentContext,
	manager: SessionManager,
	decision: ThinkingDecision,
	model: Model<Api>,
): AgentContext {
	const name = "request_thinking_upgrade";
	if (context.tools?.some((tool) => tool.name === name)) return context;
	const levels = getSupportedThinkingLevels(model);
	const higher = levels.slice(levels.indexOf(decision.level) + 1);
	if (!higher.length || decision.upgraded) return context;
	const parameters = Type.Object(
		{ level: Type.String({ enum: higher }), reason: Type.String({ minLength: 1, maxLength: 256 }) },
		{ additionalProperties: false },
	);
	const declaration = {
		name,
		parameters,
		description: "Raise reasoning effort once for the next compatible request if new complexity requires it.",
	};
	const tool: AgentTool<typeof parameters> = {
		...declaration,
		label: "Request thinking upgrade",
		async execute(id, args, signal) {
			signal?.throwIfAborted();
			const branch = manager.getBranch();
			const current = latestThinkingDecision(branch, decision.request);
			const owner = todoProjection(manager);
			if (
				!current ||
				current.upgraded ||
				current.model !== decision.model ||
				current.adapter !== model.api ||
				consumedBatch(branch)?.key !== decision.request ||
				owner.request !== decision.owner ||
				owner.foreignDelivery ||
				!owningAssistant(owner.assistant, id) ||
				!higher.some((level) => level === args.level) ||
				!args.reason.trim()
			) {
				throw new Error("Thinking upgrade is unavailable for this request");
			}
			manager.appendCustomEntry(thinkingEntry, { ...current, upgraded: true, level: args.level });
			return {
				content: [{ type: "text", text: "Thinking effort raised for the next compatible request." }],
				details: {},
			};
		},
	};
	return {
		...context,
		tools: [...(context.tools ?? []), tool],
		messages: [...context.messages, { role: "system", content: "", timestamp: Date.now(), toolsAdded: [declaration] }],
	};
}

export function installRequestThinking(session: AgentSession, policy: ThinkingPolicy) {
	const prepare = session.agent.prepareRequest;
	let next: { decision: ThinkingDecision; level: Level } | undefined;
	const onPayload = session.agent.onPayload;
	session.agent.onPayload = async (payload, model) => {
		const transformed = await onPayload?.(payload, model);
		if (
			next &&
			next.decision.model === JSON.stringify([model.provider, model.id]) &&
			next.decision.adapter === model.api
		) {
			const { decision, level } = next;
			if (decision.sentLevel !== level) {
				session.sessionManager.appendCustomEntry(thinkingEntry, { ...decision, sentLevel: level });
			}
			next = undefined;
		}
		return transformed;
	};
	session.agent.prepareRequest = async (request, signal) => {
		next = undefined;
		const native = await prepare?.(request, signal);
		signal?.throwIfAborted();
		const model = native?.model ?? request.model;
		const standard = native?.thinkingLevel ?? request.thinkingLevel;
		policy.preparing?.(model, standard);
		const enabled = policy.enabled(model);
		const manager: SessionManager = session.sessionManager;
		const branch = manager.getBranch();
		const batch = consumedBatch(branch);
		if (!batch) return native ?? {};
		const physical = JSON.stringify([model.provider, model.id]);
		const saved = latestThinkingDecision(branch, batch.key);
		const capability = policy.capability?.(model);
		const levels = getSupportedThinkingLevels(model);
		const matches = (record: ThinkingDecision) =>
			record.model === physical &&
			record.adapter === model.api &&
			record.capability === capability &&
			levels.includes(record.level);
		let decision = saved;
		let changed = false;
		if (!saved || !matches(saved)) {
			let choice: Choice;
			if (saved) {
				const earlier = latestThinkingDecision(branch, batch.key, matches);
				choice = earlier && (!saved.upgraded || earlier.upgraded) ? earlier : policy.reroute(model, saved, standard);
			} else if (batch.continuation || !enabled) {
				choice = { path: "native", level: standard };
			} else {
				choice = await policy.select(model, batch, standard, signal);
			}
			signal?.throwIfAborted();
			if (consumedBatch(manager.getBranch())?.key !== batch.key)
				throw new Error("Consumed request changed during preparation");
			decision = {
				path: choice.path,
				level: choice.level,
				fixedSetting: choice.fixedSetting ?? saved?.fixedSetting,
				capability,
				request: batch.key,
				owner: batch.owner,
				model: physical,
				adapter: model.api,
				version: 1,
				upgraded: saved?.upgraded ?? false,
			};
			changed = true;
		}
		if (!decision) return native ?? {};
		// Steering can introduce a new owner between an Anthropic tool call and its result.
		const context = native?.context ?? request.context;
		const prior =
			model.api === "anthropic-messages" ? context.messages.findLast((m) => m.role === "assistant") : undefined;
		const sent =
			prior?.role === "assistant" &&
			prior.content.some((block) => block.type === "toolCall") &&
			prior.model === model.id &&
			prior.provider === model.provider &&
			prior.thinkingLevel
				? { ...decision, level: prior.thinkingLevel }
				: decision;
		if (changed) {
			manager.appendCustomEntry(thinkingEntry, decision);
		}
		next = { decision, level: sent.level };
		policy.prepared?.(sent);
		return {
			...native,
			thinkingLevel: sent.level,
			context: policy.upgradeAllowed?.(model, decision) ? withUpgrade(context, manager, decision, model) : context,
		};
	};
}
