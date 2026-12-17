import { expect, test } from "vitest";
import { projectMessage } from "../../server/omp/presentation.js";
import type { OmpAgent, OmpJob, UiMessage } from "../../server/protocol.js";
import { activityHistory, jobTitle } from "../../web/src/activity-history.js";

const task = (id: string): OmpJob => ({ id, type: "task", status: "running" });
const child = (id: string, status = "pending", parent = "launch"): OmpAgent =>
	({ id, name: "scout", status, task: "Review the code", parentToolCallId: parent });
const start = (ids: string[], call = "launch"): UiMessage => ({
	id: "result-" + call, role: "toolResult", toolName: "task", toolCallId: call, content: [],
	jobs: ids.map(task), agents: ids.map(id => child(id, "pending", call)),
});
const wait = (jobs: unknown[], call = "w") => projectMessage({
	role: "toolResult", toolName: "wait", toolCallId: call, content: [{ type: "text", text: "Results" }],
	details: { op: "wait", jobs },
}, 1)!;

test("wait reports supply per-job outcomes without new launches or duplicate tool cards", () => {
	const ids = ["ServerScout", "WebScout", "DesktopReleaseScout", "TestQualityScout"];
	const launch = start(ids);
	const observations = ids.map((id, i) => wait([
		{ id, label: id, type: "task", status: "completed", durationMs: 1010 + i },
		{ id: "ServerScout-2", type: "task", status: "completed", label: "ServerScout", durationMs: 62 },
	], "w" + i));
	const { jobs, agents, byResult } = activityHistory([launch, ...observations], false, [
		{ ...child("ServerScout", "completed"), durationMs: 62 },
	]);
	expect(jobs.map(jobTitle)).toEqual([...ids].reverse());
	expect(jobs.map(job => [job.status, job.durationMs])).toEqual([1013,1012,1011,1010].map(n => ["completed", n]));
	expect(agents.every(a => a.status === "completed")).toBe(true);
	expect(byResult.get(launch.id)).toHaveLength(4);
	expect(byResult.get(observations[0].id)).toEqual([]);
	expect(launch.jobs?.every(job => job.status === "running")).toBe(true);
});

test("wait metadata is bounded and contains no raw job results, model or widget data", () => {
	const row = { id: "A", status: "failed", type: "task", exitCode: 1, widget: { title: "private" }, resultText: "private", requests: 3 };
	const report = wait([null, row, { ...row, id: "", label: "No id" }, { ...row, status: "invalid" }]);
	expect(report.jobs).toEqual([{ id: "A", type: "task", status: "failed", exitCode: 1 }]);
	expect(wait(Array.from({ length: 125 }, (_, i) => ({ ...row, id: String(i) }))).jobs).toHaveLength(100);
	expect(activityHistory([report], false).jobs).toHaveLength(0);
});

test("older snapshots can use the matching child, never a different launch or a real interrupted result", () => {
	const launch = start(["Probe"]);
	const saved = { ...child("Probe", "completed"), durationMs: 42 };
	expect(activityHistory([launch], false, [saved]).jobs[0]).toMatchObject({ status: "completed", durationMs: 42 });
	expect(activityHistory([launch], false, [{ ...saved, parentToolCallId: undefined }]).jobs[0].status).toBe("completed");
	expect(activityHistory([launch], false, [child("Probe", "completed", "other")]).jobs[0].status).toBe("interrupted");
	const next = start(["Probe"], "again");
	const both = activityHistory([launch, next], false, [child("Probe", "failed", "again")]);
	expect(both.jobs.map(j => j.status)).toEqual(["failed", "interrupted"]);
	expect(activityHistory([launch, next], false, [{ ...saved, parentToolCallId: undefined }]).jobs.map(j => j.status))
		.toEqual(["interrupted", "interrupted"]);
	const terminal = wait([{ id: "Probe", type: "task", status: "cancelled" }]);
	const poll = wait([task("Probe")]);
	expect(activityHistory([launch, terminal, poll], false, [saved]).jobs[0].status).toBe("cancelled");
	const delivery: UiMessage = { role: "custom", id: "d", customType: "async-result", content: [],
		jobs: [{ ...task("Probe"), status: "interrupted" }] };
	expect(activityHistory([launch, delivery, terminal], false, [saved]).jobs[0]).toMatchObject({ status: "interrupted", delivery: "d" });
});

test("titles distinguish native task IDs even if a batch shares one intent", () => {
	expect(jobTitle({ ...task("WebScout"), label: "Check all modules" })).toBe("WebScout");
	expect(jobTitle({ ...task("j-07"), agentId: "WebScout" })).toBe("WebScout");
	expect(jobTitle({ ...task("j-07"), type: "bash", label: "Run tests" })).toBe("Run tests");
	expect(jobTitle({ ...task("j-07"), type: "bash" })).toBe("j-07");
});

test("a legacy single wait result keeps the original time when an agent later retries", () => {
	const launch = start(["ServerScout"]);
	const legacy = (id: string, tagId: string, prefix = ""): UiMessage => ({
		id: "wait", role: "toolResult", toolName: "wait", toolCallId: "w",
		content: [{ type: "text", text: prefix + "## Completed (1)\n\n### " + id + " [task] — completed\nLabel: ServerScout\nDelivery: wait\n```\n"
			+ '<task-result id="' + tagId + '" agent="scout" status="completed" model="test" duration="8m52s">\n<output>Done</output>\n</task-result>' }],
	});
	const report = legacy("ServerScout", "ServerScout");
	const retry = { ...child("ServerScout", "completed"), durationMs: 62000 };
	expect(activityHistory([launch, report], false, [retry]).jobs[0]).toMatchObject({ status: "completed", durationMs: 532000, report: "wait" });
	for (const ignored of [legacy("ServerScout-2", "ServerScout-2"), legacy("ServerScout", "other"),
		legacy("ServerScout", "ServerScout", "Example\n"), { ...report, isError: true }, { ...report, toolName: "bash" }]) {
		expect(activityHistory([launch, ignored], false).jobs[0].status).toBe("interrupted");
	}
	const explicit = { ...report, jobs: [{ ...task("ServerScout"), status: "failed" as const }] };
	expect(activityHistory([launch, explicit], false, [retry]).jobs[0].status).toBe("failed");
});
