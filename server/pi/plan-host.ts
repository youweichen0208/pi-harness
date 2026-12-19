import { randomUUID } from "node:crypto";
import type { ClientMessage, PiInteractiveState, PlanModel } from "../protocol.js";
import type { ChatIdentity } from "./catalog.js";
import type { HostIdentity, HostOperation } from "./identity.js";
import type { ManagedSession } from "./managed-session.js";
import type { PlanJournal } from "./plan-journal.js";
import type { PiChat } from "./chat.js";
import { approvalPrompt, fromPlanBranch, planView, reviewDraft } from "./extensions/plan-state.js";
import { isRecord } from "./presentation.js";

export interface PlanBindings {
	journal: PlanJournal;
	replace(previous: ChatIdentity, next: ChatIdentity): void;
}

export class PlanHost {
	private pending?: { key: string; nextRuntimeId: string; sessionId?: string };
	private changing = false;

	constructor(private chat: PiChat, private worker: () => ManagedSession | undefined, private bindings: PlanBindings) {}

	get busy() { return this.changing; }

	view(plan?: PiInteractiveState) {
		const { state, models } = this.chat;
		if (plan?.review) {
			const choices: PlanModel[] = models.map(m => ({ provider: m.provider, modelId: m.id, name: m.name, levels: [...m.thinking] }));
			plan.review.models = choices;
			const current = choices.find(m => m.provider === state.model?.provider && m.modelId === state.model.id) ?? choices[0];
			if (current) plan.review.execution = {
				provider: current.provider, modelId: current.modelId,
				thinkingLevel: current.levels.includes(state.thinkingLevel) ? state.thinkingLevel : current.levels[0] ?? "off",
			};
		}
		state.plan = plan;
	}

	cold() {
		this.view(planView(fromPlanBranch(this.chat.reader().getBranch()), ""));
	}

	private verify(args: unknown, identity: HostIdentity) {
		const worker = this.worker(), pending = this.pending, old = this.chat.identity;
		if (!worker?.available || !pending || identity.clientId !== old.owner || identity.sessionId !== old.id
			|| identity.runtimeId !== worker.runtimeId || identity.entryType !== "chat" || identity.workspace !== old.cwd
			|| !isRecord(args) || args.key !== pending.key || typeof args.id !== "string") throw Error("Invalid Pi plan handoff");
		return { worker, pending, old, id: args.id, file: args.file };
	}

	operations = new Map<string, HostOperation>([
		["plan.candidate", (args, identity) => {
			const { worker, pending, old, id, file } = this.verify(args, identity);
			if (typeof file !== "string" || pending.sessionId) throw Error("Invalid plan destination");
			this.bindings.journal.candidate(old, pending.key, id, file);
			worker.lockCandidate(id);
			pending.sessionId = id;
		}],
		["plan.abort", (args, identity) => {
			const { pending, old } = this.verify(args, identity);
			if (pending.sessionId !== undefined) throw Error("Plan destination already created");
			this.bindings.journal.abortClean(old, pending.key);
			this.pending = undefined;
		}],
		["plan.commit", (args, identity) => {
			const { worker, pending, old, id } = this.verify(args, identity);
			if (pending.sessionId === undefined && id === old.id) {
				this.bindings.journal.finishExisting(old, pending.key);
				this.pending = undefined;
				return;
			}
			if (pending.sessionId !== id) throw Error("Plan destination changed");
			const { previous, next } = this.bindings.journal.commit(old, pending.key);
			this.pending = undefined;
			const binding = worker.transfer(next.id, pending.nextRuntimeId, next.model);
			this.chat.replaceSession(next, pending.nextRuntimeId);
			this.bindings.replace(previous, this.chat.identity);
			return binding;
		}],
	]);

	async interact(message: Extract<ClientMessage, { type: "pi_interaction" }>) {
		const { action, generation } = message;
		const { chat } = this;
		if (this.changing || chat.identity.wiki || chat.state.runtime?.conflict || chat.state.runtime?.tui || !action) throw Error("Plan is unavailable");
		// "bump" is a host-to-Worker action; the wire type is not validated, so a client must not reach it.
		if (!["mode", "review", "control"].includes(action.kind)) throw Error("Unknown plan action");
		const enter = action.kind === "mode" && action.mode === "plan" && action.action === "enter";
		const cold = !!chat.state.plan?.cold;
		if (!enter && !(cold && action.kind === "mode") && (!generation || generation !== this.worker()?.runtimeId)) throw Error("This plan is no longer active");
		if (generation && generation !== this.worker()?.runtimeId) throw Error("Expired plan request");
		this.changing = true;
		try {
			await chat.open();
			const worker = this.worker();
			if (!worker || !worker.available || message.conversationId !== chat.identity.id || !chat.selected) throw Error("Conversation changed");
			if (enter && cold) {
				const review = chat.state.plan?.review;
				if (review && this.bindings.journal.isInterrupted(chat.identity.id, review.id, review.revision)) {
					await worker.request({ kind: "plan", generation: worker.runtimeId,
						action: { kind: "bump", reviewId: review.id, revision: review.revision } });
				}
				await chat.refresh();
				return;
			}
			if (action.kind === "review" && ["execute", "compact", "keep"].includes(action.action)) {
				if (chat.running || chat.state.queue.steering.length || chat.state.queue.followUp.length) throw Error("Wait for the current turn to finish");
				const execution = action.execution;
				const choice = chat.models.find(m => m.provider === execution?.provider && m.id === execution.modelId);
				if (!choice || !execution || !choice.thinking.some(level => level === execution.thinkingLevel)) throw Error("Select an available execution model and thinking level");
				const branch = chat.reader().getBranch();
				const draft = reviewDraft(fromPlanBranch(branch), action);
				const key = this.bindings.journal.begin(chat.identity, worker.runtimeId, draft, action, {
					provider: choice.provider, modelId: choice.id, thinkingLevel: execution.thinkingLevel,
				}, approvalPrompt(draft, action.action, branch));
				this.pending = { key, nextRuntimeId: randomUUID() };
			}
			await worker.request({ kind: "plan", generation: worker.runtimeId, action, key: this.pending?.key, nextRuntimeId: this.pending?.nextRuntimeId });
			await chat.refresh();
		} catch (error) {
			if (this.pending) {
				this.pending = undefined;
				await this.worker()?.close();
				this.bindings.journal.recover(chat.identity.owner);
				chat.state.runtime!.interrupted = chat.identity.interrupted = true;
				await chat.view();
			} else {
				await chat.refresh().catch(() => {});
			}
			throw error;
		} finally { this.changing = false; }
	}
}
