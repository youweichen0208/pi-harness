import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RequestRecord } from "../../server/protocol.js";
import { analyzeRequestRecords } from "../../server/pi/request-monitor-rules.js";
import { analyzeConversationTranscript, buildSanitizedExport } from "../../server/pi/transcript-analyzer.js";

const temps: string[] = [];
afterEach(() => {
	for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRecord(overrides: Partial<RequestRecord>): RequestRecord {
	const input = overrides.rawUsage?.input ?? overrides.usage?.input ?? 10;
	const output = overrides.rawUsage?.output ?? overrides.usage?.output ?? 50;
	const cacheRead = overrides.rawUsage?.cacheRead ?? overrides.usage?.cacheRead ?? 0;
	const cacheWrite = overrides.rawUsage?.cacheWrite ?? overrides.usage?.cacheWrite ?? 0;
	const promptTokens = input + cacheRead + cacheWrite;
	return {
		seq: 1,
		source: "hook",
		actor: "parent-normal",
		actorKey: "parent",
		startedAt: 1_700_000_000_000,
		provider: "anthropic",
		api: "anthropic-messages",
		model: "claude-sonnet",
		thinkingLevel: "medium",
		cacheRetention: "short",
		ttlMs: 300_000,
		logicalMessageCount: 1,
		logicalToolsCount: 13,
		logicalToolSchemaChars: 8_000,
		rawUsage: { input, output, cacheRead, cacheWrite },
		usage: { input, output, cacheRead, cacheWrite, promptTokens, totalTokens: promptTokens + output },
		cost: 0.01,
		stopReason: "stop",
		attempts: [{ attempt: 1, startedAt: 1_700_000_000_000, httpStatus: 200, outcome: "ok" }],
		...overrides,
	};
}

describe("request-monitor-rules (20 Sentinel rules)", () => {
	it("produces zero alerts on a healthy multi-turn conversation (including short cold-start turns)", () => {
		const t0 = 1_700_000_000_000;
		const res = analyzeRequestRecords([
			makeRecord({ seq: 1, startedAt: t0, logicalMessageCount: 1, rawUsage: { input: 6, output: 100, cacheRead: 0, cacheWrite: 5000 }, ttftMs: 1200 }),
			makeRecord({ seq: 2, startedAt: t0 + 10_000, logicalMessageCount: 3, rawUsage: { input: 6, output: 120, cacheRead: 5000, cacheWrite: 800 }, ttftMs: 1400 }),
			makeRecord({ seq: 3, startedAt: t0 + 20_000, logicalMessageCount: 5, rawUsage: { input: 6, output: 90, cacheRead: 5800, cacheWrite: 600 }, ttftMs: 1100 }),
		], { remoteAssociated: false, browserAllowed: false, desktopAllowed: false });
		expect(res.alerts).toEqual([]);
		expect(res.summary.cacheBustCount).toBe(0);
		expect(res.summary.steadyCacheHitRate).toBeGreaterThan(0.88);
	});

	it("evaluates cache bust vs TTL expiration mutually exclusively, plus prefix/tail/system/tools drift rules", () => {
		const t0 = 1_700_000_000_000;
		const res = analyzeRequestRecords([
			makeRecord({ seq: 1, startedAt: t0, logicalMessageCount: 1, rawUsage: { input: 6, output: 50, cacheRead: 0, cacheWrite: 10_000 } }),
			// Turn 2: real bust + prefix mutation + tail ephemeral injection + system drift + tools mutation
			makeRecord({
				seq: 2,
				startedAt: t0 + 15_000,
				logicalMessageCount: 3,
				rawUsage: { input: 6, output: 50, cacheRead: 4_000, cacheWrite: 8_000 },
				prefixMutated: true,
				systemChanged: true,
				toolsChanged: true,
				structureKnown: true,
				syntheticMessages: [{ customType: "harness:task-context", index: 2, isTail: true, chars: 120 }],
				cacheBreakpoints: [{ target: "message", messageIndex: 2, blockType: "text" }],
			}),
			// Turn 3: 5 minutes later, no mutations -> TTL expired ONLY (not bust!)
			makeRecord({
				seq: 3,
				startedAt: t0 + 320_000,
				logicalMessageCount: 5,
				rawUsage: { input: 6, output: 50, cacheRead: 3_000, cacheWrite: 10_000 },
			}),
		]);
		const codes = res.alerts.map(a => a.code);
		expect(codes).toContain("CACHE_PREFIX_BUST");
		expect(codes).toContain("CACHE_TTL_EXPIRED");
		expect(codes).toContain("PREFIX_MUTATED_MID_SESSION");
		expect(codes).toContain("EPHEMERAL_TAIL_INJECTION");
		expect(codes).toContain("SYSTEM_PROMPT_DRIFT");
		expect(codes).toContain("TOOLS_SCHEMA_MUTATION");
		expect(res.alerts.find(a => a.code === "CACHE_PREFIX_BUST")?.requestSeqs).toEqual([2]);
		expect(res.alerts.find(a => a.code === "CACHE_TTL_EXPIRED")?.requestSeqs).toEqual([3]);
		expect(res.alerts.find(a => a.code === "PREFIX_MUTATED_MID_SESSION")).toMatchObject({ severity: "error", evidence: { lostTokens: 6_006 } });
	});

	it("reports a cache drop on a hash-verified unchanged prefix as a provider-side warning", () => {
		const t0 = 1_000_000;
		const hashes = { systemHash: "sys", toolsHash: "tools" };
		const run = (prefixMutated?: boolean) => analyzeRequestRecords([
			makeRecord({ seq: 1, startedAt: t0, logicalMessageCount: 5, ...hashes, rawUsage: { input: 300, output: 25_000, cacheRead: 5_000, cacheWrite: 0 } }),
			makeRecord({ seq: 2, startedAt: t0 + 165_000, logicalMessageCount: 7, ...hashes, prefixMutated, rawUsage: { input: 30_000, output: 60, cacheRead: 0, cacheWrite: 0 } }),
		]).alerts.find(a => a.code === "CACHE_PREFIX_BUST");
		expect(run(false)).toMatchObject({ severity: "warn", evidence: { providerSide: true, lostTokens: 5_000 } });
		expect(run(undefined)).toMatchObject({ severity: "error" });
		expect(run(undefined)?.evidence?.providerSide).toBeUndefined();
	});

	it("downgrades a prefix mutation that forfeits little cache to a warning", () => {
		const t0 = 1_000_000;
		const res = analyzeRequestRecords([
			makeRecord({ seq: 1, startedAt: t0, rawUsage: { input: 6, output: 50, cacheRead: 30_000, cacheWrite: 0 } }),
			makeRecord({ seq: 2, startedAt: t0 + 10_000, prefixMutated: true, rawUsage: { input: 900, output: 50, cacheRead: 29_750, cacheWrite: 0 } }),
		]);
		expect(res.alerts.find(a => a.code === "PREFIX_MUTATED_MID_SESSION")).toMatchObject({ severity: "warn", evidence: { lostTokens: 256 } });
	});

	it("catches tool allowlist leaks (plan, subagent, restricted), idle host tools, and schema tax", () => {
		const res = analyzeRequestRecords([
			makeRecord({
				seq: 1,
				actor: "parent-plan",
				tools: [{ name: "read", schemaChars: 400 }, { name: "bash", schemaChars: 600 }],
				logicalToolsCount: 2,
				logicalToolSchemaChars: 1_000,
			}),
			makeRecord({
				seq: 2,
				actor: "subagent",
				actorKey: "subagent:a1",
				tools: [{ name: "read", schemaChars: 400 }, { name: "task", schemaChars: 800 }],
				logicalToolsCount: 2,
				logicalToolSchemaChars: 1_200,
			}),
			makeRecord({
				seq: 3,
				actor: "wiki",
				actorKey: "assistant:wiki",
				tools: [{ name: "wiki_read", schemaChars: 300 }, { name: "bash", schemaChars: 500 }],
				logicalToolsCount: 2,
				logicalToolSchemaChars: 800,
			}),
			makeRecord({
				seq: 4,
				actor: "parent-normal",
				tools: [{ name: "read", schemaChars: 400 }, { name: "remote_exec", schemaChars: 500 }],
				logicalToolsCount: 35,
				logicalToolSchemaChars: 40_000,
			}),
		], {
			restrictedAllowedTools: new Set(["wiki_read", "wiki_write"]),
			remoteAssociated: false,
			browserAllowed: false,
			desktopAllowed: false,
		});
		const byCode = new Map(res.alerts.map(a => [a.code, a]));
		expect(byCode.get("PLAN_MODE_WRITE_TOOL_LEAK")?.evidence?.tools).toBe("bash");
		expect(byCode.get("SUBAGENT_TOOL_LEAK")?.evidence?.tools).toBe("task");
		expect(byCode.get("RESTRICTED_TOOL_LEAK")?.evidence?.tools).toBe("bash");
		expect(byCode.get("IDLE_HOST_TOOL_EXPOSED")?.evidence?.tools).toBe("remote_exec");
		expect(byCode.get("HIGH_TOOL_SCHEMA_TAX")?.requestSeqs).toEqual([4]);
	});

	it("catches inclusive-input, usage missing, HTTP errors, retry storms, tiered TTFT, tool loops, context spikes, fanout and SDK diagnostics", () => {
		const t0 = 1_700_000_000_000;
		const records: RequestRecord[] = [
			makeRecord({
				seq: 1,
				startedAt: t0,
				usageSource: "anthropic",
				rawUsage: { input: 2048, output: 100, cacheRead: 0, cacheWrite: 2048 },
				thinkingLevel: "low",
				ttftMs: 18_000, // > 15s low threshold
				attempts: [
					{ attempt: 1, startedAt: t0, httpStatus: 429, outcome: "http_error" },
					{ attempt: 2, startedAt: t0 + 100, httpStatus: 500, outcome: "http_error" },
					{ attempt: 3, startedAt: t0 + 200, httpStatus: 200, outcome: "ok" },
				],
				toolCalls: [
					{ id: "c1", name: "bash", isError: true, errorPreview: "exit 1" },
					{ id: "c2", name: "bash", isError: true, errorPreview: "exit 1" },
					{ id: "c3", name: "bash", isError: true, errorPreview: "exit 1" },
				],
				diagnostics: [{ type: "anthropic_strict_tools_fallback", message: "fallback" }],
			}),
			makeRecord({
				seq: 2,
				startedAt: t0 + 5_000,
				logicalMessageCount: 3,
				usageSource: "anthropic",
				rawUsage: { input: 30_208, output: 100, cacheRead: 2048, cacheWrite: 28_160 }, // +28K jump
				thinkingLevel: "high",
				ttftMs: 30_000, // <= 60s high threshold -> NOT slow!
			}),
			makeRecord({
				seq: 3,
				startedAt: t0 + 10_000,
				logicalMessageCount: 5,
				usageSource: "anthropic",
				rawUsage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				stopReason: "stop",
			}),
		];
		// Add 26 subagent turns (> 25 and > 3 * 3 parent turns)
		for (let i = 0; i < 26; i++) {
			records.push(makeRecord({
				seq: 4 + i,
				actor: "subagent",
				actorKey: "subagent:s1",
				startedAt: t0 + 20_000 + i * 100,
				logicalMessageCount: 1 + i * 2,
				usageSource: "anthropic",
				rawUsage: { input: 2048, output: 20, cacheRead: 1792, cacheWrite: 256 },
			}));
		}
		const res = analyzeRequestRecords(records);
		const codes = new Set(res.alerts.map(a => a.code));
		expect(codes.has("INCLUSIVE_INPUT_TOKENS")).toBe(true);
		expect(codes.has("USAGE_MISSING")).toBe(true);
		expect(codes.has("PROVIDER_HTTP_ERROR")).toBe(true);
		expect(codes.has("RETRY_STORM")).toBe(true);
		expect(codes.has("SLOW_TTFT")).toBe(true);
		expect(res.alerts.find(a => a.code === "SLOW_TTFT")?.requestSeqs).toEqual([1]); // seq 2 under high threshold did NOT fire
		expect(codes.has("TOOL_ERROR_LOOP")).toBe(true);
		expect(codes.has("CONTEXT_GROWTH_SPIKE")).toBe(true);
		expect(codes.has("SUBAGENT_TURN_FANOUT")).toBe(true);
		expect(codes.has("SDK_DIAGNOSTIC_EMITTED")).toBe(true);
	});
});

describe("transcript-analyzer", () => {
	it("analyzes Pi JSONL + subagent JSONL + compaction/cache_warm without double-counting subagent rollup usage", () => {
		const root = realpathSync.native(mkdtempSync(join(tmpdir(), "pi-rm-transcript-")));
		temps.push(root);
		const cwd = join(root, "project");
		const dataDir = join(root, "data");
		const sessionId = "11111111-1111-4111-8111-111111111111";
		const agentId = "22222222-2222-4222-8222-222222222222";
		mkdirSync(cwd, { recursive: true });
		const subDir = join(dataDir, "pi", "subagents", sessionId);
		mkdirSync(subDir, { recursive: true });

		const sessionFile = join(root, `${sessionId}.jsonl`);
		const t0 = 1_700_000_000_000;
		const mainEntries = [
			{ type: "session", version: 3, id: sessionId, timestamp: new Date(t0).toISOString(), cwd },
			{ type: "model_change", id: "e1", parentId: null, timestamp: new Date(t0 + 100).toISOString(), provider: "fixture", modelId: "m1" },
			{ type: "message", id: "e2", parentId: "e1", timestamp: new Date(t0 + 200).toISOString(), message: { role: "user", content: "hi", timestamp: t0 + 200 } },
			{
				type: "message", id: "e3", parentId: "e2", timestamp: new Date(t0 + 1000).toISOString(),
				message: {
					role: "assistant", provider: "fixture", model: "m1", api: "anthropic-messages", stopReason: "toolUse",
					content: [{ type: "toolCall", id: "tc1", name: "task", arguments: {} }],
					usage: { input: 10, output: 40, cacheRead: 0, cacheWrite: 3000, totalTokens: 3050, cost: { total: 0.01 } },
					timestamp: t0 + 1000,
				},
			},
			{
				type: "custom", id: "e4", parentId: "e3", timestamp: new Date(t0 + 1100).toISOString(),
				customType: "harness:subagent",
				data: { id: agentId, name: "scout", status: "completed", task: "inspect", parentToolCallId: "tc1" },
			},
			// Parent rollup usage for subagent — must NOT be double-counted because child JSONL exists!
			{
				type: "usage", id: "e5", parentId: "e4", timestamp: new Date(t0 + 2500).toISOString(),
				kind: "subagent", provider: "fixture", model: "m1",
				usage: { input: 5, output: 30, cacheRead: 0, cacheWrite: 1500, totalTokens: 1535, cost: { total: 0.005 } },
			},
			// Cache warming usage entry
			{
				type: "usage", id: "e6", parentId: "e5", timestamp: new Date(t0 + 3000).toISOString(),
				kind: "cache_warm", provider: "fixture", model: "m1",
				usage: { input: 5, output: 1, cacheRead: 3000, cacheWrite: 0, totalTokens: 3006, cost: { total: 0.001 } },
			},
			// Compaction entry with usage
			{
				type: "compaction", id: "e7", parentId: "e6", timestamp: new Date(t0 + 4000).toISOString(),
				summary: "summary", firstKeptEntryId: "e3", tokensBefore: 3000,
				usage: { input: 200, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 250, cost: { total: 0.002 } },
			},
			{
				type: "message", id: "e8", parentId: "e7", timestamp: new Date(t0 + 5000).toISOString(),
				message: {
					role: "assistant", provider: "fixture", model: "m1", api: "anthropic-messages", stopReason: "stop",
					content: [{ type: "text", text: "done" }],
					usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 1000, totalTokens: 1030, cost: { total: 0.004 } },
					timestamp: t0 + 5000,
				},
			},
		];
		writeFileSync(sessionFile, mainEntries.map(e => JSON.stringify(e)).join("\n") + "\n", "utf8");

		const childFile = join(subDir, `${agentId}.jsonl`);
		const childEntries = [
			{ type: "session", version: 3, id: agentId, timestamp: new Date(t0 + 1200).toISOString(), cwd },
			{
				type: "message", id: "ce1", parentId: null, timestamp: new Date(t0 + 1800).toISOString(),
				message: {
					role: "assistant", provider: "fixture", model: "m1", api: "anthropic-messages", stopReason: "stop",
					content: [{ type: "text", text: "found" }],
					usage: { input: 5, output: 30, cacheRead: 0, cacheWrite: 1500, totalTokens: 1535, cost: { total: 0.005 } },
					timestamp: t0 + 1800,
				},
			},
		];
		writeFileSync(childFile, childEntries.map(e => JSON.stringify(e)).join("\n") + "\n", "utf8");

		const snap = analyzeConversationTranscript({ conversationId: sessionId, sessionId, sessionFile, sessionDir: root, cwd, dataDir });
		expect(snap.captureMode).toBe("transcript-only");
		expect(snap.reconciledWithSessionStats).toBe(true);
		// 2 parent + 1 subagent + 1 cache_warm + 1 compaction = 5 records (no duplicate subagent rollup!)
		expect(snap.records.map(r => r.actor)).toEqual(["parent-normal", "subagent", "cache-warm", "compaction", "parent-normal"]);
		expect(snap.summary.cost).toBeCloseTo(0.01 + 0.005 + 0.001 + 0.002 + 0.004, 6);
		// Post-compaction turn (seq 5) has prefixReset=true -> 0 false cache busts!
		expect(snap.summary.cacheBustCount).toBe(0);

		// Incremental sinceSeq slicing + reset handling
		const inc = analyzeConversationTranscript({ conversationId: sessionId, sessionId, sessionFile, sessionDir: root, cwd, dataDir, sinceSeq: 3 });
		expect(inc.records.map(r => r.seq)).toEqual([4, 5]);
		expect(inc.reset).toBeUndefined();
		const resetSnap = analyzeConversationTranscript({ conversationId: sessionId, sessionId, sessionFile, sessionDir: root, cwd, dataDir, sinceSeq: 99 });
		expect(resetSnap.reset).toBe(true);
		expect(resetSnap.records).toHaveLength(5);

		// Sanitized export strips systemPreview
		const bundle = buildSanitizedExport(snap);
		expect(bundle.schemaVersion).toBe(1);
		expect(bundle.records).toHaveLength(5);
		expect(JSON.stringify(bundle)).not.toContain("systemPreview");
	});
});
