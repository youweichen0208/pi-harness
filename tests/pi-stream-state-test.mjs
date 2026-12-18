// Synchronous providers may advance the shared partial before the session
// subscriber receives its corresponding delta. Reconstruct what Web sees.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { SessionEvents } from "../dist/server/pi/events.js";

function stream(t) {
	let publish;
	const sent = [];
	const session = {
		sessionManager: SessionManager.inMemory(process.cwd()),
		subscribe(listener) { publish = listener; return () => {}; },
		getSessionStats: () => ({}), getContextUsage: () => undefined,
		getActiveToolNames: () => [], getAvailableThinkingLevels: () => [],
		settingsManager: { getCacheWarmingMode: () => "off" },
		getSteeringMessages: () => [], getFollowUpMessages: () => [],
	};
	const events = new SessionEvents(session, {}, event => sent.push(event));
	t.after(() => events.dispose());
	const update = (kind, text, delta, extra = {}) => {
		const block = { type: kind, [kind]: text, ...extra };
		const message = { timestamp: 123, role: "assistant", content: [block] };
		if (delta === undefined) publish({ type: "message_start", message });
		else publish({ type: "message_update", message, assistantMessageEvent: { type: kind + "_delta", contentIndex: 0, delta } });
	};
	return { update, sent, session, events };
}

for (const kind of ["text", "thinking"]) {
	test(kind + " handles coalesced snapshots and legitimate repeated substrings", t => {
		const { update, sent } = stream(t);
		const body = "Open document";
		update(kind, body);
		update(kind, body, body);
		assert.equal(sent.filter(e => e.type === "delta").length, 0, "initial partial already includes the delta");
		update(kind, body.repeat(2), body);
		assert.equal(sent.filter(e => e.type === "delta").length, 1, "a real repetition is preserved");
		update(kind, "replacement", "re");
		assert.equal(sent.at(-1).type, "state");
		assert.equal(sent.at(-1).state.streamingMessage.content[0][kind], "replacement");
	});
}
test("bounded and redacted blocks cannot expose a raw delta", t => {
	const { update, sent } = stream(t);
	update("thinking", "", undefined, { redacted: true });
	update("thinking", "hidden", "hidden", { redacted: true });
	update("text", "a".repeat(200000));
	update("text", "a".repeat(200000) + "hidden", "hidden");
	assert(!JSON.stringify(sent).includes("hidden"));
});

test("cache warming reports its own costs from public session usage without double counting or sharing prompt data", t => {
	const { session, events } = stream(t);
	session.getSessionStats = () => ({ totalMessages: 2, cost: 1.125 });
	session.settingsManager.getCacheWarmingMode = () => "idle";
	session.cacheWarmingStatus = { state: "scheduled", nextWarmAt: 54321, decision: { private: "hidden" } };
	for (const [kind, total] of [["cache_warm", 0.125], ["other", 1]]) {
		session.sessionManager.appendUsage(kind, "fixture", "local", { cost: { total } });
	}
	const { stats } = events.snapshot();
	assert.equal(stats.cost, 1.125);
	assert.deepEqual(stats.cacheWarming, { mode: "idle", state: "scheduled", nextWarmAt: 54321, cost: 0.125 });
});
