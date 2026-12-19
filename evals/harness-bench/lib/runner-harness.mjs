import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startIsolatedHarness } from "../../../tests/lib/isolated-server.mjs";
import { profileEnv } from "../../../tests/lib/pi-profile.mjs";
import { connectWorkbench } from "../../../tests/lib/pi-workbench.mjs";
import { testEnv } from "../../../tests/lib/test-env.mjs";

function pickAskAnswer(question, policy) {
	const haystack = `${question.title || ""} ${question.context || ""}`;
	for (const rule of policy.askAnswers ?? []) {
		try {
			if (new RegExp(rule.match, "i").test(haystack)) return rule.answer;
		} catch {}
	}
	return policy.defaultAskAnswer || "Proceed with the exact prompt specification and minimal idiomatic changes.";
}

function findMatchingOptionIndex(options, answer) {
	if (!Array.isArray(options) || !options.length) return -1;
	const tokens = answer.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3);
	let bestIdx = -1, bestScore = 0;
	for (let i = 0; i < options.length; i++) {
		const lower = String(options[i]).toLowerCase();
		const score = tokens.reduce((sum, tok) => sum + (lower.includes(tok) ? 1 : 0), 0);
		if (score > bestScore) { bestScore = score; bestIdx = i; }
	}
	return bestScore >= 2 ? bestIdx : -1;
}

/**
 * Group B: Production pi-harness server + WS v94 + 3 built-in extensions
 * (plan, subagents, tasks) + deterministic UserSimulator for interactive cards.
 */
export async function runHarnessArm({
	cwd,
	promptText,
	userPolicy,
	planTrigger = "natural", // "natural" | "slash"
	relay,
	modelConfig,
	lightModelEntry,
	thinkingLevel = "medium",
	timeoutMs = 10 * 60 * 1000,
	trace,
	artifactDir,
}) {
	const root = await realpath(await mkdtemp(join(tmpdir(), "pi-bench-harness-")));
	const dataDir = join(root, "data");
	const home = join(root, "home");
	const clientId = randomUUID();

	const providerModels = [modelConfig.entry, ...(lightModelEntry ? [lightModelEntry] : [])];
	const models = {
		providers: {
			eval: {
				api: modelConfig.api,
				baseUrl: relay.baseUrl,
				apiKey: relay.leaseToken,
				models: providerModels,
			},
		},
	};
	const env = testEnv({
		...profileEnv(dataDir, {
			models,
			home,
			settings: {
				defaultProvider: "eval",
				defaultModel: modelConfig.entry.id,
				defaultThinkingLevel: thinkingLevel,
				retry: { enabled: true, maxRetries: 2 },
			},
		}),
		PI_WEB_CWD: cwd,
	});

	if (lightModelEntry) {
		const rolesDir = join(home, ".pi", "agent", "agents");
		mkdirSync(rolesDir, { recursive: true, mode: 0o700 });
		writeFileSync(join(rolesDir, "scout.md"), [
			"---",
			"description: Fast read-only codebase explorer",
			`model: eval/${lightModelEntry.id}`,
			"thinking: low",
			"tools: [read, grep, find, ls]",
			"---",
			"Explore files concisely and report concrete facts with file paths.",
			"",
		].join("\n"), "utf8");
	}

	let server, wire, error, planText;
	const seenToolResults = new Set();
	const seenToolStarts = new Set();
	const seenAgentDiagnostics = new Set();
	const observedSessions = new Set();
	const subagentRecords = new Map();
	const jobRecords = new Map();
	let lastActiveSubagentCount = 0;

	const startedAt = Date.now();
	trace.record("run_start", { arm: "pi-harness", model: modelConfig.entry.id, thinkingLevel, planTrigger });

	const observeSnapshot = state => {
		if (!state) return;
		if (state.sessionFile) observedSessions.add(state.sessionFile);
		for (const msg of state.messages ?? []) {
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

	try {
		server = await startIsolatedHarness({ env });
		wire = await connectWorkbench(server.port, {
			clientId,
			timeout: timeoutMs,
			observe: (_msg, state) => observeSnapshot(state),
			// Full snapshots carry the whole transcript; keeping every frame exhausted the heap on long t3 runs.
			retain: msg => msg.type === "snapshot" || msg.type === "snapshot_delta" ? { type: msg.type, rev: msg.state?.rev } : msg,
		});
		await wire.ready();

		// Ensure requested thinking level is set on the active session
		if (wire.state.thinkingLevel !== thinkingLevel) {
			const reqId = randomUUID();
			wire.send({ type: "set_thinking_level", level: thinkingLevel, requestId: reqId });
			await delay(100);
		}

		trace.record("session_ready", {
			conversationId: wire.id,
			activeTools: wire.state.tools ?? [],
			thinkingLevel: wire.state.thinkingLevel,
		});

		const initialText = planTrigger === "slash" ? `/plan ${promptText}` : promptText;
		const handledForms = new Set();
		const handledReviews = new Set();
		let lastApprovedAt = 0;

		const sendInteraction = async (action, generation) => {
			const requestId = randomUUID();
			const res = await wire.request(
				{ type: "pi_interaction", requestId, conversationId: wire.id, generation, action },
				m => m.type === "pi_interaction_result" && m.requestId === requestId,
				"pi_interaction_result",
			);
			if (!res.ok) throw Error(`pi_interaction failed: ${res.error || "unknown error"}`);
			return res;
		};

		const handleOpenPanel = async () => {
			const plan = wire.state?.plan;
			const panel = plan?.panel;
			if (!panel?.form) return false;
			const formKey = `${panel.form.id}@${panel.revision}`;
			if (handledForms.has(formKey)) return false;
			handledForms.add(formKey);

			const { form } = panel;
			const firstQ = form.questions[0];
			if (form.questions.length === 1 && firstQ?.title === "Switch to read-only Plan mode?") {
				const decision = userPolicy.planProposal === "accept" ? "accept" : "decline";
				const cmd = decision === "accept" ? "option:0" : "option:1";
				trace.record("plan_proposal", { decision, reason: (firstQ.context || "").slice(0, 300) });
				await sendInteraction({ kind: "control", revision: panel.revision, id: `${form.id}/${cmd}` }, plan.generation);
				return true;
			}

			// Regular ask card: answer each question sequentially
			let currentPanel = panel;
			for (let idx = 0; idx < form.questions.length; idx++) {
				const q = form.questions[idx];
				const answer = pickAskAnswer(q, userPolicy);
				const isLast = idx === form.questions.length - 1;
				if (q.options?.length > 0) {
					const matchedIdx = findMatchingOptionIndex(q.options, answer);
					if (matchedIdx >= 0) {
						await sendInteraction({ kind: "control", revision: currentPanel.revision, id: `${form.id}/option:${matchedIdx}` }, plan.generation);
						await wire.wait(() => !wire.state.plan?.panel || wire.state.plan.panel.revision > currentPanel.revision, "ask option revision", 10000);
						currentPanel = wire.state.plan?.panel;
						if (!currentPanel) break;
						const nextCmd = isLast ? "submit" : `step:${idx + 1}`;
						await sendInteraction({ kind: "control", revision: currentPanel.revision, id: `${form.id}/${nextCmd}` }, plan.generation);
					} else {
						// Select "Other…" then submit/step directly with answer text
						await sendInteraction({ kind: "control", revision: currentPanel.revision, id: `${form.id}/option:${q.options.length}` }, plan.generation);
						await wire.wait(() => !wire.state.plan?.panel || wire.state.plan.panel.revision > currentPanel.revision, "ask other revision", 10000);
						currentPanel = wire.state.plan?.panel;
						if (!currentPanel) break;
						const nextCmd = isLast ? "submit" : `step:${idx + 1}`;
						await sendInteraction({ kind: "control", revision: currentPanel.revision, id: `${form.id}/${nextCmd}`, value: answer }, plan.generation);
					}
				} else {
					const nextCmd = isLast ? "submit" : `step:${idx + 1}`;
					await sendInteraction({ kind: "control", revision: currentPanel.revision, id: `${form.id}/${nextCmd}`, value: answer }, plan.generation);
				}
				if (!isLast) {
					await wire.wait(() => wire.state.plan?.panel && wire.state.plan.panel.revision > currentPanel.revision, "ask next step", 10000);
					currentPanel = wire.state.plan.panel;
				}
			}
			trace.record("ask_answered", { count: form.questions.length, titles: form.questions.map(q => q.title.slice(0, 120)) });
			return true;
		};

		const handleOpenReview = async () => {
			const plan = wire.state?.plan;
			const review = plan?.review;
			if (!review || wire.state.isStreaming || wire.state.activity?.pending) return false;
			const reviewKey = `${review.id}@${review.revision}`;
			if (handledReviews.has(reviewKey)) return false;
			handledReviews.add(reviewKey);

			planText = review.text;
			mkdirSync(artifactDir, { recursive: true });
			writeFileSync(join(artifactDir, "plan.md"), planText, "utf8");
			trace.record("plan_submitted", { title: review.title, chars: planText.length, reviewId: review.id, revision: review.revision });

			const action = userPolicy.planApproval || "execute";
			const fromConv = wire.id;
			lastApprovedAt = Date.now();
			await sendInteraction({
				kind: "review",
				action,
				reviewId: review.id,
				revision: review.revision,
				execution: { provider: "eval", modelId: modelConfig.entry.id, thinkingLevel },
			}, plan.generation);
			trace.record("plan_approved", { action, fromConversationId: fromConv, toConversationId: wire.id });
			return true;
		};

		const priorSettledAt = wire.activity?.events?.findLast(e => e.name === "agent_settled")?.at ?? 0;
		await wire.submit(initialText);

		const deadline = Date.now() + timeoutMs;
		let idleSince = 0;
		while (Date.now() < deadline) {
			if (relay.refusal) throw Error(relay.refusal.message);
			if (relay.exhausted) throw Error("Evaluation budget exhausted during pi-harness run");

			// 1. Handle interactive cards first
			if (wire.state?.plan?.panel) {
				idleSince = 0;
				await handleOpenPanel();
				await delay(50);
				continue;
			}
			if (wire.state?.plan?.review && !wire.state.isStreaming && !wire.state.activity?.pending) {
				idleSince = 0;
				await handleOpenReview();
				await delay(100);
				continue;
			}

			// 2. Check completion condition
			const settleFloor = Math.max(priorSettledAt, lastApprovedAt);
			const settledEvents = wire.state?.activity?.events?.filter(e => e.name === "agent_settled" && e.at > settleFloor) ?? [];
			const hasAssistant = (wire.state?.messages ?? []).some(m => m.role === "assistant");
			const runningAgents = (wire.state?.activity?.agents ?? []).some(a => a.status === "running");
			const isSettled = !wire.state?.isStreaming
				&& !wire.state?.activity?.pending
				&& !runningAgents
				&& !wire.state?.plan?.panel
				&& !wire.state?.plan?.review
				&& hasAssistant
				&& settledEvents.length > 0;

			if (isSettled) {
				if (!idleSince) idleSince = Date.now();
				if (Date.now() - idleSince >= 500) break;
			} else {
				idleSince = 0;
			}
			await delay(50);
		}
		if (Date.now() >= deadline) throw Error(`pi-harness timed out after ${timeoutMs}ms`);
		if (wire.state?.errorMessage) throw Error(`pi-harness ended with error: ${wire.state.errorMessage}`);
	} catch (caught) {
		error = caught;
		trace.record("run_error", { message: caught instanceof Error ? caught.message : String(caught) });
	} finally {
		mkdirSync(artifactDir, { recursive: true });
		// Capture the Request Monitor view of the final conversation while the host is still alive.
		if (server && wire?.id) {
			const query = `clientId=${encodeURIComponent(clientId)}&conversationId=${encodeURIComponent(wire.id)}`;
			for (const [route, file] of [["/api/requests", "monitor-snapshot.json"], ["/api/request-export", "monitor-export.json"]]) {
				try {
					const res = await fetch(`http://127.0.0.1:${server.port}${route}?${query}`);
					writeFileSync(join(artifactDir, file), res.ok ? await res.text() : JSON.stringify({ httpStatus: res.status }), "utf8");
				} catch (e) {
					writeFileSync(join(artifactDir, file), JSON.stringify({ error: String(e) }), "utf8");
				}
			}
		}
		try { wire?.close(); } catch {}
		try { await server?.stop(); } catch {}

		// Archive persisted session JSONLs, subagent transcripts, job logs, and host telemetry
		const telemetryDir = join(dataDir, "pi", "telemetry");
		if (existsSync(telemetryDir)) cpSync(telemetryDir, join(artifactDir, "telemetry"), { recursive: true });
		const sessionsOut = join(artifactDir, "sessions");
		mkdirSync(sessionsOut, { recursive: true });
		let sIdx = 0;
		for (const file of observedSessions) {
			if (existsSync(file)) cpSync(file, join(sessionsOut, `session-${++sIdx}.jsonl`));
		}
		const subagentsDir = join(dataDir, "pi", "subagents");
		if (existsSync(subagentsDir)) {
			// Copy only JSONL transcripts (never copy giant retained worktree checkouts into .scratch)
			cpSync(subagentsDir, join(artifactDir, "subagents"), {
				recursive: true,
				filter: src => !src.includes("/worktrees") && !src.includes("\\worktrees"),
			});
		}
		const jobsDir = join(dataDir, "pi", "jobs");
		if (existsSync(jobsDir)) cpSync(jobsDir, join(artifactDir, "jobs"), { recursive: true });

		await rm(root, { recursive: true, force: true, maxRetries: 8 }).catch(() => {});
	}

	const wallMs = Date.now() - startedAt;
	trace.record("run_end", { wallMs, ok: !error });
	return {
		wallMs,
		error,
		subagents: [...subagentRecords.values()],
		jobs: [...jobRecords.values()],
		planText,
	};
}
