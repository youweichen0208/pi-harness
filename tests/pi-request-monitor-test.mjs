import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { offlineCase } from "./lib/pi-suite.mjs";

await offlineCase("request monitor captures live hybrid hook telemetry, detail diff, export, clear, and read-only historical view", async c => {
	c.reply = (_body, n) => {
		if (n === 1) return { text: "turn 1", inputTokens: 8, cacheRead: 0, cacheWrite: 6000, outputTokens: 30, headers: { "x-request-id": "req-turn-1", "set-cookie": "secret=1" } };
		if (n === 2) return { text: "turn 2", inputTokens: 8, cacheRead: 6000, cacheWrite: 1200, outputTokens: 25, headers: { "x-request-id": "req-turn-2" } };
		// Simulated cache bust: cacheRead drops from 7200 down to 2000
		if (n === 3) return { text: "turn 3", inputTokens: 8, cacheRead: 2000, cacheWrite: 6000, outputTokens: 20, headers: { "x-request-id": "req-turn-3" } };
		return { text: "ok", inputTokens: 8, cacheRead: 8000, cacheWrite: 200, outputTokens: 10 };
	};
	const wire = await c.start();
	const cid = wire.state.conversationId;
	const api = (path, headers = {}) => fetch(c.url + path, { headers: { origin: c.url, ...headers } });

	// 1. Auth & validation guards follow repo HTTP conventions
	assert.equal((await fetch(c.url + `/api/requests?clientId=${c.clientId}&conversationId=${cid}`, { headers: { origin: "https://evil.example" } })).status, 403);
	assert.equal((await api(`/api/requests?clientId=unknown&conversationId=${cid}`)).status, 403);
	assert.equal((await api(`/api/requests?clientId=${c.clientId}&conversationId=other-conv`)).status, 403);
	assert.equal((await api(`/api/requests?clientId=${c.clientId}`)).status, 400);
	assert.equal((await api(`/api/requests?clientId=${c.clientId}&conversationId=${cid}&since=notanumber`)).status, 400);
	assert.equal((await api(`/api/request-detail?clientId=${c.clientId}&conversationId=${cid}&seq=0`)).status, 400);
	assert.equal((await fetch(c.url + "/api/requests-clear", { method: "POST", headers: { origin: c.url, "content-type": "text/plain" }, body: "{}" })).status, 403);

	// 2. Run 3 turns and verify live hybrid hook telemetry + incremental since=seq + CACHE_PREFIX_BUST
	await wire.turn("first turn");
	await wire.turn("second turn");
	const res2 = await api(`/api/requests?clientId=${c.clientId}&conversationId=${cid}`);
	assert.equal(res2.status, 200);
	assert.equal(res2.headers.get("cache-control"), "no-store");
	const snap2 = await res2.json();
	assert.equal(snap2.captureMode, "hybrid", "live Worker emits hook telemetry");
	assert.equal(snap2.records.length, 2);
	assert.equal(snap2.records[0].source, "hook");
	assert.ok(snap2.records[0].systemHash, "hook captured systemHash");
	assert.ok(snap2.records[0].toolsHash, "hook captured toolsHash");
	assert.ok(snap2.records[0].logicalToolsCount > 0, "hook captured logicalToolsCount");
	assert.equal(snap2.records[0].attempts[0].safeResponseHeaders?.["x-request-id"], "req-turn-1");
	assert.equal(snap2.records[0].attempts[0].safeResponseHeaders?.["set-cookie"], undefined, "sensitive response headers never collected");
	assert.equal(snap2.records[1].prefixMutated, false, "stable turn 2 prefix not mutated");
	assert.equal(snap2.records[1].systemChanged, false);
	assert.equal(snap2.records[1].toolsChanged, false);
	assert.equal(snap2.summary.cacheBustCount, 0);
	assert.equal(snap2.nextSeq, 2);

	await wire.turn("third turn triggers bust");
	const resInc = await api(`/api/requests?clientId=${c.clientId}&conversationId=${cid}&since=2`);
	assert.equal(resInc.status, 200);
	const snapInc = await resInc.json();
	assert.equal(snapInc.records.length, 1, "since=2 returns only incremental seq #3");
	assert.equal(snapInc.records[0].seq, 3);
	assert.equal(snapInc.summary.cacheBustCount, 1);
	const bust = snapInc.alerts.find(a => a.code === "CACHE_PREFIX_BUST");
	assert(bust, "CACHE_PREFIX_BUST alert fired");
	assert.deepEqual(bust.requestSeqs, [3]);

	// 3. Detail endpoint returns full record + previous baseline comparison
	const detailRes = await api(`/api/request-detail?clientId=${c.clientId}&conversationId=${cid}&seq=3`);
	assert.equal(detailRes.status, 200);
	const detail = await detailRes.json();
	assert.equal(detail.record.seq, 3);
	assert.equal(detail.previousRecord?.seq, 2);
	assert.equal(detail.previousRecord?.systemHash, detail.record.systemHash);
	assert.ok(Array.isArray(detail.record.messageSkeleton) && detail.record.messageSkeleton.length >= 3);

	// 4. Sanitized diagnostic export strips systemPreview
	const expRes = await api(`/api/request-export?clientId=${c.clientId}&conversationId=${cid}`);
	assert.equal(expRes.status, 200);
	assert.match(expRes.headers.get("content-disposition") ?? "", /attachment; filename="pi-requests-/);
	const bundle = await expRes.json();
	assert.equal(bundle.schemaVersion, 1);
	assert.equal(bundle.records.length, 3);
	assert.equal(bundle.records.every(r => r.systemPreview === undefined), true, "export strips systemPreview");
	assert.equal(bundle.summary.cacheBustCount, 1);

	// 5. Restart host -> persisted hybrid telemetry is served read-only WITHOUT spawning a Worker
	const wire2 = await c.restart();
	assert.equal(wire2.state.conversationId, cid);
	assert.equal(wire2.state.runtime?.readOnly, true, "reopened historical session stays read-only (no Worker)");
	const histRes = await fetch(c.url + `/api/requests?clientId=${c.clientId}&conversationId=${cid}`, { headers: { origin: c.url } });
	assert.equal(histRes.status, 200);
	const histSnap = await histRes.json();
	assert.equal(histSnap.captureMode, "hybrid", "persisted telemetry survives restart without spawning Worker");
	assert.equal(histSnap.records.length, 3);
	assert.equal(histSnap.summary.cacheBustCount, 1);
	assert.equal(wire2.state.runtime?.readOnly, true, "reading /api/requests did not spawn a Worker");

	// 6. POST /api/requests-clear clears hook telemetry and degrades cleanly to transcript-only
	const clearRes = await fetch(c.url + "/api/requests-clear", {
		method: "POST",
		headers: { origin: c.url, "content-type": "application/json" },
		body: JSON.stringify({ clientId: c.clientId, conversationId: cid }),
	});
	assert.equal(clearRes.status, 200);
	const afterClear = await (await fetch(c.url + `/api/requests?clientId=${c.clientId}&conversationId=${cid}`, { headers: { origin: c.url } })).json();
	assert.equal(afterClear.captureMode, "transcript-only");
	assert.equal(afterClear.records.length, 3, "transcript-only fallback still analyzes all 3 turns");
});

await offlineCase("request monitor tracks HTTP 429 retry attempts and cleans up telemetry + subagent transcripts on delete while preserving worktrees", async c => {
	c.reply = (_body, n) => {
		if (n === 1) {
			return {
				httpError: 429,
				type: "rate_limit_error",
				headers: { "retry-after": "0", "x-request-id": "req-429-1" },
				message: "Rate limit exceeded",
			};
		}
		return { text: "recovered after retry", inputTokens: 10, cacheRead: 0, cacheWrite: 500, outputTokens: 25, headers: { "x-request-id": "req-200-2" } };
	};
	const wire = await c.start({ settings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 50, maxDelayMs: 100 } } });
	const cid = wire.state.conversationId;
	await wire.turn("trigger retry");

	const res = await fetch(c.url + `/api/requests?clientId=${c.clientId}&conversationId=${cid}`, { headers: { origin: c.url } });
	assert.equal(res.status, 200);
	const snap = await res.json();
	assert.equal(snap.captureMode, "hybrid");
	assert.equal(snap.records.length, 1, "retry collapsed into one logical RequestRecord");
	const rec = snap.records[0];
	assert.ok(rec.attempts.length >= 2, `expected >= 2 attempts, got ${rec.attempts.length}`);
	assert.equal(rec.attempts[0].httpStatus, 429);
	assert.equal(rec.attempts[0].outcome, "http_error");
	assert.equal(rec.attempts.at(-1).httpStatus, 200);
	assert.equal(rec.attempts.at(-1).outcome, "ok");
	assert(snap.alerts.some(a => a.code === "PROVIDER_HTTP_ERROR"), "429 attempt triggers PROVIDER_HTTP_ERROR");

	// Seed a subagent .jsonl transcript and a retained worktree under this conversation, then delete_session
	const telemetryFile = join(c.data, "pi", "telemetry", `${cid}.jsonl`);
	assert.equal(existsSync(telemetryFile), true, "telemetry file persisted");
	const subDir = join(c.data, "pi", "subagents", cid);
	const wtFile = join(subDir, "worktrees", "wt-keep", "kept.txt");
	const childJsonl = join(subDir, "99999999-9999-4999-8999-999999999999.jsonl");
	mkdirSync(join(subDir, "worktrees", "wt-keep"), { recursive: true });
	writeFileSync(childJsonl, "{\"type\":\"session\"}\n");
	writeFileSync(wtFile, "keep me per ADR 002/003\n");

	const sessionFile = wire.state.sessionFile;
	assert.ok(sessionFile);
	// Switching away from the active conversation emits an earlier snapshot
	// and catalog while the old worker is still closing. Wait for removal.
	const listed = e => e.type === "sessions" && e.cwd === wire.state.cwd;
	const includesSession = e => e.sessions.some(s => s.path === sessionFile);
	await wire.request({ type: "list_sessions" }, e => listed(e) && includesSession(e), "session before removal");
	await wire.request({ type: "delete_session", path: sessionFile },
		e => listed(e) && !includesSession(e) && wire.id !== cid, "catalog after session removal");

	assert.equal(existsSync(sessionFile), false, "conversation file removed on delete_session");
	assert.equal(existsSync(telemetryFile), false, "telemetry file removed on delete_session");
	assert.equal(existsSync(childJsonl), false, "subagent .jsonl transcript removed on delete_session");
	assert.equal(existsSync(wtFile), true, "retained subagent worktree preserved per ADR 002/003");
});

await offlineCase("request monitor normalizes inclusive-input proxy responses", async c => {
	c.reply = (_body, n) => {
		if (n === 1) return { text: "k1", inputTokens: 1513, cacheRead: 0, cacheWrite: 1280, outputTokens: 20 };
		if (n === 2) return { text: "k2", inputTokens: 1954, cacheRead: 1280, cacheWrite: 512, outputTokens: 20 };
		return { text: "k3", inputTokens: 5027, cacheRead: 4608, cacheWrite: 256, outputTokens: 20 };
	};
	const wire = await c.start();
	const cid = wire.state.conversationId;
	await wire.turn("m1");
	await wire.turn("m2");
	await wire.turn("m3");
	const res = await fetch(c.url + `/api/requests?clientId=${c.clientId}&conversationId=${cid}`, { headers: { origin: c.url } });
	assert.equal(res.status, 200);
	const snap = await res.json();
	assert.equal(snap.summary.usageSemantics, "inclusive-input");
	assert(snap.alerts.some(a => a.code === "INCLUSIVE_INPUT_TOKENS"));
	assert(snap.summary.cacheHitRate > 0.65, "normalized hit rate exceeds halved 50% cap: " + snap.summary.cacheHitRate);
	assert.equal(snap.summary.cacheBustCount, 0);
});

await offlineCase("request monitor observes restricted Wiki assistant via provider-option wrapper without registering extensions", async c => {
	c.reply = () => ({ text: "wiki answer", inputTokens: 20, cacheRead: 0, cacheWrite: 200, outputTokens: 15, headers: { "x-request-id": "req-wiki-1" } });
	const wire = await c.start({ entry: "wiki" });
	const cid = wire.state.conversationId;
	await wire.turn("summarize doc");

	const res = await fetch(c.url + `/api/requests?clientId=${c.clientId}&conversationId=${cid}`, { headers: { origin: c.url } });
	assert.equal(res.status, 200);
	const snap = await res.json();
	assert.equal(snap.captureMode, "hybrid", "restricted Wiki assistant emits live hook telemetry without extensions");
	assert.equal(snap.records.length, 1);
	assert.equal(snap.records[0].actor, "wiki");
	assert.equal(snap.records[0].actorKey, "assistant:wiki");
	assert.equal(snap.records[0].attempts[0].safeResponseHeaders?.["x-request-id"], "req-wiki-1");
	assert.equal(snap.alerts.some(a => a.code === "RESTRICTED_TOOL_LEAK"), false, "no restricted tool leak on clean Wiki session");
});
