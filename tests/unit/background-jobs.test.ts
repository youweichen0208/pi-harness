import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { projectMessage } from "../../server/pi/presentation.js";
import type { PiAgent, PiJob, UiMessage } from "../../server/protocol.js";
import { activityHistory, jobTitle } from "../../web/src/activity-history.js";

const task = (id: string): PiJob => ({ id, type: "task", status: "running" });
const child = (id: string, status: PiAgent["status"] = "running", parent = "launch"): PiAgent =>
	({ id, name: "scout", status, task: "Review the code", parentToolCallId: parent });
const start = (ids: string[], call = "launch"): UiMessage => ({
	id: "result-" + call, role: "toolResult", toolName: "task", toolCallId: call, content: [],
	jobs: ids.map(task), agents: ids.map(id => child(id, "running", call)),
});
// Pi emits one scoped bash_task summary per result. Never infer a job
// from markup in an untrusted tool's stdout.
const observe = (jobs: unknown[], call = "w", toolName = "task_wait") => projectMessage({
	role: "toolResult", toolName, toolCallId: call, content: [{ type: "text", text: "Results" }],
	details: { jobs },
}, 1)!;

test("polls update only the matching launch and never duplicate a task card", () => {
	const rows = ["Server", "Web", "Desktop", "Tests"].map(label =>
		({ id: randomUUID(), label, type: "bash_task", status: "running" }));
	const launches = rows.map((row, i) => ({ ...observe([row], "start" + i, "bash_task"), id: "s" + i }));
	const reports = rows.map((row, i) => ({ ...observe([{ ...row, status: "completed", durationMs: 1010 + i }]), id: "w" + i }));
	const { jobs, byResult } = activityHistory([...launches, ...reports, observe([rows[0]])], false);
	expect(jobs.map(jobTitle)).toEqual(rows.map(r => r.label).reverse());
	expect(jobs.map(job => [job.status, job.durationMs])).toEqual([1013,1012,1011,1010].map(n => ["completed", n]));
	for (const message of launches) {
		expect(byResult.get(message.id)).toHaveLength(1);
		expect(message.jobs?.[0].status).toBe("running");
	}
	expect(byResult.get(reports[0].id)).toEqual([]);
});

test("job metadata is bounded and contains no raw results, model or widget data", () => {
	const row = { id: randomUUID(), status: "failed", type: "bash_task", label: "A", exitCode: 1, widget: { title: "private" }, resultText: "private", requests: 3 };
	const report = observe(Array(125).fill(row));
	expect(report.jobs).toEqual([{ id: row.id, type: row.type, label: row.label, status: "failed", exitCode: 1, truncated: false }]);
	for (const invalid of [null, { ...row, id: "" }, { ...row, status: "invalid" }, { ...row, type: "task" }]) {
		expect(observe([invalid]).jobs).toBeUndefined();
	}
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
});

test("titles distinguish native task IDs even if a batch shares one intent", () => {
	expect(jobTitle({ ...task("WebScout"), label: "Check all modules" })).toBe("WebScout");
	expect(jobTitle({ ...task("j-07"), agentId: "WebScout" })).toBe("WebScout");
	expect(jobTitle({ ...task("j-07"), type: "bash", label: "Run tests" })).toBe("Run tests");
	expect(jobTitle({ ...task("j-07"), type: "bash" })).toBe("j-07");
});
