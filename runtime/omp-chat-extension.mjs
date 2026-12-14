// Loaded only in the workbench's managed interactive process. OMP owns every
// transition. The socket carries native events, never a second transcript.
import { createConnection } from "node:net";
import { createInterface } from "node:readline";

export default function register(pi) {
	const path = process.env.PI_HARNESS_CHANNEL;
	const key = process.env.PI_HARNESS_CHANNEL_KEY;
	if (!path || !key) return;
	let socket, timer, owner, previous;
	function write(payload) {
		if (!socket?.writable) return;
		socket.write(JSON.stringify(payload) + "\n");
	}
	function snapshot(ctx) {
		const review = ctx.getPendingPlanReview();
		const jobs = ctx.getAsyncJobSnapshot();
		const model = ctx.model;
		const state = {
			sessionId: ctx.sessionManager.getSessionId(), file: ctx.sessionManager.getSessionFile(), leaf: ctx.sessionManager.getLeafId(),
			modes: ctx.sessionModes.getState(), review: review && { id: review.reviewId, title: review.title,
				options: review.options, tiers: review.tiers },
			idle: ctx.isIdle() && !ctx.hasPendingMessages() && !jobs?.running.length && !ctx.getPendingToolApprovals().length,
			model: model && { id: model.id, provider: model.provider, name: model.name, input: model.input, reasoning: model.reasoning,
				contextWindow: model.contextWindow ?? null, maxTokens: model.maxTokens ?? null },
			thinking: pi.getThinkingLevel(), usage: ctx.getContextUsage(),
		};
		return state;
	}
	function refresh() {
		if (!owner || !socket?.writable) return;
		const state = snapshot(owner);
		const current = JSON.stringify(state);
		if (previous !== current) {
			previous = current;
			write({ type: "state", state });
		}
	}
	async function handle(msg, ctx) {
		if (msg.sessionId !== ctx.sessionManager.getSessionId()) return false;
		switch (msg.op) {
			case "mode": {
				const result = await ctx.sessionModes.set(msg.request);
				if (!result.ok) return result.message;
				return true;
			}
			case "model": {
				if (!ctx.isIdle() || ctx.getPendingPlanReview()) return false;
				const model = ctx.models.list().find(m => m.provider === msg.provider && m.id === msg.modelId);
				return !!model && await pi.setModel(model);
			}
			case "thinking":
				if (!ctx.isIdle() || ctx.getPendingPlanReview()) return false;
				pi.setThinkingLevel(msg.level);
				return true;
			case "review": return ctx.openPlanReview();
			case "resolve": return ctx.resolvePlanReview(msg.review, msg.choice, { feedback: msg.feedback, role: msg.role });
			case "abort": ctx.abort(); return true;
			case "message":
				void pi.sendUserMessage(msg.content, ctx.isIdle() ? undefined : { deliverAs: msg.queue ? "followUp" : "steer" })
					.catch(() => write({ type: "failure" }));
				return true;
			case "shutdown": {
				const state = snapshot(ctx);
				if (state.review || !state.idle || Object.values(state.modes).some(m => m.status !== "inactive")) return false;
				setImmediate(() => ctx.shutdown());
				return true;
			}
			default: return false;
		}
	}
	pi.on("session_start", (_event, ctx) => {
		if (owner || ctx.agent.kind !== "main" || !ctx.sessionModes) return;
		owner = ctx;
		delete process.env.PI_HARNESS_CHANNEL;
		delete process.env.PI_HARNESS_CHANNEL_KEY;
		socket = createConnection(path);
		socket.on("error", () => socket.destroy());
		socket.once("close", () => clearInterval(timer));
		// A restored goal can emit events synchronously during session_start.
		// Queue the identity first, before any of those events can reach the socket.
		write({ type: "hello", key, pid: process.pid, sessionId: ctx.sessionManager.getSessionId() });
		socket.once("connect", () => {
			refresh();
			timer = setInterval(refresh, 250);
			timer.unref();
		});
		createInterface({ input: socket }).on("line", async line => {
			let msg;
			try {
				msg = JSON.parse(line);
				const result = await handle(msg, ctx);
				refresh();
				write({ type: "reply", id: msg.id, ok: result === true, error: typeof result === "string" ? result : undefined });
			} catch { write({ type: "reply", id: msg?.id, ok: false }); }
		});
	});
	for (const name of ["mode_changed", "plan_review_requested", "plan_review_resolved", "tool_approval_requested", "tool_approval_resolved"]) {
		pi.on(name, () => { if (owner) setImmediate(refresh); });
	}
	for (const name of ["agent_start", "agent_end", "message_start", "message_update", "message_end",
		"tool_execution_start", "tool_execution_update", "tool_execution_end", "auto_compaction_start", "auto_compaction_end",
		"auto_retry_start", "auto_retry_end", "goal_updated"]) {
		pi.on(name, (event, ctx) => {
			if (!owner || ctx.agent.kind !== "main" || ctx.sessionManager.getSessionId() !== owner.sessionManager.getSessionId()) return;
			let frame = event;
			if (name === "message_update") {
				const { partial, ...assistantMessageEvent } = event.assistantMessageEvent;
				frame = { type: name, assistantMessageEvent };
			} else if (name === "agent_end") frame = { type: name };
			write({ type: "event", frame });
			if (name === "agent_end" || name === "agent_start" || name === "message_end") setImmediate(refresh);
		});
	}
	pi.on("session_shutdown", () => {
		clearInterval(timer);
		socket?.end();
	});
}
