import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commandCatalog, lookupCommand, supplementalCommands } from "../../server/omp/command-catalog.js";
import { lastConversationTarget, previewLocalFile, projectSessionPaths } from "../../server/omp/session-preview.js";
import type { OmpPanel, UiMessage } from "../../server/protocol.js";
import { askPanel } from "../../web/src/omp-ask.js";
import { turnChanges } from "../../web/src/changes.js";
import { readPlanHistory } from "../../server/omp/plan-history.js";
import { encodeTsp, OmpSurface, TspHost, TspReader } from "../../server/omp/tsp.js";
import { effortCommand, slashMatches } from "../../web/src/slash-completion.js";

const live = [
	{ name: "plugins", source: "builtin", aliases: ["plugin"], subcommands: [{ name: "list" }, { name: "enable", usage: "<name>" }] },
	{ name: "skill:play", source: "skill" },
	{ name: "review", source: "mcp_prompt" },
];

describe("OMP command discovery", () => {
	it("merges aliases and keeps a dynamic command authoritative over a static spelling", () => {
		const commands = commandCatalog([...live, { name: "inspect", source: "extension", aliases: ["plan"] }], true);
		expect(commands.filter(c => c.name === "plan")).toMatchObject([{ source: "extension", canonical: "inspect", name: "plan" }]);
		expect(lookupCommand(commands, "plan")?.route).toBeUndefined();
		expect(lookupCommand(commands, "plugin:enable")).toMatchObject({ canonical: "plugins" });
		expect(lookupCommand(commands, "review")).toMatchObject({ nativeSource: "mcp_prompt" });
		expect(lookupCommand(commands, "subagents")).toMatchObject({ canonical: "hub", route: "workbench" });
		expect(lookupCommand(commands, "q")).toMatchObject({ canonical: "quit", unavailable: "terminal" });
		expect(commandCatalog(live, false).some(c => c.route)).toBe(false);
		expect(commandCatalog(null, true)).toEqual([]);
		expect(supplementalCommands).toHaveLength(44);
		expect(supplementalCommands.flatMap(c => c.aliases ?? [])).toHaveLength(5);
		expect(supplementalCommands.flatMap(c => c.subcommands ?? [])).toHaveLength(39);
	});
	it("offers native Precise only in ordinary chat and respects a registered command with the same name", () => {
		const ordinary = commandCatalog(live, true);
		expect(slashMatches(ordinary, "/prec", 5).map(item => item.command)).toMatchObject([{ name: "precise", route: "interactive" }]);
		expect(lookupCommand(commandCatalog(live, false), "precise")).toBeUndefined();
		const custom = commandCatalog([{ name: "precise", source: "extension" }], true);
		expect(slashMatches(custom, "/prec", 5).map(item => item.command)).toEqual([{ name: "precise", source: "extension" }]);
	});
	it("completes the token at the cursor while preserving the rest of the draft", () => {
		const commands = commandCatalog(live, true);
		const matches = (draft: string, caret = draft.length) => slashMatches(commands, draft, caret);
		expect(matches("/pl").slice(0,2).map(m => m.command.name)).toEqual(["plan","plan-review"]);
		expect(matches("/plan")[0].exact).toBe(true);
		expect(matches("/plugin:li")[0].value).toBe("list ");
		expect(matches("/plugins enable")[0]).toMatchObject({ exact: true, command: { argumentHint: "<name>" } });
		const draft = "/goal buxx 1000";
		const { start, end, value } = matches(draft, 8)[0];
		expect(draft.slice(0, start) + value + draft.slice(end)).toBe("/goal budget 1000");
		expect(matches("/goal budget 1000")).toEqual([]);
		expect(matches("/fork pane")[0].command.unavailable).toBe("multiplexer");
		expect(matches("/secrets a")[0].command.unavailable).toBe("private");
		expect(matches("send /pl")).toEqual([]);
		expect(matches("/pl", 0)).toEqual([]);
	});
	it("offers Persistent only while the active model advertises it", () => {
		const [effort] = commandCatalog([{ name: "effort", source: "builtin", subcommands: [{ name: "high" }, { name: "persistent" }] }], true);
		const matches = (levels: string[]) => slashMatches([effortCommand(effort, levels)], "/effort p", 9);
		expect(matches(["high", "persistent"])[0].value).toBe("persistent ");
		expect(matches(["high"])).toEqual([]);
		expect(matches([])).toEqual([]);
	});
});

describe("OMP Ask cards", () => {
	const panel: OmpPanel = {
		title: "Ask", revision: 5, text: "2 of 3 answered\nBackground\nMore details\nWhich format?",
		controls: [
			{ id: "0", kind: "item", label: "Scope" },
			{ id: "1", kind: "item", label: "Scope", selected: false },
			{ id: "2", kind: "item", label: "Report", selected: true },
			{ id: "3", kind: "item", label: "Other…", selected: false },
			{ id: "4", kind: "item", label: "Summary" },
			{ id: "5", kind: "button", label: "Cancel" },
			{ id: "6", kind: "button", label: "Note" },
			{ id: "7", kind: "button", label: "Submit" },
		],
	};
	it("distinguishes a folded question from an identically named unchecked answer", () => {
		const view = askPanel(panel)!;
		expect(view).toMatchObject({ progress: { n: 2, total: 3 }, index: 1, context: "Background\nMore details" });
		expect(view.steps).toEqual([{ label: "Scope", control: panel.controls[0] }, { label: "Which format?" },
			{ label: "Summary", control: panel.controls[4] }]);
		expect(view.options).toEqual(panel.controls.slice(1, 4));
		expect(view.actions.map(c => c.id)).toEqual(["6", "5", "7"]);
		expect(panel.controls[5].label).toBe("Cancel");
	});
	it("keeps the open question and native note target when editing an unchecked option", () => {
		const view = askPanel({ ...panel,
			text: panel.text + "\nNote for Scope\nenter save · blank removes · esc keep · sent only if chosen",
			controls: [...panel.controls.slice(0, 4), { kind: "input", label: "Ask", id: "8", value: "draft" },
				panel.controls[4], { id: "9", kind: "button", label: "Keep" }, { id: "10", kind: "button", label: "Save" }],
		});
		expect(view).toMatchObject({ title: "Which format?", note: true, noteFor: "Scope", draftNote: true, input: { value: "draft" } });
	});
	it("retains content that only looks like progress, and separates native timers from text prompts", () => {
		const view = askPanel({ ...panel, text: "2 of 3 answered\nDetails\nSubmits these answers in 8s",
			controls: [{ id: "0", kind: "input", label: "Details", value: "text" }, panel.controls[7]] });
		expect(view).toMatchObject({ context: "2 of 3 answered", title: "Details", timeout: "8", options: [] });
		expect(view?.progress).toBeUndefined();
	});
	it("leaves other panels and guarded decisions on the generic path", () => {
		expect(askPanel({ ...panel, title: "Picker" })).toBeUndefined();
		expect(askPanel({ ...panel, controls: panel.controls.slice(0, 4) })).toBeUndefined();
		expect(askPanel({ ...panel, controls: [...panel.controls, { kind: "button", label: "Approve", guarded: true, id: "8" }] })).toBeUndefined();
	});
});

const frame = (verb: string, data: unknown) => "\x1b_tsp;" + verb + ";" + JSON.stringify(data) + "\x1b\\";
describe("OMP native surfaces", () => {
	it("accepts arbitrarily split envelopes and interleaved chunks without consuming terminal text", () => {
		const input = { text: "草稿👋;".repeat(19000) + "\u001b\\" };
		const results: unknown[] = [];
		const reader = new TspReader((_, item) => results.push(item));
		const encoded = encodeTsp("e", input).replaceAll("tsp;e;", "tsp;f;");
		expect(encoded).toContain("m=1;");
		const split = encoded.indexOf("\x1b\\") + 2;
		const stream = "random terminal output" + encoded.slice(0,split) + frame("o", { id: "other" }) + encoded.slice(split);
		for (let position = 0; position < stream.length; position += 13) reader.push(stream.slice(position, position + 13));
		expect(results).toEqual([{ id: "other" }, input]);
	});
	it("rejects stale controls, lost frames, cyclic moves and unsupported handshakes", () => {
		const output: string[] = [];
		const host = new TspHost(bytes => output.push(bytes), () => {});
		expect(() => host.reader.push(frame("q", { q: "hello", v: [1], features: [] }))).toThrow();
		host.reader.push(frame("q", { q: "hello", v: [1], features: ["send"] }));
		host.reader.push(frame("o", { id: "s:1", role: "omp.session" }));
		const node = { id: "dock", k: "col", c: [{ id: "editor", k: "editor", p: { sendable: true } }] };
		host.reader.push(frame("f", { sf: "s:1", s: 1, ops: [["add", "dock", "s:1", null, node]] }));
		const editor = host.editor!;
		host.send("typed text");
		expect(output.at(-1)).toContain('"ev":"send"');
		host.reader.push(frame("f", { sf: "s:1", s: 2, ops: [["del", "dock"]] }));
		expect(host.editor).toBeUndefined();
		expect(() => host.event(editor, { ev: "send" })).toThrow();
		expect(() => host.current?.apply(4, [])).toThrow();
		const surface = new OmpSurface("root", "omp.session");
		surface.apply(1, [["add","dock","root",null,node]]);
		expect(() => surface.apply(2, [["move","dock","editor",null]])).toThrow();
	});
	it("applies picker upserts and removals and ignores duplicate sequence numbers", () => {
		const surface = new OmpSurface("root","omp.session");
		surface.apply(1, [["add","p","root",null,{ id:"p", k:"picker", p:{ items: [{ id:"a" }, { id:"b" }] } }]]);
		surface.apply(2, [["set","p",{ itemsDel:["a"], itemsAdd:[{ id:"b",label:"B" }, { id:"c" }] }]]);
		surface.apply(2, [["del","p"]]);
		expect(surface.nodes.get("p")?.props.items).toEqual([{ id:"b",label:"B" }, { id:"c" }]);
	});
});

describe("session previews", () => {
	it("keeps session artifacts in tool results and real changes in project Review", () => {
		const dir = join(tmpdir(), "sessions"), id = randomUUID();
		const draft = join(dir, "fixture_" + id, "local", "drafts", "plan.md");
		const other = join(dir, "fixture_" + randomUUID(), "local", "drafts", "plan.md");
		const files = [{ path: draft }, { path: "local/plan.md" }, { path: other }];
		const messages: UiMessage[] = [
			{ id: "u", role: "user", content: [] },
			{ id: "a", role: "assistant", content: [{ type: "toolCall", id: "edit", name: "edit", argumentsText: "{}" }] },
			{ id: "r", role: "toolResult", toolCallId: "edit", toolName: "edit", content: [], details: { perFileResults: files } },
		];
		projectSessionPaths(messages[2], dir, id);
		expect(files.map(f => f.path)).toEqual(["local://drafts/plan.md", "local/plan.md", other]);
		expect(turnChanges(messages, dir).map(f => f.path)).toEqual(["local/plan.md", other.slice(dir.length + 1).replaceAll("\\", "/")]);
	});
	it("reads only the authorized selected branch, with no editable entry ids", async () => {
		const dir = await mkdtemp(join(tmpdir(), "omp-branch-"));
		try {
			const id = randomUUID(), file = join(dir, "fixture_" + id + ".jsonl");
			const message = (id: string, parentId: string | null) => ({ type: "message", id, parentId, message: { timestamp: 1, role: "user", content: id } });
			await writeFile(file, [{ type: "session", id }, message("first", null), message("other","first"), message("selected","first")]
				.map(row => JSON.stringify(row)).join("\n") + "\n");
			const history = await readPlanHistory(dir, [{ file, id, leaf: "selected" }]);
			expect(history.map(m => m.content[0].type === "text" && m.content[0].text)).toEqual(["first","selected"]);
			expect(history.every(m => m.archived && !m.entryId)).toBe(true);
			expect(await readPlanHistory(dir, [{ file, id, leaf: "missing" }])).toEqual([]);
			expect(await readPlanHistory(dir, [{ file, id: randomUUID(), leaf: "selected" }])).toEqual([]);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});
	it("previews local text and rejects paths outside the session, links and binary files", async () => {
		const dir = await mkdtemp(join(tmpdir(), "omp-preview-"));
		try {
			const id = randomUUID(), base = join(dir, "fixture_" + id);
			const root = join(base, "local");
			const read = (name?: string) => previewLocalFile(dir, id, base + ".jsonl", name);
			await mkdir(join(root,"drafts"), { recursive:true });
			await writeFile(join(root,"drafts","plan.md"), "# Draft");
			await writeFile(join(dir,"unrelated"), "private");
			expect(await read()).toEqual({ files:["drafts/plan.md"] });
			expect(await read("local://drafts/plan.md")).toEqual({ name:"drafts/plan.md", text:"# Draft" });
			await writeFile(join(root,"binary"), Buffer.alloc(300));
			await writeFile(join(root,"large"), Buffer.alloc(512 * 1024 + 1, 65));
			for (const name of ["../../unrelated","/etc/hosts","C:\\outside","binary","large","drafts"]) expect(await read(name)).toEqual({ unavailable:true });
			if (process.platform !== "win32") {
				await symlink(join(dir,"unrelated"),join(root,"link"));
				expect(await read("link")).toEqual({ unavailable:true });
			}
		} finally { await rm(dir, { recursive: true, force: true }); }
	});
	it("opens only ordinary conversation links and excludes provider credentials and tool text", () => {
		const row = (text: string, role = "assistant") => ({ id:"x", timestamp:1, role, content:[{ type:"text",text }] });
		const answer = row("[docs](https://example.org/docs)\n\n```js\n// https://example.org/hidden\n```");
		const messages = [answer, row("https://example.com/", "toolResult"), row("https://user:pass@host/"), row("`https://example.org/ignored`")];
		expect(lastConversationTarget(messages, "link")).toBe("https://example.org/docs");
		expect(lastConversationTarget(messages, "code")).toBe("// https://example.org/hidden");
		const command = { type:"toolCall" as const, name:"bash", id:"1", argumentsText:JSON.stringify({ command:"pwd" }) };
		expect(lastConversationTarget([{ ...answer, content: [command] }], "cmd")).toBe("pwd");
		expect(lastConversationTarget([{ ...answer, content: [{ ...command, argumentsTruncated: true }] }], "cmd")).toBeUndefined();
	});
});
