import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectWorkbench } from "../../../tests/lib/pi-workbench.mjs";
import { Simulator, messageText, checkBudget } from "./simulator.mjs";

export async function openHarness({ target, relay, trace, boundary = () => {} }) {
	const { model, thinkingLevel } = target;
	const clientId = randomUUID();
	const lastActivity = new Map(), processed = new Map();
	let settled = 0, wire, failure, checking = false;
	const control = await target.startHarness();
	const seenToolResults = new Set();
	const seenToolStarts = new Set();
	const seenAgentDiagnostics = new Set();
	const observedSessions = new Map();
	const subagentRecords = new Map();
	const jobRecords = new Map();
	let lastActiveSubagentCount = 0;


	const observeSnapshot = state => {
		if (!state) return;
		if (state.sessionFile && state.sessionId) observedSessions.set(state.sessionId, state.sessionFile);
		for (const e of state.activity?.events ?? []) {
			if (e.at <= (lastActivity.get(state.sessionId) ?? 0)) continue;
			lastActivity.set(state.sessionId, e.at);
			trace.record(e.name, { at: e.at, sessionId: state.sessionId, detail: e.detail });
			if (e.name === "agent_settled") {
				settled++;
				boundary(e.name);
			}
		}
		const messages = state.messages ?? [];
		const previous = processed.get(state.sessionId);
		const start = previous && messages[previous.size - 1] === previous.last ? previous.size : 0;
		processed.set(state.sessionId, { size: messages.length, last: messages.at(-1) });
		for (const msg of messages.slice(start)) {
			if (msg.role === "assistant" && Array.isArray(msg.content)) {
				for (const block of msg.content) {
					if (block.type === "toolCall" && block.id && !seenToolStarts.has(block.id)) {
						seenToolStarts.add(block.id);
						trace.record("tool_start", { toolCallId: block.id, toolName: block.name, conversationId: state.conversationId });
					}
				}
			}
			if (msg.role === "toolResult" && msg.toolCallId && !seenToolResults.has(msg.toolCallId)) {
				seenToolResults.add(msg.toolCallId);
				const text = (msg.content ?? []).filter(b => b.type === "text").map(b => b.text).join("\n");
				trace.record("tool_end", {
					toolCallId: msg.toolCallId,
					toolName: msg.toolName,
					isError: !!msg.isError,
					conversationId: state.conversationId,
					detail: msg.isError ? text.slice(0, 300) : undefined,
				});
			}
		}
		const agents = state.activity?.agents ?? [];
		let runningAgents = 0;
		for (const a of agents) {
			if (a.status === "running") runningAgents++;
			const prev = subagentRecords.get(a.id);
			if (!prev || prev.status !== a.status) {
				subagentRecords.set(a.id, a);
				trace.record("subagent_status", { id: a.id, title: a.title, status: a.status, durationMs: a.durationMs, error: a.error });
			}
		}
		if (runningAgents !== lastActiveSubagentCount) {
			lastActiveSubagentCount = runningAgents;
			trace.record("subagent_active_count", { count: runningAgents });
		}
		for (const ev of state.activity?.agentEvents ?? []) {
			const key = `${ev.id}:${ev.at}:${ev.name}`;
			if (ev.name === "diagnostic" && !seenAgentDiagnostics.has(key)) {
				seenAgentDiagnostics.add(key);
				if (ev.detail?.includes("branch ") || ev.detail?.includes("worktree")) {
					trace.record("worktree_diagnostic", { id: ev.id, detail: ev.detail });
				}
			}
		}
		for (const job of state.activity?.jobs ?? []) {
			const prev = jobRecords.get(job.id);
			if (!prev || prev.status !== job.status) {
				jobRecords.set(job.id, job);
				trace.record("job_status", { id: job.id, label: job.label, status: job.status, exitCode: job.exitCode, durationMs: job.durationMs });
			}
		}
	};
	const stopWatch = target.watch(event => {
		if (event.type === "archive_error") { failure = Error(event.error); return; }
		trace.record(event.type, event);
		if (event.type === "turn_end") boundary(event.type);
	});
	try {
		wire = await connectWorkbench(control.port, {
			socketPath: control.socketPath, clientId, timeout: 30000,
			check() {
				if (failure) throw failure;
				if (checking) checkBudget(relay);
			},
			observe(msg, state) {
				if (msg.type !== "snapshot" && msg.type !== "snapshot_delta") return;
				try { observeSnapshot(state); } catch (error) { failure = error; }
			},
			retain: msg => ["snapshot", "snapshot_delta"].includes(msg.type) ? { type: msg.type, rev: msg.state?.rev } : msg,
		});
		await wire.ready(model);
		if (wire.state.thinkingLevel !== thinkingLevel) throw Error("Unexpected Harness thinking level " + wire.state.thinkingLevel);
		trace.record("session_ready", { conversationId: wire.id, sessionId: wire.state.sessionId, model, thinkingLevel });
	} catch (error) { stopWatch(); wire?.close(); throw error; }

	async function interact(action, generation) {
		const requestId = randomUUID();
		const reply = await wire.request({ type: "pi_interaction", requestId, conversationId: wire.id, generation, action },
			m => m.type === "pi_interaction_result" && m.requestId === requestId);
		if (!reply.ok) throw Error("Failed Pi interaction " + reply.error);
	}
	async function respond(panel, plan, simulator, decision) {
		const { form } = panel;
		const select = async (command, value, more) => {
			const revision = wire.state.plan.panel.revision;
			await interact({ kind: "control", revision, id: form.id + "/" + command, value }, plan.generation);
			if (more) await wire.wait(() => wire.state.plan?.panel?.revision > revision, "question revision");
		};
		if (form.questions.length === 1 && form.questions[0].title === "Switch to read-only Plan mode?" &&
			[...wire.messages].reverse().find(m => m.role === "assistant")?.content.some(b => b.name === "request_plan_mode")) {
			const finish = relay.clock.begin("approval");
			try {
				trace.record("plan_proposal", { decision });
				await select(decision === "accept" ? "option:0" : "option:1");
			} finally { finish(); }
			return;
		}
		const action = simulator.ask();
		if (action.abort) return action;
		for (const [i, q] of form.questions.entries()) {
			if (q.options?.length) await select("option:" + q.options.length, undefined, true);
			const next = i + 1 < form.questions.length;
			await select(next ? "step:" + (i + 1) : "submit", action.text, next);
		}
		trace.record("ask_answered", { count: form.questions.length, number: simulator.used });
	}
	async function monitor(out) {
		mkdirSync(out, { recursive: true });
		const query = new URLSearchParams({ clientId, conversationId: wire.id });
		for (const [route, file] of [["requests", "monitor-snapshot.json"], ["request-export", "monitor-export.json"]]) {
			try { writeFileSync(join(out, file), await control.read("/api/" + route + "?" + query)); }
			catch (error) { trace.record("monitor_error", { route, message: error.message }); }
		}
	}
	async function archive(out) {
		if (!out) return;
		await monitor(out);
		for (const [id, file] of observedSessions) {
			if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error("Invalid session id");
			const dest = join(out, "sessions", id + ".jsonl");
			if (await target.saveFile(file, dest) && id === wire.state.sessionId) copyFileSync(dest, join(out, "session.jsonl"));
		}
		await target.archive(out);
	}
	async function abort() {
		checking = false;
		relay.pause();
		const before = settled;
		wire.send({ type: "abort" });
		await wire.wait(() => settled > before && !wire.state.isStreaming && !wire.state.plan?.panel, "abort settlement", 10000);
	}
	return {
		archive,
		async cancelJobs() {
			const jobs = wire.activity?.jobs?.filter(j => j.status === "running") ?? [];
			for (const job of jobs) wire.send({ type: "job_cancel", conversationId: wire.id, id: job.id });
			if (jobs.length) await wire.wait(() => !wire.activity?.jobs?.some(j => j.status === "running"), "background cleanup", 10000);
		},
		async stage(options) {
			({ trace, boundary = () => {} } = options);
			const { prompt, artifactDir, planTrigger, decision = "accept", approval = "execute" } = options;
			const priorAgents = new Set(subagentRecords.keys()), priorJobs = new Set(jobRecords.keys());
			const simulator = new Simulator();
			let planText;
			const finished = end => ({ end, interactions: simulator.used, planText,
				subagents: [...subagentRecords.values()].filter(a => !priorAgents.has(a.id)),
				jobs: [...jobRecords.values()].filter(j => !priorJobs.has(j.id)) });
			try {
				checking = true;
				let next = planTrigger === "slash" ? "/plan " + prompt : prompt;
				let before = settled, offset = wire.messages.length;
				const forms = new Set(), reviews = new Set();
				for (;;) {
					if (next) {
						before = settled;
						offset = wire.messages.length;
						const request = await wire.submit(next);
						const receipt = wire.events.findLast(e => e.type === "prompt_result" && e.requestId === request.requestId);
						const handled = receipt?.commandExecuted && !next.startsWith("/plan ");
						trace.record("disposition", { disposition: handled ? "handled" : "started" });
						if (handled) return finished("handled");
						next = undefined;
					}
					await wire.wait(() => {
						const { plan, isStreaming, activity } = wire.state;
						return plan?.panel?.form && !forms.has(plan.panel.form.id) ||
							!isStreaming && !activity?.pending && (plan?.review && !reviews.has(plan.review.id) ||
								!plan?.panel && !plan?.review && !activity?.agents?.some(a => a.status === "running") && settled > before);
					}, "agent_settled or interactive card", Number.MAX_SAFE_INTEGER);
					const plan = wire.state.plan, panel = plan?.panel, review = plan?.review;
					if (panel?.form) {
						forms.add(panel.form.id);
						const result = await respond(panel, plan, simulator, decision);
						if (result?.abort) {
							trace.record("ask_aborted", { number: simulator.used + 1 });
							await abort();
							return finished(result.end);
						}
						continue;
					}
					if (review) {
						const done = relay.clock.begin("approval");
						try {
							reviews.add(review.id);
							planText = review.text;
							const from = wire.state.sessionId;
							trace.record("plan_submitted", { reviewId: review.id, revision: review.revision, chars: planText.length });
							if (artifactDir) {
								writeFileSync(join(artifactDir, "plan.md"), planText);
								await monitor(join(artifactDir, "planning-" + reviews.size));
							}
							before = settled;
							offset = approval === "execute" ? 0 : wire.messages.length;
							await interact({ kind: "review", action: approval, reviewId: review.id, revision: review.revision,
								execution: { provider: "eval", modelId: model, thinkingLevel } }, plan.generation);
							if (approval === "execute") await wire.wait(() => wire.state.sessionId && wire.state.sessionId !== from, "Fresh Context");
							trace.record("plan_approved", { action: approval, from, to: wire.state.sessionId });
						} finally { done(); }
						continue;
					}
					const messages = wire.messages.slice(offset);
					const assistant = messages.findLast(m => m.role === "assistant");
					if (wire.state.errorMessage || assistant?.stopReason === "error") throw Error(wire.state.errorMessage || assistant.errorMessage || "Harness provider error");
					const action = simulator.settle(messageText(assistant), messages.some(m => m.role === "toolResult"));
					if (action.end) return finished(action.end);
					trace.record("interaction", { kind: action.kind, number: simulator.used });
					next = action.text;
				}
			} catch (error) {
				if (wire.state.isStreaming || wire.state.plan?.panel || wire.activity?.pending) await abort().catch(() => {});
				throw error;
			} finally { checking = false; }
		},
		async close(out) {
			try { await archive(out); } finally { stopWatch(); wire.close(); }
		},
	};
}
