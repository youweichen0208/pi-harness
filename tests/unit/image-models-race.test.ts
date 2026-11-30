import { afterEach, expect, test, vi } from "vitest";
import { reloadSession } from "../../server/session-reload.js";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { ClientSession } from "../../server/agent-service.js";

afterEach(() => vi.useRealTimers());

test.each(["conversation", "runtime", "source", "configuration", "reload", "disposed"])("image directory rejects late results after %s changes", async change => {
	let finish!: (models: unknown[]) => void, entered!: () => void;
	const started = new Promise<void>(resolve => { entered = resolve; });
	const directory = new Promise<unknown[]>(resolve => { finish = resolve; });
	const mr = { getAvailableOfType: vi.fn(() => { entered(); return directory; }) };
	const session = { reload: async () => {}, getActiveToolNames: () => ["codemode"] };
	const runtime = { services: { modelRuntime: mr } };
	const conv = { id: "one", session, runtime };
	const messages: any[] = [];
	// Exercise the actual service method and emit invalidation without starting unrelated host services.
	const host = Object.assign(Object.create(ClientSession.prototype), { convs: new Map([["one", conv]]), activeId: "one", imageCatalogRevision: 0, disposed: false, sources: { ready: async () => {}, visible: () => true, catalogRevision: 1 }, sinks: new Set([(message: unknown) => messages.push(message)]) }) as any;
	const request = host.listImageModels({ type: "get_image_models", reqId: "request", conversationId: "one" });
	await started;
	if (change === "conversation") host.activeId = "two";
	if (change === "runtime") conv.runtime = { services: { modelRuntime: mr } };
	if (change === "source") host.sources.catalogRevision++;
	if (change === "configuration") host.emit({ type: "models_config", providers: [] });
	if (change === "reload") await reloadSession(session as unknown as AgentSession);
	if (change === "disposed") host.disposed = true;
	finish([{ provider: "fixture", id: "image", name: "Image", apiKey: "SECRET" }]);
	await request;
	const result = messages.find(message => message.type === "image_models");
	if (change === "disposed") expect(result).toBeUndefined();
	else { expect(result.models).toEqual([]); expect(result.error).toBeTruthy(); }
	expect(JSON.stringify(messages)).not.toContain("SECRET");
});

test("a quiet image tool crossing the silence threshold is reported without aborting", () => {
	vi.useFakeTimers();
	const abort = vi.fn(), emit = vi.fn();
	const conv = { id: "one", session: { isStreaming: true, abort }, lastSdkEventAt: Date.now(), runningToolNames: new Set(["codemode"]), recovery: {} };
	const host = Object.assign(Object.create(ClientSession.prototype), { convs: new Map([["one", conv]]), disposed: false, emit }) as any;
	host.startStallTimer();
	vi.advanceTimersByTime(60 * 60 * 1000);
	expect(emit).toHaveBeenCalledTimes(1);
	expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "agent_silence", conversationId: "one", activity: "tool", phase: "silent" }));
	expect(abort).not.toHaveBeenCalled();
	clearInterval(host.stallTimer);
});


test.each(["before request", "during source readiness"])("image directory handles reload %s", async timing => {
	let finishSource!: () => void, enteredSource!: () => void, finishReload!: () => void;
	const sourceStarted = new Promise<void>(resolve => { enteredSource = resolve; });
	const sourceReady = new Promise<void>(resolve => { finishSource = resolve; });
	const reloadDone = new Promise<void>(resolve => { finishReload = resolve; });
	let activeTools = ["codemode"];
	const session = { reload: async () => { await reloadDone; activeTools = []; }, getActiveToolNames: () => activeTools };
	const mr = { getAvailableOfType: vi.fn(async () => [{ provider: "fixture", id: "image", name: "Image" }]) };
	const conv = { id: "one", session, runtime: { services: { modelRuntime: mr } } };
	const messages: any[] = [];
	const host = Object.assign(Object.create(ClientSession.prototype), { convs: new Map([["one", conv]]), activeId: "one", imageCatalogRevision: 0, disposed: false, sources: { ready: () => { enteredSource(); return sourceReady; }, visible: () => true, catalogRevision: 1 }, sinks: new Set([(message: unknown) => messages.push(message)]) }) as any;
	let reload: Promise<void>;
	if (timing === "before request") reload = reloadSession(session as unknown as AgentSession);
	const request = host.listImageModels({ type: "get_image_models", reqId: "request", conversationId: "one" });
	if (timing === "before request") finishReload();
	await sourceStarted;
	if (timing === "during source readiness") reload = reloadSession(session as unknown as AgentSession);
	finishSource();
	try {
		await request;
		const result = messages.find(message => message.type === "image_models");
		expect(result.codemode).toBe(false);
		if (timing === "during source readiness") {
			expect(result.models).toEqual([]);
			expect(result.error).toBeTruthy();
			expect(mr.getAvailableOfType).not.toHaveBeenCalled();
		} else {
			expect(result.error).toBeUndefined();
			expect(result.models).toHaveLength(1);
		}
	} finally { finishReload(); await reload!; }
});
