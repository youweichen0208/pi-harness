import { expect, test } from "vitest";
import { activityHistory, visibleAgents } from "../../web/src/activity-history.js";
import { chatToolState } from "../../web/src/chat-tool-state.js";
import { buildTranscript, type Work } from "../../web/src/chat-transcript.js";
import type { PiJob, UiMessage } from "../../server/protocol.js";

const result: UiMessage = { id: "t-r", role: "toolResult", toolCallId: "r", toolName: "bash", content: [] };
test("distinguishes tool lifecycle before the authoritative result", () => {
	expect(chatToolState({ streaming: true, generating: true })).toBe("generating");
	expect(chatToolState({ streaming: true })).toBe("queued");
	expect(chatToolState({ streaming: true, status: { running: true } })).toBe("running");
	expect(chatToolState({ streaming: true, status: { running: false } })).toBe("finished");
	expect(chatToolState({ streaming: false, status: { running: false } })).toBe("unknown");
	expect(chatToolState({ streaming: true, result })).toBe("success");
	expect(chatToolState({ streaming: true, result: { ...result, details: { exitCode: 1 } } })).toBe("failed");
	expect(chatToolState({ streaming: false, result: { ...result, isError: true, details: { skipped: true } } })).toBe("skipped");
	expect(chatToolState({ streaming: false, result: { ...result, isError: true, details: { cancelled: true } } })).toBe("cancelled");
});
test("a late start without a result is interrupted at settlement", () => {
	expect(chatToolState({ streaming: false, status: { running: true } })).toBe("interrupted");
	expect(chatToolState({ streaming: true, abandoned: true })).toBe("skipped");
	expect(chatToolState({ streaming: true, abandoned: true, liveOutput: "start" })).toBe("interrupted");
});
test("background work can outlive a tool call but a stale start never claims success", () => {
	const job: PiJob = { type: "bash", id: "j", status: "running" };
	for (const [streaming, expected] of [[false, "interrupted"], [true, "background"]] as const) {
		expect(chatToolState({ streaming, result: { ...result, jobs: [job] } })).toBe(expected);
	}
	for (const [status, expected] of [["completed", "success"], ["failed", "failed"], ["cancelled", "cancelled"]] as const) {
		const transcript = buildTranscript([
			{ id: "a", role: "assistant", content: [{ type: "toolCall", id: "r", name: "bash" }] },
			{ ...result, jobs: [job] },
			{ id: "d", role: "custom", customType: "async-result", content: [], jobs: [{ ...job, status }] },
		]);
		const jobs = (transcript.parts.get("a")![0] as Work).actions[0].jobs;
		expect(chatToolState({ streaming: false, result, jobs })).toBe(expected);
	}
});

test("a later job with a reused ID cannot overwrite a saved delivery or its agent status", () => {
	const job: PiJob = { id: "Scout", type: "task", status: "running" };
	const agent = { id: "Scout", name: "scout", task: "Check data", status: "running" as const };
	const launch = { ...result, agents: [agent], jobs: [job] };
	const delivery: UiMessage = { id: "d", role: "custom", customType: "async-result", content: [],
		jobs: [{ ...job, agentId: "Scout", status: "completed", durationMs: 89 }] };
	const first = activityHistory([launch, delivery]);
	expect(first.agents).toMatchObject([{ id: "Scout", status: "completed", durationMs: 89 }]);
	const second = activityHistory([launch, delivery, { ...launch, id: "later" }]);
	expect(second.byResult.get(result.id)).toMatchObject([{ status: "completed", delivery: "d" }]);
	expect(second.byResult.get("later")).toMatchObject([{ status: "running" }]);
	expect(second.agents).toMatchObject([{ status: "running" }]);
	expect(job.status).toBe("running");
	expect(agent.status).toBe("running");
});

test("a settled session and the next prompt cannot revive a launch missing its delivery", () => {
	const agent = { id: "Probe", name: "scout", task: "Inspect", status: "running" as const };
	const job: PiJob = { id: "job", type: "task", agentId: "Probe", status: "running" };
	const launch = { ...result, agents: [agent], jobs: [job] };
	const current: UiMessage = { id: "next", role: "user", content: [] };
	for (const history of [activityHistory([launch], false), activityHistory([launch, current], true)]) {
		expect(history.jobs[0].status).toBe("interrupted");
		expect(history.agents[0].status).toBe("interrupted");
	}
	const live = { ...agent, status: "running" as const };
	const ended = { ...agent, status: "completed" as const };
	expect(visibleAgents([live], [agent], true)).toEqual([live]);
	expect(visibleAgents([live], [], false)[0].status).toBe("interrupted");
	expect(visibleAgents([live], [ended], false)).toEqual([ended]);
	const delivery: UiMessage = { id: "late", role: "custom", customType: "async-result", content: [],
		jobs: [{ ...job, status: "cancelled" }] };
	const history = activityHistory([launch, current, delivery], false);
	expect(history.jobs[0].status).toBe("cancelled");
	expect(history.agents[0].status).toBe("cancelled");
	expect(job.status).toBe("running");
});
