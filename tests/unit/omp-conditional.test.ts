import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ClientStateStore } from "../../server/client-state.js";
import { OmpCommandRejectedError, type OmpFrame } from "../../server/omp/transport.js";
import { OmpWorkbench } from "../../server/omp/workbench.js";
import type { ClientMessage, ServerMessage } from "../../server/protocol.js";
import { WikiService } from "../../server/wiki-service.js";

// The binary test exercises disabled devices and an empty account store.
// Simulate only the RPC peer here, keeping real workbench admission, routing,
// command handling, event projection and cleanup.
async function fixture() {
	const root = await mkdtemp(join(tmpdir(), "omp-conditional-"));
	const data = join(root, "data"), project = join(root, "project");
	await Promise.all([data, project].map(path => mkdir(path)));
	const wb = new OmpWorkbench("conditional", project, new ClientStateStore(data), () => false, new WikiService(data));
	const chat = wb["active"], conversationId = wb.conversationId;
	const messages: ServerMessage[] = [];
	const sink = (message: ServerMessage) => { messages.push(message); };
	wb.attach(sink);
	let sequence = 0;
	const event = (frame: OmpFrame) => chat["event"]({ frame, conversationId, generation: "fixture", sequence: ++sequence }, () => {});
	const request = vi.fn(async (_type: string, _payload?: Record<string, unknown>): Promise<{ data?: unknown }> => ({}));
	Object.assign(chat, { runtime: { transport: { request }, close: async () => {} } });
	chat.state.omp!.ready = true;
	const audio = (action: Extract<ClientMessage, { type: "omp_audio" }>["action"], captureId: string, extra = {}) =>
		wb.handle({ type: "omp_audio", action, conversationId, captureId, ...extra }, sink);
	return { wb, chat, request, messages, conversationId, event, audio, sink, async close() {
		try { await wb.close(); } finally { await rm(root, { recursive: true, force: true }); }
	} };
}

it("keeps unbound audio unavailable until OMP is ready", async () => {
	const { audio, request, messages, chat, close } = await fixture();
	try {
		chat.state.omp!.ready = false;
		await audio("live_connect", "early", { sdpOffer: "offer" });
		expect(request).not.toHaveBeenCalled();
		expect(messages).toContainEqual(expect.objectContaining({ captureId: "early", event: "live_end", error: "Audio unavailable" }));
		expect(chat.busy).toBe(false);
	} finally { await close(); }
});

it("keeps ownership on a failed stop and releases it on retry or runtime exit", async () => {
	const { audio, request, messages, chat, close } = await fixture();
	try {
		request.mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce(Error("stop unavailable"));
		await audio("live_connect", "bad-answer", { sdpOffer: "offer" });
		expect(messages).toContainEqual(expect.objectContaining({ event: "start_failed" }));
		expect(messages).toContainEqual(expect.objectContaining({ event: "stop_failed" }));
		expect(chat.busy).toBe(true);
		await audio("live_stop", "bad-answer");
		expect(request.mock.calls.map(call => call[0])).toEqual(["live_connect", "live_stop", "live_stop"]);
		expect(chat.busy).toBe(false);
		request.mockResolvedValueOnce({ data: { sdpAnswer: "answer" } });
		await audio("live_connect", "active", { sdpOffer: "offer" });
		chat.audio.closed(Error("runtime stopped"));
		expect(messages).toContainEqual(expect.objectContaining({ captureId: "active", event: "live_end", error: "runtime stopped" }));
		expect(chat.busy).toBe(false);
	} finally { await close(); }
});

it("binds WebRTC signaling, mute and stop to the same capture and recovers from a failed offer", async () => {
	const { audio, request, messages, event, chat, close } = await fixture();
	try {
		await audio("live_start", "desktop");
		await audio("dictation_start", "desktop");
		await audio("live_connect", "bad", { sdpOffer: "" });
		expect(request).not.toHaveBeenCalled();
		request.mockRejectedValueOnce(new OmpCommandRejectedError("No signaling service"));
		await audio("live_connect", "bad", { sdpOffer: "offer" });
		expect(chat.busy).toBe(false);
		expect(messages).toContainEqual(expect.objectContaining({ captureId: "bad", event: "live_end", error: "No signaling service" }));
		request.mockResolvedValueOnce({ data: { sdpAnswer: "answer", voice: "test" } });
		await audio("live_connect", "call", { sdpOffer: "offer", voice: " test " });
		expect(request).toHaveBeenLastCalledWith("live_connect", { sdpOffer: "offer", voice: "test" });
		expect(messages).toContainEqual(expect.objectContaining({ captureId: "call", event: "live_connected", sdpAnswer: "answer" }));
		await audio("live_stop", "bad");
		await audio("live_mute", "bad");
		expect(request).toHaveBeenCalledTimes(2);
		request.mockResolvedValueOnce({ data: { muted: true } });
		await audio("live_mute", "call", { muted: true });
		expect(messages).toContainEqual(expect.objectContaining({ captureId: "call", event: "live_mute", muted: true }));
		await audio("live_stop", "call");
		expect(request).toHaveBeenLastCalledWith("live_stop", {});
		event({ type: "live_end" });
		expect(chat.busy).toBe(false);
	} finally { await close(); }
});

it("keeps desktop dictation separate from live audio and stops capture on last disconnect", async () => {
	const { wb, chat, audio, request, event, messages, close, sink } = await fixture();
	try {
		chat.state.omp!.desktopAudio = true;
		await audio("dictation_start", "words");
		expect(request).toHaveBeenCalledWith("dictation_start", { captureId: "words" });
		await audio("live_start", "call");
		expect(request).toHaveBeenCalledTimes(1);
		event({ type: "dictation_end", captureId: "old", text: "stale" });
		expect(chat.busy).toBe(true);
		request.mockResolvedValueOnce({ data: { text: "draft" } });
		await audio("dictation_stop", "words");
		expect(request).toHaveBeenLastCalledWith("dictation_stop", {});
		event({ type: "dictation_end", captureId: "words", text: "draft" });
		expect(messages.filter(m => m.type === "omp_audio_event")).toEqual([
			expect.objectContaining({ captureId: "call", event: "live_end", error: "Audio capture already active" }),
			expect.objectContaining({ captureId: "words", event: "dictation_end", text: "draft" }),
		]);
		await audio("live_start", "call");
		expect(request).toHaveBeenLastCalledWith("live_start", {});
		wb.detach(sink);
		expect(request).toHaveBeenLastCalledWith("live_stop", {});
		event({ type: "live_end" });
		expect(chat.busy).toBe(false);
	} finally { await close(); }
});

it("sends signaling only to its socket and releases the microphone when that socket leaves", async () => {
	const { wb, audio, request, conversationId, event, messages, close, sink, chat } = await fixture();
	const other = vi.fn();
	wb.attach(other);
	try {
		request.mockResolvedValueOnce({ data: { sdpAnswer: "private answer" } });
		await audio("live_connect", "call", { sdpOffer: "offer" });
		event({ type: "live_transcript", text: "private transcript" });
		expect(messages).toContainEqual(expect.objectContaining({ event: "live_transcript", text: "private transcript" }));
		expect(other).not.toHaveBeenCalledWith(expect.objectContaining({ type: "omp_audio_event" }));
		await wb.handle({ type: "omp_audio", conversationId, action: "live_mute", captureId: "call", muted: true }, other);
		expect(request).toHaveBeenCalledTimes(1);
		await wb.handle({ type: "omp_audio", conversationId, action: "live_connect", captureId: "second", sdpOffer: "second offer" }, other);
		expect(other).toHaveBeenCalledWith(expect.objectContaining({ captureId: "second", event: "live_end", error: "Audio capture already active" }));
		expect(chat.busy).toBe(true);
		wb.detach(sink);
		expect(request).toHaveBeenLastCalledWith("live_stop", {});
		event({ type: "live_end" });
		expect(chat.busy).toBe(false);
	} finally { await close(); }
});

it("finishes releasing an unowned microphone after the first native stop is refused", async () => {
	const { wb, chat, request, audio, sink, messages, event, close } = await fixture();
	try {
		vi.useFakeTimers();
		chat.state.omp!.desktopAudio = true;
		await audio("live_start", "lost");
		let refuse!: (reason: Error) => void;
		request.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; }));
		const stopping = audio("live_stop", "lost");
		wb.detach(sink);
		refuse(new OmpCommandRejectedError("Busy"));
		await stopping;
		expect(chat.busy).toBe(true);
		event({ type: "live_transcript", text: "late" });
		await vi.advanceTimersByTimeAsync(3000);
		expect(request.mock.calls.map(([name]) => name)).toEqual(["live_start", "live_stop", "live_stop"]);
		expect(chat.busy).toBe(false);
		expect(messages).not.toContainEqual(expect.objectContaining({ type: "omp_audio_event", text: "late" }));
		wb.attach(sink);
		await audio("live_start", "new");
		await vi.advanceTimersByTimeAsync(5000);
		expect(chat.busy).toBe(true);
		expect(request).toHaveBeenCalledTimes(4);
		event({ type: "live_end" });
	} finally { vi.useRealTimers(); await close(); }
});

it("cancels a pending WebRTC handshake, ignores its late answer and lets a paused session stop", async () => {
	const { wb, audio, request, event, messages, close, chat } = await fixture();
	try {
		let answer!: (value: { data: unknown }) => void;
		request.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
		const started = audio("live_connect", "first", { sdpOffer: "offer" });
		Object.assign(wb, { paused: () => true });
		await audio("live_stop", "first");
		expect(request).toHaveBeenLastCalledWith("live_stop", {});
		event({ type: "live_end" });
		answer({ data: { sdpAnswer: "late" } });
		await started;
		expect(messages).not.toContainEqual(expect.objectContaining({ event: "live_connected" }));
		expect(chat.busy).toBe(false);
		await audio("live_connect", "paused", { sdpOffer: "offer" });
		expect(messages).toContainEqual(expect.objectContaining({ captureId: "paused", event: "live_end", error: expect.any(String) }));
	} finally { await close(); }
});

it("refreshes the enabled provider and exposes only projected logout account fields", async () => {
	const { wb, chat, messages, request, conversationId, close } = await fixture();
	const provider = "example";
	let authenticated = false;
	const account = { provider, credentialId: 22, type: "oauth", label: "test", active: true };
	try {
		request.mockImplementation(async command => {
			if (command === "get_available_models") return { data: { models: [] } };
			if (command === "get_login_providers") return { data: { providers: [
				{ id: provider, name: "Example", authenticated }, { id: "disabled", name: "Unavailable", available: false },
			] } };
			if (command === "get_logout_accounts") return { data: { accounts: authenticated ? [{ ...account, extra: "unused" }, {}] : [] } };
			if (command === "login" || command === "logout") authenticated = command === "login";
			return {};
		});
		await wb.handle({ type: "list_models" });
		await wb.handle({ type: "login_provider", conversationId, provider: "disabled" });
		await wb.handle({ type: "login_provider", conversationId: "previous", provider });
		expect(authenticated).toBe(false);
		await wb.handle({ type: "login_provider", conversationId, provider });
		expect(request).toHaveBeenCalledWith("login", { providerId: provider });
		expect(chat.accounts[0].loggedIn).toBe(true);
		await wb.handle({ type: "list_logout_accounts", conversationId, requestId: "list", provider });
		expect(messages).toContainEqual({ type: "logout_accounts", conversationId, requestId: "list", provider, accounts: [account] });
		await wb.handle({ type: "logout_provider", conversationId: "previous", requestId: "old", provider, credentialId: 22 });
		expect(authenticated).toBe(true);
		chat.state.isStreaming = true;
		await wb.handle({ type: "logout_provider", conversationId, requestId: "logout", provider, credentialId: 22 });
		expect(authenticated).toBe(true);
		chat.state.isStreaming = false;
		await wb.handle({ type: "logout_provider", conversationId, requestId: "logout", provider, credentialId: 22 });
		expect(request).toHaveBeenCalledWith("logout", { providerId: provider, credentialId: 22 });
		expect(chat.accounts[0].loggedIn).toBe(false);
		expect(messages).toContainEqual({ type: "logout_accounts", conversationId, requestId: "logout", provider, accounts: [] });
	} finally { await close(); }
});

it("matches prediction requests and routes accepted and rejected suggestions to OMP", async () => {
	const { wb, messages, request, conversationId, close } = await fixture();
	const input = { text: "autocomp", cursor: 8 };
	const msg = { type: "omp_prediction" as const, conversationId, requestId: "completion", ...input };
	try {
		await wb.handle({ ...msg, conversationId: "other" });
		await wb.handle({ ...msg, cursor: 9 });
		expect(request).not.toHaveBeenCalled();
		request.mockResolvedValueOnce({ data: { suffix: "lete" } });
		await wb.handle(msg);
		expect(request).toHaveBeenCalledWith("predict_word", input);
		expect(messages).toContainEqual({ type: "omp_prediction_result", conversationId, requestId: msg.requestId, suffix: "lete" });
		for (const accepted of [true, false]) {
			const feedback = { suggestion: "lete", accepted };
			await wb.handle({ ...msg, feedback });
			expect(request).toHaveBeenLastCalledWith("predict_word_feedback", { ...input, ...feedback });
		}
		request.mockRejectedValueOnce(Error("Unavailable"));
		await wb.handle(msg);
		expect(messages.filter(m => m.type === "omp_prediction_result")).toHaveLength(1);
	} finally { await close(); }
});

it("lets OMP coalesce prediction requests while its engine is starting", async () => {
	const { wb, messages, request, conversationId, close } = await fixture();
	let finish!: (result: { data: unknown }) => void;
	request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
		.mockResolvedValueOnce({ data: { suffix: "plete" } });
	const draft = { type: "omp_prediction" as const, conversationId, requestId: "first", text: "autoc", cursor: 5 };
	const first = wb.handle(draft);
	try {
		await wb.handle({ ...draft, requestId: "latest", text: "autocom", cursor: 7 });
		expect(request).toHaveBeenCalledTimes(2);
		expect(messages).toContainEqual({ type: "omp_prediction_result", conversationId, requestId: "latest", suffix: "plete" });
	} finally {
		finish({ data: { suffix: null } });
		await first;
		await close();
	}
});
