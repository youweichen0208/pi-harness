import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientStateStore } from "../../server/client-state.js";
import { OmpChat } from "../../server/omp/chat.js";
import { OmpWorkbench } from "../../server/omp/workbench.js";
import { WikiService } from "../../server/wiki-service.js";

afterEach(() => {
	vi.restoreAllMocks();
});

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>(r => { resolve = r; });
	return { promise, resolve };
}

async function createFixture() {
	const root = await mkdtemp(join(tmpdir(), "omp-wb-wiki-unit-"));
	const dataDir = join(root, "data");
	const cwd = join(root, "wiki");
	const otherCwd = join(root, "other-wiki");
	await Promise.all([dataDir, cwd, otherCwd].map(dir => mkdir(dir, { recursive: true })));
	await Promise.all([
		writeFile(join(cwd, "note.md"), "# Note\n"),
		writeFile(join(cwd, "other.md"), "# Other\n"),
		writeFile(join(otherCwd, "readme.md"), "# Other Workspace\n"),
	]);
	const store = new ClientStateStore(dataDir);
	const wiki = new WikiService(dataDir);
	return {
		root, dataDir, cwd, otherCwd, store, wiki,
		cleanup: async () => { await rm(root, { recursive: true, force: true }); },
	};
}

it("pushes command metadata only from the active chat and keeps inactive updates for the next switch", async () => {
	const fx = await createFixture();
	const emit = vi.fn();
	let active = false;
	const chat = new OmpChat({ id: "chat", cwd: fx.cwd, owner: "owner", count: 0, created: 1, updated: 1 },
		fx.dataDir, emit, () => {}, fx.wiki, () => active);
	const update = (sequence: number, name: string) => chat["event"]({
		conversationId: "chat", generation: "test", sequence,
		frame: { type: "available_commands_update", commands: [{ name, source: "skill", aliases: ["alias"] }] },
	}, () => {});
	try {
		update(1, "skill:inactive");
		expect(chat.commands.filter(command => !command.route).map(command => command.name)).toEqual(["skill:inactive", "alias"]);
		expect(chat.commands.filter(command => command.name === "plan")).toMatchObject([{ route: "interactive" }]);
		expect(emit).not.toHaveBeenCalled();
		active = true;
		update(2, "skill:active");
		expect(emit).toHaveBeenCalledExactlyOnceWith({ type: "slash_commands", commands: chat.commands });
		expect(chat.commands.filter(command => !command.route).map(command => command.name)).toEqual(["skill:active", "alias"]);
		expect(chat.commands.filter(command => command.name === "plan")).toHaveLength(1);
	} finally {
		await chat.close();
		await fx.cleanup();
	}
});

it("evicts only after the last detach and keeps queued input, live PTYs and disabled clients", async () => {
	const fx = await createFixture();
	const wb = new OmpWorkbench("idle-owner", fx.cwd, fx.store, () => false, fx.wiki);
	const first = () => {}, second = () => {};
	const runtime = wb as unknown as { active: OmpChat; terminalRegistry: { liveCount(): number } };
	const terminal = vi.spyOn(runtime.terminalRegistry, "liveCount");
	const clock = vi.spyOn(Date, "now").mockReturnValue(500);
	try {
		expect(wb.evictable(100_000, 1000)).toBe(false);
		wb.attach(first);
		wb.attach(second);
		wb.detach(first);
		expect(wb.evictable(100_000, 1000)).toBe(false);
		clock.mockReturnValue(2000);
		wb.detach(second);
		expect(wb.evictable(2999, 1000)).toBe(false);
		expect(wb.evictable(3000, 1000)).toBe(true);
		expect(wb.evictable(100_000, 0)).toBe(false);
		runtime.active.state.queue.followUp.push("held");
		expect(wb.evictable(3000, 1000)).toBe(false);
		runtime.active.state.queue.followUp.pop();
		terminal.mockReturnValueOnce(1);
		expect(wb.evictable(3000, 1000)).toBe(false);
		runtime.active.state.isStreaming = true;
		expect(wb.evictable(3000, 1000)).toBe(false);
		runtime.active.state.isStreaming = false;
		wb.attach(first);
		expect(wb.evictable(100_000, 1000)).toBe(false);
	} finally {
		clock.mockRestore();
		await wb.close();
		await fx.cleanup();
	}
});

it("waits for a retiring background process before reopening the same session", async () => {
	const fx = await createFixture();
	const wb = new OmpWorkbench("idle-return", fx.cwd, fx.store, () => false, fx.wiki);
	const old = (wb as unknown as { active: OmpChat }).active;
	const gate = deferred();
	const closing = vi.spyOn(old, "close").mockReturnValue(gate.promise);
	const opening = vi.spyOn(OmpChat.prototype, "open").mockResolvedValue();
	try {
		await wb.handle({ type: "set_cwd", path: fx.otherCwd, source: "ui" });
		expect(wb.cwd).toBe(fx.otherCwd);
		old.identity.updated = 0;
		old.state.queue.steering.push("held");
		await wb.reapIdle();
		expect(closing).not.toHaveBeenCalled();
		old.state.queue.steering.pop();
		const drain = wb.reapIdle();
		expect(closing).toHaveBeenCalledTimes(1);
		opening.mockClear();
		const restore = wb.handle({ type: "switch_conversation", id: old.identity.id });
		await Promise.resolve();
		expect(opening).not.toHaveBeenCalled();
		expect(wb.cwd).toBe(fx.otherCwd);
		gate.resolve();
		await Promise.all([drain, restore]);
		expect(opening).toHaveBeenCalledTimes(1);
		expect(wb.conversationId).toBe(old.identity.id);
		expect(wb.cwd).toBe(fx.cwd);
	} finally {
		gate.resolve();
		await wb.close();
		await fx.cleanup();
	}
});

it("keeps both kinds of queued input at the workbench process limit", async () => {
	const fx = await createFixture();
	const wb = new OmpWorkbench("process-cap", fx.cwd, fx.store, () => false, fx.wiki);
	const runtime = wb as unknown as { active: OmpChat };
	const opened = vi.spyOn(OmpChat.prototype, "open").mockResolvedValue();
	const closed = vi.spyOn(OmpChat.prototype, "close").mockResolvedValue();
	const waiting: OmpChat[] = [];
	try {
		for (let i = 1; i <= 7; i++) {
			const old = runtime.active;
			old.state.queue[i % 2 ? "steering" : "followUp"].push("queued");
			waiting.push(old);
			const path = join(fx.root, "project-" + i);
			await mkdir(path);
			await wb.handle({ type: "set_cwd", path, source: "ui" });
			expect(wb.cwd).toBe(path);
		}
		const current = wb.conversationId;
		await wb.handle({ type: "set_cwd", path: fx.otherCwd, source: "ui" });
		expect(wb.conversationId).toBe(current);
		expect(closed).not.toHaveBeenCalled();
		expect(opened).toHaveBeenCalledTimes(7);
		waiting[1].state.queue.followUp.pop();
		await wb.handle({ type: "set_cwd", path: fx.otherCwd, source: "ui" });
		expect(wb.cwd).toBe(fx.otherCwd);
		expect(closed.mock.contexts).toEqual([waiting[1]]);
	} finally {
		await wb.close();
		await fx.cleanup();
	}
});

it("releases the session even if pending export cleanup fails during eviction", async () => {
	const fx = await createFixture();
	const wb = new OmpWorkbench("idle-export", fx.cwd, fx.store, () => false, fx.wiki);
	const close = vi.spyOn(OmpChat.prototype, "close").mockResolvedValue();
	vi.spyOn(wb.downloads, "close").mockRejectedValueOnce(Error("export cleanup failed"));
	try {
		await expect(wb.close()).rejects.toThrow("export cleanup failed");
		expect(close).toHaveBeenCalledTimes(1);
	} finally {
		await fx.cleanup();
	}
});

it("reuses the initial blank during startup without blocking a project switch", async () => {
	const fx = await createFixture();
	const gate = deferred();
	const start = vi.spyOn(OmpChat.prototype as unknown as { start(): Promise<void> }, "start").mockImplementation(() => gate.promise);
	vi.spyOn(OmpChat.prototype, "close").mockResolvedValue();
	const wb = new OmpWorkbench("initial-blank", fx.cwd, fx.store, () => false, fx.wiki);
	const initial = wb.conversationId;
	const init = wb.initialize();
	const next = wb.handle({ type: "new_chat" });
	try {
		expect(wb.conversationId).toBe(initial);
		expect(start).toHaveBeenCalledTimes(1);
		await wb.handle({ type: "set_cwd", path: fx.otherCwd, source: "ui" });
		expect(wb.cwd).toBe(fx.otherCwd);
		expect(start).toHaveBeenCalledTimes(2);
		gate.resolve();
		await Promise.all([init, next]);
		expect(wb.cwd).toBe(fx.otherCwd);
	} finally {
		gate.resolve();
		await Promise.allSettled([init, next]);
		await wb.close();
		await fx.cleanup();
	}
});

describe("OmpWorkbench Wiki lifecycle and concurrency contracts", () => {
	it("distinguishes running from cold-start opening so Wiki writes are not blocked during boot", async () => {
		const fx = await createFixture();
		const gate = deferred();
		vi.spyOn(OmpChat.prototype as unknown as { start(): Promise<void> }, "start").mockImplementation(() => gate.promise);
		vi.spyOn(OmpChat.prototype, "close").mockResolvedValue();
		const wb = new OmpWorkbench("c-boot", fx.cwd, fx.store, () => false, fx.wiki, true);
		try {
			const init = wb.initialize();
			await Promise.resolve();
			expect(wb.busy).toBe(true);
			expect(wb.running).toBe(false);

			const activeChat = (wb as unknown as { active: OmpChat }).active;
			activeChat.state.isStreaming = true;
			expect(wb.running).toBe(true);
			activeChat.state.isStreaming = false;
			expect(wb.running).toBe(false);

			gate.resolve();
			await init;
			expect(wb.busy).toBe(false);
		} finally {
			await wb.close();
			await fx.cleanup();
		}
	});

	it("keeps switchingWorkspace false on same-workspace doc switch and true only on cross-directory switch", async () => {
		const fx = await createFixture();
		const openGate = deferred();
		vi.spyOn(OmpChat.prototype, "open").mockImplementation(() => openGate.promise);
		vi.spyOn(OmpChat.prototype, "close").mockResolvedValue();
		const wb = new OmpWorkbench("c-switch", fx.cwd, fx.store, () => false, fx.wiki, true);
		try {
			openGate.resolve();
			await wb.wikiRequest({ action: "chat-document", conversationId: wb.conversationId, path: "note.md" });
			expect(wb.switchingWorkspace).toBe(false);

			const docSwitch = wb.wikiRequest({ action: "chat-document", conversationId: wb.conversationId, path: "other.md" });
			expect(wb.switchingWorkspace).toBe(false);
			await docSwitch;

			const seenSwitching: boolean[] = [];
			const originalSave = (wb as unknown as { save(): void }).save.bind(wb);
			vi.spyOn(wb as unknown as { save(): void }, "save").mockImplementation(() => {
				seenSwitching.push(wb.switchingWorkspace);
				originalSave();
			});
			await wb.handle({ type: "set_cwd", path: fx.otherCwd, source: "ui" });
			expect(seenSwitching).toContain(true);
			expect(wb.switchingWorkspace).toBe(false);
		} finally {
			await wb.close();
			await fx.cleanup();
		}
	});

	it("releases disconnected idle Wiki sessions and reclaims idle workspace processes without touching connected or running sessions", async () => {
		const fx = await createFixture();
		const closedIds: string[] = [];
		vi.spyOn(OmpChat.prototype, "open").mockResolvedValue();
		vi.spyOn(OmpChat.prototype, "close").mockImplementation(async function (this: OmpChat) {
			closedIds.push(this.identity.id);
		});
		const wb = new OmpWorkbench("c-owner", fx.cwd, fx.store, () => false, fx.wiki, true);
		const sink = () => {};
		try {
			const id = wb.conversationId;
			wb.attach(sink);
			expect(await wb.releaseDisconnectedChat(id)).toBe(false);
			await wb.reclaimIdleWiki(fx.cwd);
			expect(closedIds).toEqual([]);

			wb.detach(sink);
			const activeChat = (wb as unknown as { active: OmpChat }).active;
			activeChat.state.isStreaming = true;
			expect(await wb.releaseDisconnectedChat(id)).toBe(false);
			await wb.reclaimIdleWiki(fx.cwd);
			expect(closedIds).toEqual([]);

			activeChat.state.isStreaming = false;
			expect(await wb.releaseDisconnectedChat(id)).toBe(true);
			expect(closedIds).toEqual([id]);
			// Reconnecting with the same clientId must get a fresh reopenable OmpChat (not "Conversation closed").
			const reopened = (wb as unknown as { active: OmpChat }).active;
			expect(reopened).not.toBe(activeChat);
			expect(reopened.identity.id).toBe(id);
			await expect(wb.initialize()).resolves.toBeUndefined();
		} finally {
			await wb.close();
			await fx.cleanup();
		}
	});

	it("does not overwrite the active chat's documentPath when deleting a different Wiki chat", async () => {
		const fx = await createFixture();
		vi.spyOn(OmpChat.prototype, "open").mockResolvedValue();
		vi.spyOn(OmpChat.prototype, "close").mockResolvedValue();
		const wb = new OmpWorkbench("c-del", fx.cwd, fx.store, () => false, fx.wiki, true);
		try {
			const doc1 = await wb.wikiRequest({ action: "chat-document", conversationId: wb.conversationId, path: "note.md" }) as { conversationId: string };
			const chat1 = (wb as unknown as { active: OmpChat }).active;
			chat1.identity.count = 1;
			(wb as unknown as { wikiCatalog: { save(id: typeof chat1.identity): void } }).wikiCatalog.save(chat1.identity);

			const doc2 = await wb.wikiRequest({ action: "chat-document", conversationId: wb.conversationId, path: "other.md" }) as { conversationId: string };
			expect(doc2.conversationId).not.toBe(doc1.conversationId);

			await wb.wikiRequest({ action: "chat-delete", conversationId: wb.conversationId, id: doc1.conversationId, path: "note.md" });
			const activeAfter = (wb as unknown as { active: OmpChat }).active;
			expect(activeAfter.identity.id).toBe(doc2.conversationId);
			expect(activeAfter.identity.documentPath).toBe("other.md");
		} finally {
			await wb.close();
			await fx.cleanup();
		}
	});

	it("never steals another client's blank document session, but releases and resumes non-empty history after disconnect", async () => {
		const fx = await createFixture();
		vi.spyOn(OmpChat.prototype, "open").mockResolvedValue();
		vi.spyOn(OmpChat.prototype, "close").mockResolvedValue();
		const released: string[] = [];
		const clientA = new OmpWorkbench("c-a", fx.cwd, fx.store, () => false, fx.wiki, true);
		const clientB = new OmpWorkbench("c-b", fx.cwd, fx.store, () => false, fx.wiki, true, undefined, undefined, undefined, async id => {
			released.push(id);
			await clientA.releaseDisconnectedChat(id);
		});
		try {
			const resA = await clientA.wikiRequest({ action: "chat-document", conversationId: clientA.conversationId, path: "note.md" }) as { conversationId: string };
			const idA = resA.conversationId;

			// Blank (count === 0) session from clientA is not claimed by clientB.
			const resBBlank = await clientB.wikiRequest({ action: "chat-document", conversationId: clientB.conversationId, path: "note.md" }) as { conversationId: string };
			expect(resBBlank.conversationId).not.toBe(idA);

			// Once clientA's session has history (count > 0) and disconnects, clientB releases & resumes it.
			const chatA = (clientA as unknown as { active: OmpChat }).active;
			chatA.identity.count = 1;
			(clientA as unknown as { wikiCatalog: { save(id: typeof chatA.identity): void } }).wikiCatalog.save(chatA.identity);

			const resBHistory = await clientB.wikiRequest({ action: "chat-document", conversationId: clientB.conversationId, path: "note.md" }) as { conversationId: string };
			expect(released).toContain(idA);
			expect(resBHistory.conversationId).toBe(idA);
		} finally {
			await clientA.close();
			await clientB.close();
			await fx.cleanup();
		}
	});

	it("waits for chat.open() before applying set_model and set_thinking during Wiki boot", async () => {
		const fx = await createFixture();
		const openGate = deferred();
		const commands: Array<{ name: string; payload?: Record<string, unknown> }> = [];
		vi.spyOn(OmpChat.prototype, "open").mockImplementation(async function (this: OmpChat) {
			await openGate.promise;
			this.models = [{ provider: "fixture", id: "alt", name: "Alt", reasoning: true, vision: false, contextWindow: 32000, maxTokens: 4096 }];
		});
		vi.spyOn(OmpChat.prototype, "command").mockImplementation(async (name, payload) => {
			commands.push({ name, payload });
			return { type: "response", command: name, success: true, data: {} };
		});
		vi.spyOn(OmpChat.prototype, "refresh").mockResolvedValue();
		vi.spyOn(OmpChat.prototype, "close").mockResolvedValue();
		const wb = new OmpWorkbench("c-carry", fx.cwd, fx.store, () => false, fx.wiki, true);
		try {
			const modelPromise = wb.handle({ type: "set_model", modelId: "fixture/alt" });
			const thinkingPromise = wb.handle({ type: "set_thinking", level: "high" });
			expect(commands).toEqual([]);
			openGate.resolve();
			await Promise.all([modelPromise, thinkingPromise]);
			expect(commands).toEqual([
				{ name: "set_model", payload: { provider: "fixture", modelId: "alt" } },
				{ name: "set_thinking_level", payload: { level: "high" } },
			]);
		} finally {
			await wb.close();
			await fx.cleanup();
		}
	});
});
