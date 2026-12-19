import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type CustomTool = { name: string; execute: (id: string, args: unknown) => Promise<unknown> };
type Launch = {
	model?: { provider: string; id: string }; thinkingLevel?: string; tools: string[]; customTools?: CustomTool[];
	services: { options: { cwd: string; resourceLoaderOptions: Record<string, unknown> } };
};
const sdk = vi.hoisted(() => ({
	launches: [] as unknown[], runtimes: 0, runtimeCwds: [] as string[], prompts: [] as string[],
	onPrompt: undefined as undefined | ((cwd: string, input: string) => unknown), launchError: undefined as undefined | Error,
}));
// Lets a test make provisioning fail at the Nth worktree, or react right after one was created.
const provisioning = vi.hoisted(() => ({ calls: 0, failAt: 0, after: undefined as undefined | ((tree: { path: string }) => unknown) }));
vi.mock("@earendil-works/pi-coding-agent", async importOriginal => ({
	...await importOriginal<typeof import("@earendil-works/pi-coding-agent")>(),
	createAgentSessionServices: vi.fn(async (options: unknown) => ({ options })),
	createAgentSessionFromServices: vi.fn(async (options: { tools: string[]; services: { options: { cwd: string } } }) => {
		sdk.launches.push(options);
		const session = {
			isStreaming: false,
			messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] }],
			sessionManager: { getEntries: () => [] },
			bindExtensions: async () => {},
			getAllTools: () => options.tools.map(name => ({ name })),
			getActiveToolNames: () => options.tools,
			subscribe: () => () => {},
			prompt: async (input: string) => { sdk.prompts.push(input); await sdk.onPrompt?.(options.services.options.cwd, input); },
			abort: async () => {}, abortRetry: () => {}, abortCompaction: () => {}, abortBash: () => {},
		};
		return { session };
	}),
	createAgentSessionRuntime: vi.fn(async (factory: (arg: unknown) => Promise<{ session: unknown }>, options: { cwd: string }) => {
		if (sdk.launchError) throw sdk.launchError;
		sdk.runtimes++;
		sdk.runtimeCwds.push(options.cwd);
		const made = await factory({ sessionManager: {}, sessionStartEvent: undefined });
		return { session: made.session, takeUnreportedDiagnostics: () => [], setRebindSession: () => {}, dispose: async () => {} };
	}),
}));
vi.mock("../../server/pi/diagnostics.js", async importOriginal => ({
	...await importOriginal<typeof import("../../server/pi/diagnostics.js")>(),
	collectRuntimeDiagnostics: () => [],
}));
vi.mock("../../server/pi/extensions/agent-worktree.js", async importOriginal => {
	const real = await importOriginal<typeof import("../../server/pi/extensions/agent-worktree.js")>();
	return {
		...real,
		create: vi.fn(async (...args: Parameters<typeof real.create>) => {
			if (++provisioning.calls === provisioning.failAt) throw Error("worktree provisioning failed");
			const tree = await real.create(...args);
			await provisioning.after?.(tree);
			return tree;
		}),
	};
});
import { worktreeArea } from "../../server/pi/extensions/agent-history.js";
import { create, inspect } from "../../server/pi/extensions/agent-worktree.js";
import { Subagents } from "../../server/pi/extensions/subagents.js";

type Worktree = { changed: boolean; path?: string; branch?: string; base?: string; files?: string[]; fileCount?: number; parentDirty?: boolean; note?: string };
type Result = { id: string; name: string; status: string; summary: string; model?: string; role?: string; worktree?: Worktree };
type Tool = { execute: (id: string, args: unknown, signal: undefined, update: undefined, ctx: unknown) => Promise<{ content: { text: string }[] }> };
const override = (launch: Launch) => launch.services.options.resourceLoaderOptions.appendSystemPromptOverride as ((base: string[]) => string[]) | undefined;
const roleFile = (file: string, text: string, where: "user" | "project" = "user") => {
	const dir = where === "user" ? join(dataDir, "agent", "agents") : join(dataDir, ".pi", "agents");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, file), text);
};
const parent = { provider: "test", id: "main" };
const light = { provider: "test", id: "light" };
const other = { provider: "lab", id: "other" };

let dataDir = "";
const environment = { ...process.env };
beforeEach(() => {
	dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), "pi-subagents-launch-")));
	// Real git runs in these tests, so keep the developer's own git configuration and environment out of them.
	for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
	process.env.GIT_CONFIG_GLOBAL = devNull;
	process.env.GIT_CONFIG_NOSYSTEM = "1";
});
afterEach(() => {
	sdk.launches.length = 0; sdk.runtimes = 0; sdk.runtimeCwds.length = 0; sdk.prompts.length = 0; sdk.onPrompt = undefined; sdk.launchError = undefined;
	Object.assign(provisioning, { calls: 0, failAt: 0, after: undefined });
	for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
	Object.assign(process.env, environment);
	rmSync(dataDir, { recursive: true, force: true });
});

function attach(subagents: Subagents, trusted: boolean, cwd = dataDir) {
	const appendEntry = vi.fn<(type: string, entry: { title?: string }) => void>();
	const registered: (Tool & { description: string })[] = [];
	const handlers: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
	subagents.factory({
		on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => { handlers[name] = handler; },
		registerTool: (tool: unknown) => { registered.push(tool as Tool & { description: string }); },
		appendEntry, appendUsage: vi.fn(),
	} as never);
	const ctx = { model: parent, thinkingLevel: "medium", cwd, sessionManager: { getSessionId: () => "parent", getBranch: () => [] }, isProjectTrusted: () => trusted };
	const run = async (args: Record<string, unknown>) => JSON.parse((await registered.at(-1)!.execute("call", args, undefined, undefined, ctx)).content[0].text) as Result[];
	return { run, registered, appendEntry, start: () => handlers.session_start({}, ctx) };
}

function harness(getAvailable = vi.fn(async () => [parent, light, other]), trusted = true, cwd = dataDir, canLaunch = () => true) {
	const subagents = new Subagents({ agentDir: join(dataDir, "agent"), dataDir, modelRuntime: { getAvailable } as never, changed: vi.fn(), canLaunch });
	return { getAvailable, subagents, nextSession: () => attach(subagents, trusted, cwd), ...attach(subagents, trusted, cwd) };
}
const launches = () => sdk.launches as Launch[];

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
function makeRepo() {
	const root = join(dataDir, "repo");
	mkdirSync(join(root, "src"), { recursive: true });
	git(root, "init", "-q");
	writeFileSync(join(root, "README.md"), "hello\n");
	writeFileSync(join(root, "src", "app.ts"), "export {}\n");
	git(root, "add", "-A");
	git(root, "commit", "-q", "-m", "init");
	return root;
}
const trees = (root: string) => git(root, "worktree", "list", "--porcelain").split("\n\n").filter(Boolean);
const area = () => join(realpathSync.native(dataDir), "pi", "subagents", "parent", "worktrees");

it("keeps the parent's model and thinking level, without touching the model catalogue, by default", async () => {
	const { run, getAvailable } = harness();
	const [result] = await run({ tasks: [{ name: "A", task: "work" }] });
	expect(result.model).toBeUndefined();
	expect(launches()[0]).toMatchObject({ model: parent, thinkingLevel: "medium", tools: ["read", "grep", "find", "ls"] });
	expect(getAvailable).not.toHaveBeenCalled();
});

it("runs one assignment on its own model and thinking level and reports the canonical model", async () => {
	const { run } = harness();
	const results = await run({ tasks: [{ name: "Scout", task: "look", model: "light", thinking: "low" }, { name: "Plain", task: "work" }] });
	expect(results.map(r => r.model)).toEqual(["test/light", undefined]);
	expect(launches().map(l => [l.model, l.thinkingLevel])).toEqual([[light, "low"], [parent, "medium"]]);
});

it("applies the batch-wide model as a default that each assignment may override", async () => {
	const { run } = harness();
	const results = await run({ model: "lab/other", thinking: "high", tasks: [
		{ name: "A", task: "a" }, { name: "B", task: "b", model: "test/light", thinking: "off" },
	] });
	expect(results.map(r => r.model)).toEqual(["lab/other", "test/light"]);
	expect(launches().map(l => [l.model, l.thinkingLevel])).toEqual([[other, "high"], [light, "off"]]);
});

it("rejects an unavailable model before any child is created", async () => {
	const { run, subagents } = harness();
	await expect(run({ tasks: [{ name: "A", task: "a" }, { name: "B", task: "b", model: "test/missing" }] }))
		.rejects.toThrow(/Unknown or unavailable model "test\/missing"\. Available models: test\/main, test\/light, lab\/other/);
	expect(sdk.runtimes).toBe(0);
	expect(subagents.running).toBe(0);
	expect(subagents.view().agents).toEqual([]);
});

it("does not let concurrent launches exceed four children while models are being resolved", async () => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const { run, subagents } = harness(vi.fn(async () => { await gate; return [parent, light]; }));
	const batch = (prefix: string) => ({ model: "test/light", tasks: [1, 2, 3].map(i => ({ name: prefix + i, task: "work" })) });
	const first = run(batch("a")), second = run(batch("b"));
	const rejected = expect(second).rejects.toThrow("At most four concurrent subagents");
	release();
	await Promise.allSettled([first, second]);
	await rejected;
	expect(await first).toHaveLength(3);
	expect(subagents.view().agents).toHaveLength(3);
	expect(sdk.runtimes).toBe(3);
});

it("applies a role: its prompt is appended, its model and thinking are the defaults, and its tools can only narrow", async () => {
	roleFile("scout.md", "---\ndescription: Explores\nmodel: light\nthinking: low\ntools: [read, grep, bash, write]\n---\nExplore only.\n");
	const { run } = harness();
	const [result] = await run({ tasks: [{ name: "A", task: "look", agent: "scout" }] });
	expect(result).toMatchObject({ model: "test/light", role: "scout" });
	const [launch] = launches();
	expect([launch.model, launch.thinkingLevel, launch.tools]).toEqual([light, "low", ["read", "grep"]]);
	expect(override(launch)!(["base"])).toEqual(["base", expect.stringContaining("Explore only.")]);
	expect(override(launch)!([])[0]).toContain("scout");
});

it("lets explicit parameters beat a role's defaults while the parent still grants the tools", async () => {
	roleFile("writer.md", "---\ndescription: Edits\nmodel: test/light\nthinking: low\ntools: [read, edit, write]\n---\nEdit carefully.\n");
	const { run } = harness();
	await run({ tasks: [
		{ name: "A", task: "a", agent: "writer", model: "lab/other", thinking: "high", tools: ["read", "edit", "write", "bash"] },
		{ name: "B", task: "b", agent: "writer" },
	] });
	await run({ model: "lab/other", thinking: "xhigh", tasks: [{ name: "C", task: "c", agent: "writer", tools: ["edit"] }] });
	expect(launches().map(l => [l.model, l.thinkingLevel, l.tools])).toEqual([
		[other, "high", ["read", "edit", "write"]],
		[light, "low", ["read"]],
		[other, "xhigh", ["edit"]],
	]);
});

it("lets a model-only role change the model without touching the system prompt", async () => {
	roleFile("light.md", "---\ndescription: Cheap explorer\nmodel: test/light\n---\n");
	const { run } = harness();
	await run({ tasks: [{ name: "A", task: "a", agent: "light" }] });
	expect(launches()[0].model).toBe(light);
	expect(override(launches()[0])).toBeUndefined();
});

it("keeps an unknown agent as a display label and changes nothing about the child", async () => {
	const { run, getAvailable } = harness();
	const [result] = await run({ tasks: [{ name: "A", task: "a", agent: "Researcher" }] });
	expect(result.role).toBeUndefined();
	expect(launches()[0]).toMatchObject({ model: parent, thinkingLevel: "medium", tools: ["read", "grep", "find", "ls"] });
	expect(override(launches()[0])).toBeUndefined();
	expect(getAvailable).not.toHaveBeenCalled();
});

it.each<[string, string, RegExp]>([
	["an invalid role file", "no frontmatter at all", /Role "broken" is invalid: broken\.md: description is required/],
	["an unavailable role model", "---\ndescription: x\nmodel: lab/gone\n---\n", /Role "broken": Unknown or unavailable model "lab\/gone"/],
	["a role none of whose tools were granted", "---\ndescription: x\ntools: [write]\n---\n", /Role "broken" only allows write, none of which were granted \(read, grep, find, ls\)/],
])("rejects %s before any child starts", async (_label, text, message) => {
	roleFile("broken.md", text);
	const { run, subagents } = harness();
	await expect(run({ tasks: [{ name: "Fine", task: "a" }, { name: "Bad", task: "b", agent: "broken" }] })).rejects.toThrow(message);
	expect(sdk.runtimes).toBe(0);
	expect(subagents.view().agents).toEqual([]);
});

it("keeps a user role over a project role of the same name, and ignores project roles in an untrusted project", async () => {
	roleFile("scout.md", "---\ndescription: User scout\nmodel: test/light\n---\n");
	roleFile("scout.md", "---\ndescription: Project scout\nmodel: lab/other\n---\n", "project");
	roleFile("local.md", "---\ndescription: Project local\nmodel: lab/other\n---\n", "project");
	await harness().run({ tasks: [{ name: "A", task: "a", agent: "scout" }, { name: "B", task: "b", agent: "local" }] });
	await harness(undefined, false).run({ tasks: [{ name: "C", task: "c", agent: "local" }] });
	expect(launches().map(l => l.model)).toEqual([light, other, parent]);
});

it("lists the roles in the task tool description when the session starts, and only re-registers on change", async () => {
	const { registered, start } = harness();
	await start();
	expect(registered).toHaveLength(1);
	expect(registered[0].description).not.toContain("Roles:");
	roleFile("scout.md", "---\ndescription: Explores quickly\nmodel: test/light\ntools: [read]\n---\n");
	await start();
	await start();
	expect(registered).toHaveLength(2);
	expect(registered[1].description).toContain("- scout: Explores quickly [model test/light; tools read]");
	expect(registered[1].description.startsWith(registered[0].description)).toBe(true);
});

it("lists the roles again when a new session starts on the same instance", async () => {
	roleFile("scout.md", "---\ndescription: Explores quickly\n---\n");
	const { start, nextSession } = harness();
	await start();
	const next = nextSession();
	await next.start();
	expect(next.registered.at(-1)!.description).toContain("- scout: Explores quickly");
});

it("runs write-capable children in their own worktrees, reports what each changed, and leaves the parent checkout alone", async () => {
	const root = makeRepo();
	sdk.onPrompt = (cwd, input) => { if (input.includes("write a")) writeFileSync(join(cwd, "a.txt"), "a\n"); };
	const { run } = harness(undefined, true, root);
	const [a, b] = await run({ isolation: "worktree", tools: ["read", "write", "edit"], tasks: [{ name: "A", task: "write a" }, { name: "B", task: "idle" }] });
	const [first, second] = launches();
	expect(first.services.options.cwd.startsWith(area() + sep)).toBe(true);
	expect(first.services.options.cwd).not.toBe(second.services.options.cwd);
	expect(sdk.runtimeCwds).toEqual(launches().map(l => l.services.options.cwd));
	expect(launches().map(l => [l.tools, l.customTools?.map(t => t.name)])).toEqual(Array(2).fill([["read", "write", "edit"], ["write", "edit"]]));
	expect(a.worktree).toMatchObject({ changed: true, files: ["a.txt"], fileCount: 1, branch: expect.stringMatching(/^pi-subagent\//), path: first.services.options.cwd });
	expect(b.worktree).toEqual({ changed: false });
	expect(existsSync(first.services.options.cwd)).toBe(true);
	expect(existsSync(second.services.options.cwd)).toBe(false);
	expect(readdirSync(area()).filter(name => name.endsWith(".json"))).toEqual([]);
	expect(git(root, "status", "--porcelain")).toBe("");
	expect(trees(root)).toHaveLength(2);
	expect(sdk.prompts.every(input => input.includes("Isolated worktree") && input.includes(realpathSync.native(root)))).toBe(true);
	// The child transcript stays filed under the workspace the parent runs in, so it can still be opened there.
	const header = JSON.parse(readFileSync(join(dataDir, "pi", "subagents", "parent", a.id + ".jsonl"), "utf8").split("\n")[0]);
	expect(header.cwd).toBe(root);
});

it("keeps a child in the sub-directory of the repository the parent works in", async () => {
	const root = makeRepo();
	const { run } = harness(undefined, true, join(root, "src"));
	await run({ isolation: "worktree", tools: ["write"], tasks: [{ name: "A", task: "a" }] });
	const [launch] = launches();
	expect(launch.services.options.cwd.startsWith(area() + sep)).toBe(true);
	expect(launch.services.options.cwd.endsWith(sep + "src")).toBe(true);
});

it("never isolates a child that cannot write, and needs no repository for it", async () => {
	const { run } = harness();
	const [result] = await run({ isolation: "worktree", tasks: [{ name: "R", task: "look" }] });
	expect(result.worktree).toBeUndefined();
	expect(launches()[0].services.options.cwd).toBe(dataDir);
	expect(launches()[0].customTools).toBeUndefined();
	expect(existsSync(area())).toBe(false);
});

it("lets one assignment ask for a worktree while the others share the parent's checkout", async () => {
	const root = makeRepo();
	const { run } = harness(undefined, true, root);
	const results = await run({ tools: ["write"], tasks: [{ name: "Shared", task: "a" }, { name: "Own", task: "b", isolation: "worktree" }] });
	expect(launches().map(l => l.services.options.cwd === root)).toEqual([true, false]);
	expect(launches().map(l => l.customTools?.length)).toEqual([undefined, 1]);
	expect(results.map(r => r.worktree)).toEqual([undefined, { changed: false }]);
});

it("hands isolated children write and edit tools that cannot reach the parent's checkout", async () => {
	const root = makeRepo();
	const attempts: Record<string, string> = {};
	sdk.onPrompt = async () => {
		const tools = new Map(launches()[0].customTools!.map(tool => [tool.name, tool]));
		const attempt = async (label: string, work: Promise<unknown>) => {
			try { await work; attempts[label] = "ok"; }
			catch (error) { attempts[label] = (error as Error).message; }
		};
		await attempt("write", tools.get("write")!.execute("1", { path: "inside.txt", content: "in\n" }));
		await attempt("write-parent", tools.get("write")!.execute("2", { path: join(root, "new.txt"), content: "pwned" }));
		await attempt("edit", tools.get("edit")!.execute("3", { path: "README.md", edits: [{ oldText: "hello", newText: "bye" }] }));
		await attempt("edit-parent", tools.get("edit")!.execute("4", { path: join(root, "README.md"), edits: [{ oldText: "hello", newText: "pwned" }] }));
	};
	const { run } = harness(undefined, true, root);
	const [result] = await run({ isolation: "worktree", tools: ["write", "edit"], tasks: [{ name: "A", task: "a" }] });
	expect([attempts.write, attempts.edit]).toEqual(["ok", "ok"]);
	// The SDK decides which path it reports (write fails on the directory, edit wraps the message), so only the refusal is pinned.
	for (const label of ["write-parent", "edit-parent"]) {
		expect(attempts[label], label).toContain("is outside this isolated worktree");
		expect(attempts[label], label).toContain(root);
	}
	expect(existsSync(join(root, "new.txt"))).toBe(false);
	expect(readFileSync(join(root, "README.md"), "utf8")).toBe("hello\n");
	expect(result.worktree).toMatchObject({ changed: true, files: ["README.md", "inside.txt"] });
	expect(readFileSync(join(result.worktree!.path!, "README.md"), "utf8")).toBe("bye\n");
});

it("rejects isolation outside a git repository before any child starts", async () => {
	const { run, subagents } = harness();
	await expect(run({ isolation: "worktree", tools: ["write"], tasks: [{ name: "A", task: "a" }] })).rejects.toThrow(/git repository/i);
	expect(sdk.runtimes).toBe(0);
	expect(subagents.view().agents).toEqual([]);
	expect(existsSync(area())).toBe(false);
});

it("discards the worktrees it created when launching becomes unavailable meanwhile", async () => {
	const root = makeRepo();
	let open = true;
	provisioning.after = () => { open = false; };
	const { run, subagents } = harness(undefined, true, root, () => open);
	await expect(run({ isolation: "worktree", tools: ["write"], tasks: [{ name: "A", task: "a" }, { name: "B", task: "b" }] })).rejects.toThrow("Subagent launch unavailable");
	expect(sdk.runtimes).toBe(0);
	expect(subagents.view().agents).toEqual([]);
	expect(readdirSync(area())).toEqual([]);
	expect(trees(root)).toHaveLength(1);
});

it("cleans up every worktree already created when provisioning another one fails", async () => {
	const root = makeRepo();
	provisioning.failAt = 2;
	const { run, subagents } = harness(undefined, true, root);
	await expect(run({ isolation: "worktree", tools: ["write"], tasks: ["a", "b", "c"].map(name => ({ name, task: name })) })).rejects.toThrow("worktree provisioning failed");
	expect(sdk.runtimes).toBe(0);
	expect(subagents.view().agents).toEqual([]);
	expect(readdirSync(area())).toEqual([]);
	expect(trees(root)).toHaveLength(1);
});

it("recovers the worktrees a crashed process left behind when a session starts, and says so", async () => {
	const root = makeRepo();
	const orphan = await create(await inspect(root), worktreeArea(dataDir, "parent", true), randomUUID(), "Crashed");
	writeFileSync(join(orphan.path, "wip.txt"), "wip\n");
	const record = join(area(), orphan.id + ".json");
	writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, "utf8")), pid: spawnSync(process.execPath, ["-e", ""]).pid }));
	const { start, subagents } = harness(undefined, true, root);
	await start();
	await subagents.recovery;
	const branch = git(orphan.path, "branch", "--show-current");
	expect(branch).toMatch(/^pi-subagent\//);
	expect(git(root, "show", `${branch}:wip.txt`)).toBe("wip");
	expect(existsSync(record)).toBe(false);
	expect(subagents.view().agentEvents).toEqual([expect.objectContaining({ id: orphan.id, name: "diagnostic", detail: expect.stringContaining(branch) })]);
});

it("does not touch the worktree of a child that is still running when a session starts", async () => {
	const root = makeRepo();
	let release!: () => void, entered!: () => void;
	const held = new Promise<void>(resolve => { release = resolve; });
	const inside = new Promise<void>(resolve => { entered = resolve; });
	sdk.onPrompt = async cwd => { writeFileSync(join(cwd, "wip.txt"), "wip\n"); entered(); await held; };
	const { run, start, subagents } = harness(undefined, true, root);
	const running = run({ isolation: "worktree", tools: ["write"], tasks: [{ name: "A", task: "a" }] });
	await inside;
	await start();
	await subagents.recovery;
	const [cwd] = readdirSync(area()).filter(name => !name.endsWith(".json")).map(name => join(area(), name));
	expect(git(cwd, "status", "--porcelain")).toBe("?? wip.txt");
	expect(git(root, "branch", "--list", "pi-subagent/*")).toBe("");
	expect(readdirSync(area()).filter(name => name.endsWith(".json"))).toHaveLength(1);
	expect(subagents.view().agentEvents.filter(event => event.name === "diagnostic")).toEqual([]);
	release();
	const [result] = await running;
	expect(result.worktree).toMatchObject({ changed: true, files: ["wip.txt"] });
});

it("creates nothing on disk for a session that never used isolation", async () => {
	const { start, subagents } = harness();
	await start();
	await subagents.recovery;
	expect(existsSync(join(dataDir, "pi"))).toBe(false);
});

it("does not mistake a worktree it is still provisioning for one a crashed process left behind", async () => {
	const root = makeRepo();
	const { run, start, subagents } = harness(undefined, true, root);
	let survived: boolean | undefined;
	// A session starts, and sweeps, while the worktree exists and is recorded but its child has not started yet.
	provisioning.after = async tree => {
		await start();
		await subagents.recovery;
		survived = existsSync(tree.path);
	};
	const [result] = await run({ isolation: "worktree", tools: ["write"], tasks: [{ name: "A", task: "a" }] });
	expect(survived).toBe(true);
	expect(result.worktree).toEqual({ changed: false });
});

it("still finishes the worktree of a child that fails, whether or not it ever started", async () => {
	const root = makeRepo();
	const { run } = harness(undefined, true, root);
	sdk.launchError = Error("model refused to start");
	const [unstarted] = await run({ isolation: "worktree", tools: ["write"], tasks: [{ name: "A", task: "a" }] });
	expect(unstarted).toMatchObject({ status: "failed", worktree: { changed: false } });
	expect(unstarted.summary).toContain("model refused to start");
	sdk.launchError = undefined;
	sdk.onPrompt = async cwd => { writeFileSync(join(cwd, "partial.txt"), "half done\n"); throw Error("child crashed"); };
	const [crashed] = await run({ isolation: "worktree", tools: ["write"], tasks: [{ name: "B", task: "b" }] });
	expect(crashed).toMatchObject({ status: "failed", worktree: { changed: true, files: ["partial.txt"] } });
	expect(readdirSync(area()).filter(name => name.endsWith(".json"))).toEqual([]);
	expect(trees(root)).toHaveLength(2);
});

it("releases every worktree when a later child cannot be registered", async () => {
	const root = makeRepo();
	const { run, appendEntry } = harness(undefined, true, root);
	appendEntry.mockImplementation((_type, entry) => { if (entry.title === "B") throw Error("index unavailable"); });
	await expect(run({ isolation: "worktree", tools: ["write"], tasks: [{ name: "A", task: "a" }, { name: "B", task: "b" }] })).rejects.toThrow("index unavailable");
	expect(readdirSync(area())).toEqual([]);
	expect(trees(root)).toHaveLength(1);
});

it("says when the parent had uncommitted changes the child could not see", async () => {
	const root = makeRepo();
	sdk.onPrompt = async cwd => { writeFileSync(join(cwd, "new.txt"), "x\n"); };
	const { run } = harness(undefined, true, root);
	writeFileSync(join(root, "README.md"), "edited in the parent\n");
	const [dirty] = await run({ isolation: "worktree", tools: ["write"], tasks: [{ name: "A", task: "a" }] });
	expect(dirty.worktree).toMatchObject({ changed: true, parentDirty: true });
	git(root, "checkout", "--", "README.md");
	const [clean] = await run({ isolation: "worktree", tools: ["write"], tasks: [{ name: "B", task: "b" }] });
	expect(clean.worktree).toMatchObject({ changed: true });
	expect(clean.worktree?.parentDirty).toBeUndefined();
});
