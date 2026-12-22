import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	cleanupConversationArtifacts,
	pruneTelemetryDir,
	RequestTelemetryStore,
} from "../../server/pi/request-telemetry-store.js";
import type { TelemetryDraft } from "../../server/pi/request-collector.js";

const tempDirs: string[] = [];
function makeTmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-telemetry-test-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeDraft(overrides: Partial<TelemetryDraft> = {}): TelemetryDraft {
	return {
		localSeq: 1,
		source: "hook",
		actor: "parent-normal",
		actorKey: "parent",
		startedAt: 100_000,
		endedAt: 100_500,
		durationMs: 500,
		provider: "anthropic",
		api: "anthropic-messages",
		model: "claude-sonnet-4-5",
		thinkingLevel: "medium",
		cacheRetention: "short",
		ttlMs: 300_000,
		structureKnown: true,
		logicalMessageCount: 2,
		logicalToolsCount: 2,
		logicalToolSchemaChars: 800,
		systemHash: "sys_aaa",
		toolsHash: "tools_aaa",
		prefixHash: "pfx_aaa",
		messageHashes: ["m0", "m1"],
		tools: [
			{ name: "read", schemaChars: 400 },
			{ name: "grep", schemaChars: 400 },
		],
		usage: { input: 20, output: 30, cacheRead: 1000, cacheWrite: 200, promptTokens: 1220, totalTokens: 1250 },
		attempts: [{ attempt: 1, startedAt: 100_000, httpStatus: 200, outcome: "ok" }],
		stopReason: "stop",
		...overrides,
	};
}

describe("RequestTelemetryStore", () => {
	it("assigns host-owned monotonic seq and preserves diff baselines across store reload (Worker LRU eviction)", () => {
		const dataDir = makeTmp();
		const sessionId = "11111111-1111-4111-8111-111111111111";

		// Runtime 1 records turn #1
		const store1 = new RequestTelemetryStore(dataDir);
		const r1 = store1.ingest(
			{ sessionId, runtimeId: "rt-1", entryType: "chat" },
			makeDraft({ localSeq: 1, startedAt: 100_000, systemHash: "sys1", toolsHash: "t1", messageHashes: ["h0", "h1"] }),
		);
		expect(r1?.seq).toBe(1);
		expect(r1?.runtimeId).toBe("rt-1");

		// Simulate Worker eviction + cold reload in a fresh store instance (Runtime 2 resets localSeq to 1!)
		const store2 = new RequestTelemetryStore(dataDir);
		const r2 = store2.ingest(
			{ sessionId, runtimeId: "rt-2", entryType: "chat" },
			makeDraft({
				localSeq: 1,
				startedAt: 110_000,
				systemHash: "sys2", // drifted!
				toolsHash: "t2", // mutated!
				messageHashes: ["h0", "h1_MUTATED", "h2"], // prefix mutated!
				logicalMessageCount: 3,
				tools: [{ name: "read", schemaChars: 400 }, { name: "bash", schemaChars: 500 }],
			}),
		);
		expect(r2?.seq).toBe(2); // Monotonic across eviction!
		expect(r2?.runtimeId).toBe("rt-2");
		expect(r2?.systemChanged).toBe(true);
		expect(r2?.toolsChanged).toBe(true);
		expect(r2?.toolsAdded).toEqual(["bash"]);
		expect(r2?.toolsRemoved).toEqual(["grep"]);
		expect(r2?.prefixMutated).toBe(true);

		const snap = store2.snapshot({ conversationId: sessionId, sessionId, cwd: dataDir });
		expect(snap.captureMode).toBe("hybrid");
		expect(snap.records).toHaveLength(2);
		expect(snap.alerts.map(a => a.code)).toEqual(
			expect.arrayContaining(["PREFIX_MUTATED_MID_SESSION", "SYSTEM_PROMPT_DRIFT", "TOOLS_SCHEMA_MUTATION"]),
		);
	});

	it("does not flag the next request as a prefix mutation when only a one-shot ephemeral tail note disappeared", () => {
		const store = new RequestTelemetryStore(makeTmp());
		const id = { sessionId: "44444444-4444-4444-8444-444444444444", runtimeId: "rt", entryType: "chat" as const };
		store.ingest(id, makeDraft({ localSeq: 1, messageHashes: ["h0", "h1", "note"], logicalMessageCount: 3,
			syntheticMessages: [{ customType: "harness:task-context", index: 2, isTail: true, chars: 700 }] }));
		const next = store.ingest(id, makeDraft({ localSeq: 2, startedAt: 101_000, messageHashes: ["h0", "h1", "reply", "result"], logicalMessageCount: 4 }));
		expect(next?.prefixMutated).toBe(false);
		const rewritten = store.ingest(id, makeDraft({ localSeq: 3, startedAt: 102_000, messageHashes: ["h0", "h1_EDITED", "reply", "result", "x"], logicalMessageCount: 5 }));
		expect(rewritten?.prefixMutated).toBe(true);
	});

	it("overwrites forged Worker identity/actor and enforces restricted tool leak policies", () => {
		const dataDir = makeTmp();
		const chatId = "22222222-2222-4222-8222-222222222222";
		const wikiId = "33333333-3333-4333-8333-333333333333";
		const store = new RequestTelemetryStore(dataDir);

		const chatRec = store.ingest(
			{ sessionId: chatId, runtimeId: "real-rt", entryType: "chat" },
			{
				...makeDraft({
					actor: "unattributed",
					tools: [{ name: "read", schemaChars: 100 }, { name: "bash", schemaChars: 100 }],
				}),
				runtimeId: "forged-rt",
				seq: 999,
			},
		);
		expect(chatRec?.seq).toBe(1);
		expect(chatRec?.runtimeId).toBe("real-rt");
		expect(chatRec?.actor).toBe("parent-normal");
		const chatSnap = store.snapshot({ conversationId: chatId, sessionId: chatId, cwd: dataDir });
		expect(chatSnap.records[0]?.actor).toBe("parent-normal");

		// Forged Restricted Wiki Worker claims parent-normal
		const wikiRec = store.ingest(
			{ sessionId: wikiId, runtimeId: "wiki-rt", entryType: "wiki" },
			makeDraft({
				actor: "parent-normal",
				tools: [{ name: "wiki_read", schemaChars: 100 }, { name: "bash", schemaChars: 100 }],
			}),
		);
		expect(wikiRec?.actor).toBe("wiki");
		expect(wikiRec?.actorKey).toBe("assistant:wiki");
		const wikiSnap = store.snapshot({
			conversationId: wikiId,
			sessionId: wikiId,
			cwd: dataDir,
			policy: { restrictedAllowedTools: new Set(["wiki_read", "wiki_search"]) },
		});
		expect(wikiSnap.alerts.some(a => a.code === "RESTRICTED_TOOL_LEAK")).toBe(true);
	});

	it("rejects oversized records (>16 KiB) and rate-limits floods without throwing", () => {
		const dataDir = makeTmp();
		const sessionId = "44444444-4444-4444-8444-444444444444";
		let clock = 50_000;
		const store = new RequestTelemetryStore(dataDir, () => clock);

		// Oversized record rejected
		const huge = store.ingest(
			{ sessionId, runtimeId: "rt-1", entryType: "chat" },
			makeDraft({ systemPreview: "X".repeat(20_000) }),
		);
		expect(huge).toBeNull();
		expect(store.droppedCount).toBe(1);

		// Flood > 60 records within 10s
		let accepted = 0;
		for (let i = 1; i <= 75; i++) {
			const res = store.ingest(
				{ sessionId, runtimeId: "rt-1", entryType: "chat" },
				makeDraft({ localSeq: i, startedAt: clock + i }),
			);
			if (res) accepted++;
		}
		expect(accepted).toBe(60);
		expect(store.droppedCount).toBe(16);
	});

	it("marks in-flight records orphaned on Worker crash and flushes them to disk", () => {
		const dataDir = makeTmp();
		const sessionId = "55555555-5555-4555-8555-555555555555";
		let clock = 200_000;
		const store = new RequestTelemetryStore(dataDir, () => clock);

		const open = store.ingest(
			{ sessionId, runtimeId: "crash-rt", entryType: "chat" },
			makeDraft({
				localSeq: 1,
				startedAt: clock,
				endedAt: undefined,
				durationMs: undefined,
				stopReason: undefined,
				attempts: [{ attempt: 1, startedAt: clock, outcome: "in_flight" }],
			}),
		);
		expect(open?.seq).toBe(1);

		clock += 1200;
		const swept = store.markOrphaned(sessionId, "crash-rt", "Pi worker exited (SIGKILL)");
		expect(swept).toBe(1);

		// Reload from disk to verify persistence
		const reloaded = new RequestTelemetryStore(dataDir);
		const detail = reloaded.detail({ conversationId: sessionId, sessionId, cwd: dataDir }, 1);
		expect(detail?.record.stopReason).toBe("aborted");
		expect(detail?.record.attempts[0].outcome).toBe("orphaned");
		expect(detail?.record.errorMessage).toContain("SIGKILL");
	});

	it("enforces rolling 500-record cap while preserving lastSeq and diff baseline", () => {
		const dataDir = makeTmp();
		const sessionId = "66666666-6666-4666-8666-666666666666";
		let clock = 1_000_000;
		const store = new RequestTelemetryStore(dataDir, () => clock);

		for (let i = 1; i <= 515; i++) {
			clock += 20_000; // stay under rate limit
			store.ingest(
				{ sessionId, runtimeId: "rt-cap", entryType: "chat" },
				makeDraft({ localSeq: i, startedAt: clock, systemHash: "sys_stable" }),
			);
		}
		const reloaded = new RequestTelemetryStore(dataDir);
		const snap = reloaded.snapshot({ conversationId: sessionId, sessionId, cwd: dataDir });
		expect(snap.records.length).toBeLessThanOrEqual(500);

		const next = reloaded.ingest(
			{ sessionId, runtimeId: "rt-cap-2", entryType: "chat" },
			makeDraft({ localSeq: 1, startedAt: clock + 20_000, systemHash: "sys_changed" }),
		);
		expect(next?.seq).toBe(516);
		expect(next?.systemChanged).toBe(true);
	});

	it("cleanupConversationArtifacts removes telemetry and subagent .jsonl files while strictly preserving worktrees/", () => {
		const dataDir = makeTmp();
		const sessionId = "77777777-7777-4777-8777-777777777777";
		const store = new RequestTelemetryStore(dataDir);
		store.ingest({ sessionId, runtimeId: "rt-1", entryType: "chat" }, makeDraft());

		const telemetryPath = join(dataDir, "pi", "telemetry", `${sessionId}.jsonl`);
		const subDir = join(dataDir, "pi", "subagents", sessionId);
		const worktreeDir = join(subDir, "worktrees", "agent-1");
		mkdirSync(worktreeDir, { recursive: true });
		const childTranscript = join(subDir, "88888888-8888-4888-8888-888888888888.jsonl");
		const worktreeFile = join(worktreeDir, "README.md");
		writeFileSync(childTranscript, "{\"type\":\"session\"}\n");
		writeFileSync(worktreeFile, "preserved worktree content\n");

		expect(existsSync(telemetryPath)).toBe(true);
		expect(existsSync(childTranscript)).toBe(true);

		cleanupConversationArtifacts(dataDir, sessionId, store);

		expect(existsSync(telemetryPath)).toBe(false);
		expect(existsSync(childTranscript)).toBe(false);
		// ADR 002 / 003 invariant: retained worktrees MUST remain untouched
		expect(existsSync(worktreeFile)).toBe(true);
	});

	it("pruneTelemetryDir removes files older than 14 days and keeps fresh files", () => {
		const dataDir = makeTmp();
		const dir = join(dataDir, "pi", "telemetry");
		mkdirSync(dir, { recursive: true });
		const oldFile = join(dir, "11111111-1111-4111-8111-111111111111.jsonl");
		const newFile = join(dir, "22222222-2222-4222-8222-222222222222.jsonl");
		writeFileSync(oldFile, "{}\n");
		writeFileSync(newFile, "{}\n");
		const now = Date.now();
		const stale = new Date(now - 20 * 24 * 60 * 60 * 1000);
		utimesSync(oldFile, stale, stale);

		pruneTelemetryDir(dataDir, now);

		expect(existsSync(oldFile)).toBe(false);
		expect(existsSync(newFile)).toBe(true);
	});
});

it("a dedicated archive receives every finalized revision across compaction, including swept records", () => {
	const dataDir = makeTmp();
	const id = "eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee";
	const host = { sessionId: id, runtimeId: "r1", entryType: "chat" as const };
	let now = 100000;
	const archive: number[] = [];
	const store = new RequestTelemetryStore(dataDir, () => now, { finalized: rec => archive.push(rec.seq) });
	for (let i = 1; i <= 520; i++) {
		now += 250;
		store.ingest(host, makeDraft({ localSeq: i, startedAt: now }));
	}
	expect(store.getHookRecords(id).records).toHaveLength(500);
	expect(archive).toHaveLength(520);
	store.ingest(host, makeDraft({ localSeq: 520, stopReason: "error" }));
	store.ingest(host, makeDraft({ localSeq: 521, endedAt: undefined, stopReason: undefined,
		attempts: [{ attempt: 1, startedAt: now, outcome: "in_flight" }] }));
	expect(archive.slice(-2)).toEqual([520, 520]);
	store.markOrphaned(id, "r1", "test");
	expect(archive.at(-1)).toBe(521);
	expect(store.droppedCount).toBe(0);
});
