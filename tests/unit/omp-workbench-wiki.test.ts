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
