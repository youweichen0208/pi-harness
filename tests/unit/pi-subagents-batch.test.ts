import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ queue: [] as unknown[] }));
vi.mock("@earendil-works/pi-coding-agent", async importOriginal => ({
	...await importOriginal<typeof import("@earendil-works/pi-coding-agent")>(),
	createAgentSessionRuntime: vi.fn(async () => sdk.queue.shift()),
}));
import { Subagents } from "../../server/pi/extensions/subagents.js";

const readOnly = ["read", "grep", "find", "ls"];
type Entry = { title?: string; status: string };
type Task = { execute: (id: string, args: unknown, signal: undefined, update: undefined, ctx: unknown) => Promise<{ content: { text: string }[]; details: { agents: Entry[] } }> };

function fakeRuntime(text: string, dispose: () => Promise<void> = async () => {}) {
	const session = {
		isStreaming: false,
		messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text }] }],
		sessionManager: { getEntries: () => [] },
		bindExtensions: vi.fn(async () => {}),
		getAllTools: () => readOnly.map(name => ({ name })),
		getActiveToolNames: () => readOnly,
		subscribe: vi.fn(() => () => {}),
		prompt: vi.fn(async () => {}),
		abort: vi.fn(async () => {}), abortRetry: vi.fn(), abortCompaction: vi.fn(), abortBash: vi.fn(),
	};
	return { session, takeUnreportedDiagnostics: () => [], setRebindSession: vi.fn(), dispose: vi.fn(dispose) };
}

let dataDir = "";
beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), "pi-subagents-batch-")); });
afterEach(() => { sdk.queue.length = 0; rmSync(dataDir, { recursive: true, force: true }); });

function harness() {
	const subagents = new Subagents({ agentDir: join(dataDir, "agent"), dataDir, modelRuntime: {} as never, changed: vi.fn(), canLaunch: () => true });
	const appendEntry = vi.fn<(type: string, entry: Entry) => void>();
	let task: Task | undefined;
	subagents.factory({ on: vi.fn(), registerTool: (tool: unknown) => { task = tool as Task; }, appendEntry, appendUsage: vi.fn() } as never);
	const ctx = { model: { provider: "test", id: "model" }, thinkingLevel: "off", cwd: dataDir, sessionManager: { getSessionId: () => "parent" } };
	const run = (...names: string[]) => task!.execute("call", { tasks: names.map(name => ({ name, task: "work" })) }, undefined, undefined, ctx);
	return { subagents, appendEntry, run };
}
const summaries = (result: Awaited<ReturnType<ReturnType<typeof harness>["run"]>>) =>
	JSON.parse(result.content[0].text) as { name: string; status: string; summary: string }[];

it("returns every sibling result when one child fails to record its outcome", async () => {
	const { appendEntry, run } = harness();
	sdk.queue.push(fakeRuntime("A done"), fakeRuntime("B done"));
	appendEntry.mockImplementation((_type, entry) => {
		if (entry.title === "A" && entry.status !== "running") throw Error("index write failed");
	});
	const result = await run("A", "B");
	expect(summaries(result)).toMatchObject([
		{ name: "A", status: "failed", summary: "index write failed" },
		{ name: "B", status: "completed", summary: "B done" },
	]);
	expect(result.details.agents.map(agent => agent.status)).toEqual(["failed", "completed"]);
});

it("keeps a finished result when disposing its session fails", async () => {
	const { run } = harness();
	sdk.queue.push(fakeRuntime("A done", async () => { throw Error("write-back failed"); }), fakeRuntime("B done"));
	expect(summaries(await run("A", "B"))).toMatchObject([
		{ name: "A", status: "completed", summary: "A done" },
		{ name: "B", status: "completed", summary: "B done" },
	]);
});

it("cancels children that already started when a later one cannot be registered", async () => {
	const { subagents, appendEntry, run } = harness();
	const first = fakeRuntime("A done");
	sdk.queue.push(first, fakeRuntime("B done"));
	appendEntry.mockImplementation((_type, entry) => {
		if (entry.title === "B") throw Error("index unavailable");
	});
	await expect(run("A", "B")).rejects.toThrow("index unavailable");
	expect(subagents.running).toBe(0);
	expect(first.dispose).toHaveBeenCalledOnce();
	await new Promise(resolve => setTimeout(resolve, 0));
	expect(first.session.prompt).not.toHaveBeenCalled();
});
