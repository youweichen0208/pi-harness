import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type {
	RequestActor,
	RequestAttempt,
	RequestDetailResponse,
	RequestMonitorSnapshot,
	RequestRecord,
} from "../protocol.js";
import type { EntryType } from "./identity.js";
import { describeError } from "./ipc.js";
import { analyzeRequestRecords, type MonitorPolicyContext } from "./request-monitor-rules.js";
import { piPath, validSessionId } from "./session-file.js";
import { analyzeConversationTranscript } from "./transcript-analyzer.js";

const MAX_RECORDS_PER_SESSION = 500;
const MAX_FILE_BYTES_PER_SESSION = 4 * 1024 * 1024; // 4 MiB
const MAX_INGEST_BYTES = 16 * 1024; // 16 KiB per IPC telemetry event
const MAX_CACHED_BUCKETS = 32;
const RATE_WINDOW_MS = 10_000;
const RATE_MAX_NEW_PER_WINDOW = 60;
const MAX_UPDATES_PER_RECORD = 8;
const PRUNE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const PRUNE_MAX_TOTAL_BYTES = 100 * 1024 * 1024; // 100 MiB

interface TelemetryMetaLine {
	_meta: true;
	lastSeq: number;
	baselines?: Record<string, RequestRecord>;
}

interface SessionBucket {
	sessionId: string;
	file: string;
	lastSeq: number;
	records: RequestRecord[];
	pending: Map<string, RequestRecord>;
	baselines: Map<string, RequestRecord>;
	fileBytes: number;
	updateCounts: Map<string, number>;
	lastMutatedSeq?: number;
	lastMutatedAt?: number;
	lastAccess: number;
}

export interface HostIngestIdentity {
	sessionId: string;
	runtimeId: string;
	entryType: EntryType;
}

export interface HostIngestContext {
	isPlanMode?: boolean;
}

export interface TelemetrySnapshotOptions {
	conversationId: string;
	sessionId: string;
	sessionFile?: string;
	sessionDir?: string;
	cwd: string;
	sinceSeq?: number;
	policy?: MonitorPolicyContext;
	ttlResolver?: (provider?: string, model?: string) => number | undefined;
}

function isFinalized(record: Pick<RequestRecord, "endedAt" | "stopReason" | "attempts">): boolean {
	if (record.endedAt !== undefined || record.stopReason !== undefined) return true;
	return record.attempts.length > 0 && record.attempts.every(a => a.outcome !== "in_flight");
}

function samePrefixHashes(prev: RequestRecord, curr: RequestRecord): boolean {
	const prevH = prev.messageHashes;
	const currH = curr.messageHashes;
	if (!prevH?.length || !currH?.length) return true;
	const prevCount = prev.logicalMessageCount ?? prevH.length;
	const currCount = curr.logicalMessageCount ?? currH.length;
	if (currCount < prevCount) return false;

	// A non-persisted tail note (e.g. harness:task-context) is delivered once and is gone from the next
	// request by design; EPHEMERAL_TAIL_INJECTION already reports its cost, so do not count it as a mutation.
	const ephemeralTail = prev.syntheticMessages?.some(m => m.isTail) ? 1 : 0;

	// If neither side truncated messageHashes (<= 256 messages), verify the full historical prefix.
	if (prevCount <= prevH.length && currCount <= currH.length) {
		for (let i = 0; i < prevH.length - ephemeralTail; i++) {
			if (currH[i] !== prevH[i]) return false;
		}
		return true;
	}

	// Truncated (> 256 messages): compare preserved head [0..63].
	const headLen = Math.min(64, prevH.length, currH.length);
	for (let i = 0; i < headLen; i++) {
		if (currH[i] !== prevH[i]) return false;
	}
	return true;
}

function applyBaselineDiffs(curr: RequestRecord, prev?: RequestRecord): RequestRecord {
	if (!prev || curr.actor === "cache-warm") return curr;
	const next: RequestRecord = { ...curr };
	if (curr.systemHash && prev.systemHash) {
		next.systemChanged = curr.systemHash !== prev.systemHash;
	}
	if (curr.toolsHash && prev.toolsHash) {
		next.toolsChanged = curr.toolsHash !== prev.toolsHash;
		if (next.toolsChanged && prev.tools && curr.tools) {
			const prevNames = new Set(prev.tools.map(t => t.name));
			const currNames = new Set(curr.tools.map(t => t.name));
			const added = [...currNames].filter(n => !prevNames.has(n));
			const removed = [...prevNames].filter(n => !currNames.has(n));
			if (added.length) next.toolsAdded = added;
			if (removed.length) next.toolsRemoved = removed;
		}
	}
	if (!curr.prefixReset && prev.messageHashes?.length && curr.messageHashes?.length) {
		next.prefixMutated = !samePrefixHashes(prev, curr);
	}
	return next;
}

function telemetryDir(dataDir: string, create: boolean): string {
	const base = piPath(join(dataDir, "pi"), dataDir);
	const dir = piPath(join(base, "telemetry"), dataDir);
	if (create) {
		mkdirSync(base, { recursive: true, mode: 0o700 });
		try { mkdirSync(dir, { mode: 0o700 }); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
		if (realpathSync.native(dir) !== join(realpathSync.native(base), "telemetry")) {
			throw Error("Unsafe telemetry directory");
		}
	} else if (existsSync(dir)) {
		if (realpathSync.native(dir) !== join(realpathSync.native(base), "telemetry")) {
			throw Error("Unsafe telemetry directory");
		}
	}
	return dir;
}

function telemetryFile(dataDir: string, sessionId: string, createDir: boolean): string {
	if (!validSessionId(sessionId)) throw Error("Invalid telemetry session identity");
	const dir = telemetryDir(dataDir, createDir);
	return join(dir, `${sessionId}.jsonl`);
}

function sanitizeDraft(
	raw: unknown,
	identity: HostIngestIdentity,
	hostContext: HostIngestContext,
): RequestRecord | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	let serialized: string;
	try { serialized = JSON.stringify(raw); }
	catch { return null; }
	if (Buffer.byteLength(serialized, "utf8") > MAX_INGEST_BYTES) return null;

	const d = raw as Record<string, unknown>;
	if (typeof d.startedAt !== "number" || !Number.isFinite(d.startedAt)) return null;

	// Host-authoritative actor & actorKey resolution (never trust restricted worker or broken plan flag)
	let actor: RequestActor;
	let actorKey: string;
	if (identity.entryType !== "chat") {
		actor = identity.entryType;
		actorKey = `assistant:${identity.entryType}`;
	} else if (d.actor === "subagent") {
		actor = "subagent";
		const agentId = typeof d.agentId === "string" && validSessionId(d.agentId) ? d.agentId : undefined;
		actorKey = agentId ? `subagent:${agentId}` : "subagent:unknown";
	} else if (d.actor === "cache-warm") {
		actor = "cache-warm";
		actorKey = "parent";
	} else {
		actor = hostContext.isPlanMode || d.actor === "parent-plan" ? "parent-plan" : "parent-normal";
		actorKey = "parent";
	}

	const rawUsage = d.rawUsage && typeof d.rawUsage === "object"
		? d.rawUsage as { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown }
		: undefined;
	const u = d.usage && typeof d.usage === "object"
		? d.usage as { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; promptTokens?: unknown; totalTokens?: unknown }
		: undefined;
	const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
	const input = num(u?.input);
	const output = num(u?.output);
	const cacheRead = num(u?.cacheRead);
	const cacheWrite = num(u?.cacheWrite);
	const promptTokens = num(u?.promptTokens) || (input + cacheRead + cacheWrite);
	const totalTokens = num(u?.totalTokens) || (promptTokens + output);

	const attempts: RequestAttempt[] = [];
	if (Array.isArray(d.attempts)) {
		for (const rawAtt of d.attempts.slice(0, 12)) {
			if (!rawAtt || typeof rawAtt !== "object") continue;
			const a = rawAtt as Record<string, unknown>;
			const outcome = a.outcome === "in_flight" || a.outcome === "ok" || a.outcome === "http_error"
				|| a.outcome === "stream_error" || a.outcome === "aborted" || a.outcome === "orphaned"
				? a.outcome : "ok";
			attempts.push({
				attempt: typeof a.attempt === "number" && Number.isSafeInteger(a.attempt) && a.attempt > 0 ? a.attempt : attempts.length + 1,
				startedAt: typeof a.startedAt === "number" && Number.isFinite(a.startedAt) ? a.startedAt : d.startedAt,
				...(typeof a.httpStatus === "number" && Number.isSafeInteger(a.httpStatus) ? { httpStatus: a.httpStatus } : {}),
				...(typeof a.headersMs === "number" && Number.isFinite(a.headersMs) ? { headersMs: Math.max(0, Math.round(a.headersMs)) } : {}),
				...(typeof a.ttftMs === "number" && Number.isFinite(a.ttftMs) ? { ttftMs: Math.max(0, Math.round(a.ttftMs)) } : {}),
				outcome,
				...(typeof a.errorMessage === "string" ? { errorMessage: describeError(a.errorMessage).slice(0, 400) } : {}),
				...(a.safeResponseHeaders && typeof a.safeResponseHeaders === "object" && !Array.isArray(a.safeResponseHeaders)
					? { safeResponseHeaders: Object.fromEntries(Object.entries(a.safeResponseHeaders as Record<string, unknown>).slice(0, 24).filter(([, v]) => typeof v === "string").map(([k, v]) => [k.slice(0, 64), String(v).slice(0, 128)])) }
					: {}),
			});
		}
	}
	if (!attempts.length) {
		attempts.push({ attempt: 1, startedAt: d.startedAt, outcome: "ok" });
	}

	const str = (v: unknown, max = 128) => typeof v === "string" ? v.slice(0, max) : undefined;
	const optNum = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

	const record: RequestRecord = {
		seq: 0, // assigned by host
		runtimeId: identity.runtimeId, // strictly overwritten from fork-bound host identity
		...(typeof d.localSeq === "number" && Number.isSafeInteger(d.localSeq) && d.localSeq > 0 ? { localSeq: d.localSeq } : {}),
		source: "hook",
		actor,
		actorKey,
		...(actor === "subagent" && typeof d.agentId === "string" && validSessionId(d.agentId) ? { agentId: d.agentId } : {}),
		...(actor === "subagent" && str(d.agentName, 100) ? { agentName: str(d.agentName, 100) } : {}),
		...(actor === "subagent" && str(d.role, 80) ? { role: str(d.role, 80) } : {}),
		...(actor === "subagent" && d.worktree === true ? { worktree: true } : {}),
		...(actor === "subagent" && str(d.parentToolCallId, 128) ? { parentToolCallId: str(d.parentToolCallId, 128) } : {}),
		startedAt: d.startedAt,
		...(optNum(d.endedAt) !== undefined ? { endedAt: optNum(d.endedAt) } : {}),
		...(optNum(d.durationMs) !== undefined ? { durationMs: Math.round(optNum(d.durationMs)!) } : {}),
		...(optNum(d.headersMs) !== undefined ? { headersMs: Math.round(optNum(d.headersMs)!) } : {}),
		...(optNum(d.ttftMs) !== undefined ? { ttftMs: Math.round(optNum(d.ttftMs)!) } : {}),
		...(optNum(d.tokensPerSecond) !== undefined ? { tokensPerSecond: optNum(d.tokensPerSecond) } : {}),
		...(str(d.provider, 80) ? { provider: str(d.provider, 80) } : {}),
		...(str(d.api, 80) ? { api: str(d.api, 80) } : {}),
		...(str(d.model, 160) ? { model: str(d.model, 160) } : {}),
		...(str(d.responseModel, 160) ? { responseModel: str(d.responseModel, 160) } : {}),
		...(str(d.thinkingLevel, 32) ? { thinkingLevel: str(d.thinkingLevel, 32) } : {}),
		...(str(d.cacheRetention, 16) ? { cacheRetention: str(d.cacheRetention, 16) } : {}),
		...(optNum(d.ttlMs) !== undefined ? { ttlMs: optNum(d.ttlMs) } : {}),
		...(d.wireMode === "standard" || d.wireMode === "thread-candidate" || d.wireMode === "unknown" ? { wireMode: d.wireMode } : {}),
		...(typeof d.structureKnown === "boolean" ? { structureKnown: d.structureKnown } : {}),
		...(optNum(d.logicalRequestBytes) !== undefined ? { logicalRequestBytes: Math.round(optNum(d.logicalRequestBytes)!) } : {}),
		...(optNum(d.logicalMessageCount) !== undefined ? { logicalMessageCount: Math.round(optNum(d.logicalMessageCount)!) } : {}),
		...(optNum(d.logicalToolsCount) !== undefined ? { logicalToolsCount: Math.round(optNum(d.logicalToolsCount)!) } : {}),
		...(optNum(d.logicalToolSchemaChars) !== undefined ? { logicalToolSchemaChars: Math.round(optNum(d.logicalToolSchemaChars)!) } : {}),
		...(optNum(d.systemPromptChars) !== undefined ? { systemPromptChars: Math.round(optNum(d.systemPromptChars)!) } : {}),
		...(optNum(d.imageCount) !== undefined ? { imageCount: Math.round(optNum(d.imageCount)!) } : {}),
		...(str(d.systemHash, 32) ? { systemHash: str(d.systemHash, 32) } : {}),
		...(str(d.toolsHash, 32) ? { toolsHash: str(d.toolsHash, 32) } : {}),
		...(str(d.prefixHash, 32) ? { prefixHash: str(d.prefixHash, 32) } : {}),
		...(Array.isArray(d.messageHashes) ? { messageHashes: d.messageHashes.slice(0, 256).filter((h): h is string => typeof h === "string").map(h => h.slice(0, 16)) } : {}),
		...(d.prefixReset === true ? { prefixReset: true } : {}),
		...(d.usageSource === "anthropic" || d.usageSource === "openai" || d.usageSource === "unknown" ? { usageSource: d.usageSource } : {}),
		...(rawUsage ? { rawUsage: { input: num(rawUsage.input), output: num(rawUsage.output), cacheRead: num(rawUsage.cacheRead), cacheWrite: num(rawUsage.cacheWrite) } } : {}),
		usage: { input, output, cacheRead, cacheWrite, promptTokens, totalTokens },
		...(optNum(d.cost) !== undefined ? { cost: optNum(d.cost) } : {}),
		...(str(d.stopReason, 64) ? { stopReason: str(d.stopReason, 64) } : {}),
		...(typeof d.errorMessage === "string" ? { errorMessage: describeError(d.errorMessage).slice(0, 400) } : {}),
		attempts,
		...(Array.isArray(d.toolCalls) ? {
			toolCalls: d.toolCalls.slice(0, 64)
				.filter((t): t is Record<string, unknown> => !!t && typeof t === "object" && typeof (t as Record<string, unknown>).id === "string" && typeof (t as Record<string, unknown>).name === "string")
				.map(t => ({
					id: String(t.id).slice(0, 128),
					name: String(t.name).slice(0, 100),
					...(optNum(t.durationMs) !== undefined ? { durationMs: Math.round(optNum(t.durationMs)!) } : {}),
					...(typeof t.isError === "boolean" ? { isError: t.isError } : {}),
					...(typeof t.errorPreview === "string" ? { errorPreview: describeError(t.errorPreview).slice(0, 200) } : {}),
				})),
		} : {}),
		...(Array.isArray(d.diagnostics) ? {
			diagnostics: d.diagnostics.slice(0, 8)
				.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && typeof (x as Record<string, unknown>).type === "string")
				.map(x => ({ type: String(x.type).slice(0, 80), message: describeError(String(x.message ?? "")).slice(0, 400) })),
		} : {}),
		...(Array.isArray(d.tools) ? {
			tools: d.tools.slice(0, 128)
				.filter((t): t is Record<string, unknown> => !!t && typeof t === "object" && typeof (t as Record<string, unknown>).name === "string")
				.map(t => ({
					name: String(t.name).slice(0, 100),
					schemaChars: num(t.schemaChars),
					...(str(t.source, 64) ? { source: str(t.source, 64) } : {}),
				})),
		} : {}),
		...(Array.isArray(d.cacheBreakpoints) ? {
			cacheBreakpoints: d.cacheBreakpoints.slice(0, 16)
				.filter((b): b is Record<string, unknown> => !!b && typeof b === "object" && (b.target === "tools" || b.target === "system" || b.target === "message"))
				.map(b => ({
					target: b.target as "tools" | "system" | "message",
					...(typeof b.messageIndex === "number" && Number.isSafeInteger(b.messageIndex) ? { messageIndex: b.messageIndex } : {}),
					blockType: str(b.blockType, 64) ?? "text",
					...(str(b.ttl, 32) ? { ttl: str(b.ttl, 32) } : {}),
				})),
		} : {}),
		...(Array.isArray(d.syntheticMessages) ? {
			syntheticMessages: d.syntheticMessages.slice(0, 16)
				.filter((s): s is Record<string, unknown> => !!s && typeof s === "object" && typeof s.customType === "string")
				.map(s => ({
					customType: String(s.customType).slice(0, 80),
					index: num(s.index),
					isTail: !!s.isTail,
					chars: num(s.chars),
				})),
		} : {}),
		...(Array.isArray(d.messageSkeleton) ? {
			messageSkeleton: d.messageSkeleton.slice(0, 48)
				.filter((m): m is Record<string, unknown> => !!m && typeof m === "object")
				.map(m => ({
					index: num(m.index),
					role: str(m.role, 24) ?? "unknown",
					chars: num(m.chars),
					blocksCount: num(m.blocksCount),
					hash8: str(m.hash8, 16) ?? "",
					...(m.cacheControl === true ? { cacheControl: true } : {}),
					...(str(m.syntheticType, 80) ? { syntheticType: str(m.syntheticType, 80) } : {}),
				})),
		} : {}),
		...(optNum(d.skeletonTruncated) !== undefined ? { skeletonTruncated: Math.round(optNum(d.skeletonTruncated)!) } : {}),
		...(str(d.systemPreview, 1024) ? { systemPreview: str(d.systemPreview, 1024) } : {}),
		...(d.hasPayloadPreview === true ? { hasPayloadPreview: true } : {}),
		...(str(d.note, 200) ? { note: str(d.note, 200) } : {}),
	};

	return record;
}

/**
 * Host-owned persistent telemetry store with monotonic seq assignment, cross-eviction
 * diff baselines, size/rate guards, crash orphan marking, and hybrid transcript merge.
 */
export class RequestTelemetryStore {
	private buckets = new Map<string, SessionBucket>();
	private rateLog = new Map<string, number[]>();
	droppedCount = 0;

	constructor(private dataDir: string, private now: () => number = () => Date.now()) {}

	private evictBucketCache() {
		if (this.buckets.size <= MAX_CACHED_BUCKETS) return;
		let oldestKey: string | undefined;
		let oldestAt = Infinity;
		for (const [k, b] of this.buckets) {
			if (b.pending.size > 0) continue; // keep sessions with live in-flight records
			if (b.lastAccess < oldestAt) { oldestAt = b.lastAccess; oldestKey = k; }
		}
		if (oldestKey) this.buckets.delete(oldestKey);
	}

	private loadBucket(sessionId: string, createDir: boolean): SessionBucket {
		const existing = this.buckets.get(sessionId);
		if (existing) {
			existing.lastAccess = this.now();
			return existing;
		}
		const file = telemetryFile(this.dataDir, sessionId, createDir);
		const records: RequestRecord[] = [];
		const baselines = new Map<string, RequestRecord>();
		let lastSeq = 0;
		let fileBytes = 0;

		if (existsSync(file)) {
			try {
				const raw = readFileSync(file, "utf8");
				fileBytes = Buffer.byteLength(raw, "utf8");
				for (const line of raw.split("\n")) {
					if (!line.trim()) continue;
					try {
						const parsed = JSON.parse(line) as TelemetryMetaLine | RequestRecord;
						if ((parsed as TelemetryMetaLine)._meta === true) {
							const meta = parsed as TelemetryMetaLine;
							if (typeof meta.lastSeq === "number" && meta.lastSeq > lastSeq) lastSeq = meta.lastSeq;
							if (meta.baselines && typeof meta.baselines === "object") {
								for (const [k, v] of Object.entries(meta.baselines)) {
									if (v && typeof v === "object") baselines.set(k, v);
								}
							}
						} else if (parsed && typeof parsed === "object" && typeof (parsed as RequestRecord).seq === "number") {
							const rec = parsed as RequestRecord;
							records.push(rec);
							if (rec.seq > lastSeq) lastSeq = rec.seq;
							if (rec.actor !== "cache-warm") baselines.set(rec.actorKey, rec);
						}
					} catch {
						/* Skip corrupt/partial trailing JSONL line safely. */
					}
				}
			} catch {
				/* Unreadable file treated as empty. */
			}
		}

		const bucket: SessionBucket = {
			sessionId,
			file,
			lastSeq,
			records,
			pending: new Map(),
			baselines,
			fileBytes,
			updateCounts: new Map(),
			lastAccess: this.now(),
		};
		this.buckets.set(sessionId, bucket);
		this.evictBucketCache();
		return bucket;
	}

	private allowNewRecord(runtimeId: string): boolean {
		const now = this.now();
		let stamps = this.rateLog.get(runtimeId);
		if (!stamps) {
			stamps = [];
			this.rateLog.set(runtimeId, stamps);
			if (this.rateLog.size > 64) {
				const first = this.rateLog.keys().next().value;
				if (first) this.rateLog.delete(first);
			}
		}
		const cutoff = now - RATE_WINDOW_MS;
		while (stamps.length && stamps[0] < cutoff) stamps.shift();
		if (stamps.length >= RATE_MAX_NEW_PER_WINDOW) return false;
		stamps.push(now);
		return true;
	}

	private compactBucket(bucket: SessionBucket) {
		// Enforce record count cap & total byte cap while preserving lastSeq and per-actor baselines
		while (bucket.records.length > MAX_RECORDS_PER_SESSION) {
			bucket.records.shift();
		}
		const baselinesObj: Record<string, RequestRecord> = {};
		for (const [k, v] of bucket.baselines) baselinesObj[k] = v;
		const metaLine = JSON.stringify({ _meta: true, lastSeq: bucket.lastSeq, baselines: baselinesObj } satisfies TelemetryMetaLine) + "\n";

		let lines = bucket.records.map(r => JSON.stringify(r) + "\n");
		let totalBytes = Buffer.byteLength(metaLine, "utf8") + lines.reduce((s, l) => s + Buffer.byteLength(l, "utf8"), 0);
		while (totalBytes > MAX_FILE_BYTES_PER_SESSION && lines.length > 1) {
			const dropped = lines.shift()!;
			bucket.records.shift();
			totalBytes -= Buffer.byteLength(dropped, "utf8");
		}

		telemetryDir(this.dataDir, true);
		const tmp = `${bucket.file}.${process.pid}.${this.now()}.tmp`;
		writeFileSync(tmp, metaLine + lines.join(""), { mode: 0o600 });
		renameSync(tmp, bucket.file);
		bucket.fileBytes = totalBytes;
	}

	private persistFinalized(bucket: SessionBucket, rec: RequestRecord, isUpdate: boolean) {
		const line = JSON.stringify(rec) + "\n";
		const bytes = Buffer.byteLength(line, "utf8");
		if (!isUpdate && bucket.records.length <= MAX_RECORDS_PER_SESSION && bucket.fileBytes + bytes <= MAX_FILE_BYTES_PER_SESSION) {
			telemetryDir(this.dataDir, true);
			appendFileSync(bucket.file, line, { mode: 0o600 });
			bucket.fileBytes += bytes;
		} else {
			this.compactBucket(bucket);
		}
	}

	/**
	 * Ingest one telemetry event from a Worker connection.
	 * Enforces size limits, rate limits, host identity overwrite, monotonic seq, and diff baselines.
	 */
	ingest(identity: HostIngestIdentity, rawDraft: unknown, hostContext: HostIngestContext = {}): RequestRecord | null {
		if (!validSessionId(identity.sessionId)) {
			this.droppedCount++;
			return null;
		}
		const clean = sanitizeDraft(rawDraft, identity, hostContext);
		if (!clean) {
			this.droppedCount++;
			return null;
		}

		const bucket = this.loadBucket(identity.sessionId, true);
		const key = clean.localSeq !== undefined ? `${identity.runtimeId}:${clean.localSeq}` : undefined;
		const existingPending = key ? bucket.pending.get(key) : undefined;
		const existingFinalIdx = key ? bucket.records.findIndex(r => r.runtimeId === identity.runtimeId && r.localSeq === clean.localSeq) : -1;

		if (key) {
			const count = bucket.updateCounts.get(key) ?? 0;
			if (count >= MAX_UPDATES_PER_RECORD) {
				this.droppedCount++;
				return null;
			}
			bucket.updateCounts.set(key, count + 1);
		}

		// Rate-limit brand-new records per runtime
		if (!existingPending && existingFinalIdx < 0 && !this.allowNewRecord(identity.runtimeId)) {
			this.droppedCount++;
			return null;
		}

		const finalized = isFinalized(clean);

		if (existingFinalIdx >= 0) {
			// Upsert into already-finalized record (e.g., SDK auto-retry recovery or turn_end tool error enrichment)
			const prevStored = bucket.records[existingFinalIdx];
			const merged: RequestRecord = {
				...prevStored,
				...clean,
				seq: prevStored.seq,
				endedAt: clean.endedAt,
				stopReason: clean.stopReason,
				errorMessage: clean.errorMessage,
				// Preserve originally computed diffs so retry/turn_end doesn't re-diff against itself
				systemChanged: prevStored.systemChanged,
				toolsChanged: prevStored.toolsChanged,
				prefixMutated: prevStored.prefixMutated,
				toolsAdded: prevStored.toolsAdded,
				toolsRemoved: prevStored.toolsRemoved,
			};
			bucket.records[existingFinalIdx] = merged;
			if (merged.actor !== "cache-warm") bucket.baselines.set(merged.actorKey, merged);
			bucket.lastMutatedSeq = merged.seq;
			bucket.lastMutatedAt = this.now();
			if (finalized) this.persistFinalized(bucket, merged, true);
			return merged;
		}

		let seq: number;
		let withDiffs: RequestRecord;
		if (existingPending) {
			seq = existingPending.seq;
			// Preserve diffs computed when this turn opened against the previous turn's baseline
			withDiffs = {
				...clean,
				seq,
				systemChanged: existingPending.systemChanged,
				toolsChanged: existingPending.toolsChanged,
				prefixMutated: existingPending.prefixMutated,
				toolsAdded: existingPending.toolsAdded,
				toolsRemoved: existingPending.toolsRemoved,
			};
		} else {
			seq = ++bucket.lastSeq;
			const baseline = bucket.baselines.get(clean.actorKey);
			withDiffs = applyBaselineDiffs({ ...clean, seq }, baseline);
		}

		if (finalized) {
			if (key) bucket.pending.delete(key);
			bucket.records.push(withDiffs);
			if (withDiffs.actor !== "cache-warm") bucket.baselines.set(withDiffs.actorKey, withDiffs);
			bucket.lastMutatedSeq = seq;
			bucket.lastMutatedAt = this.now();
			this.persistFinalized(bucket, withDiffs, false);
		} else if (key) {
			bucket.pending.set(key, withDiffs);
			bucket.lastMutatedSeq = seq;
			bucket.lastMutatedAt = this.now();
		}

		return withDiffs;
	}

	/** Mark any in-flight records from a dead/crashed Worker as orphaned and flush them to disk. */
	markOrphaned(sessionId: string, runtimeId: string, reason = "Worker exited mid-request"): number {
		const bucket = this.buckets.get(sessionId);
		if (!bucket || !bucket.pending.size) return 0;
		const now = this.now();
		let swept = 0;
		for (const [key, rec] of [...bucket.pending.entries()]) {
			if (rec.runtimeId !== runtimeId) continue;
			bucket.pending.delete(key);
			const updated: RequestRecord = {
				...rec,
				endedAt: now,
				durationMs: Math.max(0, now - rec.startedAt),
				stopReason: "aborted",
				errorMessage: describeError(reason).slice(0, 400),
				attempts: rec.attempts.map(a => a.outcome === "in_flight"
					? { ...a, outcome: "orphaned", errorMessage: describeError(reason).slice(0, 400) }
					: a),
			};
			bucket.records.push(updated);
			if (updated.actor !== "cache-warm") bucket.baselines.set(updated.actorKey, updated);
			bucket.lastMutatedSeq = updated.seq;
			bucket.lastMutatedAt = now;
			this.persistFinalized(bucket, updated, false);
			swept++;
		}
		return swept;
	}

	/** Return all stored + in-flight hook records for a session without spawning any Worker. */
	getHookRecords(sessionId: string): { records: RequestRecord[]; lastMutatedSeq?: number } {
		if (!validSessionId(sessionId)) return { records: [] };
		const bucket = this.loadBucket(sessionId, false);
		const combined = [...bucket.records, ...bucket.pending.values()];
		combined.sort((a, b) => a.seq - b.seq);
		return { records: combined, lastMutatedSeq: bucket.lastMutatedSeq };
	}

	/** Build a unified hybrid (or transcript-only) RequestMonitorSnapshot with full Sentinel analysis. */
	snapshot(opts: TelemetrySnapshotOptions): RequestMonitorSnapshot {
		const { records: hookRecords, lastMutatedSeq } = this.getHookRecords(opts.sessionId);

		// Pure transcript-only fast path for historical sessions with zero hook telemetry
		if (!hookRecords.length) {
			return analyzeConversationTranscript({
				conversationId: opts.conversationId,
				sessionId: opts.sessionId,
				sessionFile: opts.sessionFile,
				sessionDir: opts.sessionDir,
				cwd: opts.cwd,
				dataDir: this.dataDir,
				sinceSeq: opts.sinceSeq,
				policy: opts.policy,
				ttlResolver: opts.ttlResolver,
			});
		}

		// Hybrid merge: combine live/persisted hook records with out-of-loop transcript rows
		// (compaction, branch-summary, unattributed, pre-hook history, unmatched cache-warms & subagents)
		const transcriptSnap = analyzeConversationTranscript({
			conversationId: opts.conversationId,
			sessionId: opts.sessionId,
			sessionFile: opts.sessionFile,
			sessionDir: opts.sessionDir,
			cwd: opts.cwd,
			dataDir: this.dataDir,
			policy: opts.policy,
			ttlResolver: opts.ttlResolver,
		});

		const firstParentHookAt = hookRecords
			.filter(r => r.actor === "parent-normal" || r.actor === "parent-plan" || r.actor === "wiki" || r.actor === "ssh" || r.actor === "playground")
			.reduce((min, r) => Math.min(min, r.startedAt), Infinity);
		const hookSubagentIds = new Set(hookRecords.filter(r => r.actor === "subagent" && r.agentId).map(r => r.agentId!));
		const hookWarmTimes = hookRecords.filter(r => r.actor === "cache-warm").map(r => r.startedAt);

		const extraTranscript: RequestRecord[] = [];
		for (const tr of transcriptSnap.records) {
			if (tr.actor === "compaction" || tr.actor === "branch-summary" || tr.actor === "unattributed") {
				extraTranscript.push(tr);
				continue;
			}
			if (tr.actor === "cache-warm") {
				const matched = hookWarmTimes.some(t => Math.abs(t - tr.startedAt) <= 15_000);
				if (!matched) extraTranscript.push(tr);
				continue;
			}
			if (tr.actor === "subagent") {
				if (!tr.agentId || !hookSubagentIds.has(tr.agentId)) extraTranscript.push(tr);
				continue;
			}
			// Pre-hook historical parent turns from before Phase 1b started capturing this session
			if (Number.isFinite(firstParentHookAt) && tr.startedAt < firstParentHookAt - 2_000) {
				extraTranscript.push(tr);
			}
		}

		let merged: RequestRecord[];
		if (!extraTranscript.length) {
			merged = hookRecords.map((rec, i) => ({ ...rec, seq: i + 1 }));
		} else {
			const tagged = [
				...hookRecords.map((rec, idx) => ({ rec, sortKey: rec.startedAt, tie: idx })),
				...extraTranscript.map((rec, idx) => ({ rec, sortKey: rec.startedAt, tie: 100_000 + idx })),
			];
			tagged.sort((a, b) => a.sortKey - b.sortKey || a.tie - b.tie);
			merged = tagged.map((item, i) => ({ ...item.rec, seq: i + 1 }));
		}

		const { records, summary, alerts } = analyzeRequestRecords(merged, opts.policy);
		const nextSeq = records.length;
		const since = typeof opts.sinceSeq === "number" && Number.isSafeInteger(opts.sinceSeq) && opts.sinceSeq >= 0
			? opts.sinceSeq
			: undefined;
		const reset = since !== undefined && since > nextSeq;
		const sliced = since !== undefined && !reset
			? records.filter(r => r.seq > since || (lastMutatedSeq !== undefined && r.seq === nextSeq && since === nextSeq))
			: records;

		return {
			conversationId: opts.conversationId,
			sessionId: opts.sessionId,
			nextSeq,
			...(reset ? { reset: true } : {}),
			captureMode: "hybrid",
			reconciledWithSessionStats: true,
			summary,
			alerts,
			records: sliced,
		};
	}

	/** Fetch one full RequestRecord + prior same-actor baseline record for the detail inspector. */
	detail(opts: Omit<TelemetrySnapshotOptions, "sinceSeq">, seq: number, payloadPreview?: unknown): RequestDetailResponse | null {
		const snap = this.snapshot({ ...opts, sinceSeq: undefined });
		const idx = snap.records.findIndex(r => r.seq === seq);
		if (idx < 0) return null;
		const record = snap.records[idx];
		let previousRecord: RequestDetailResponse["previousRecord"];
		for (let i = idx - 1; i >= 0; i--) {
			const prev = snap.records[i];
			if (prev.actorKey === record.actorKey && prev.actor !== "cache-warm") {
				previousRecord = {
					seq: prev.seq,
					systemHash: prev.systemHash,
					toolsHash: prev.toolsHash,
					prefixHash: prev.prefixHash,
					logicalToolsCount: prev.logicalToolsCount,
					logicalToolSchemaChars: prev.logicalToolSchemaChars,
					model: prev.model,
					thinkingLevel: prev.thinkingLevel,
				};
				break;
			}
		}
		return {
			conversationId: opts.conversationId,
			sessionId: opts.sessionId,
			record,
			...(previousRecord ? { previousRecord } : {}),
			...(payloadPreview !== undefined ? { payloadPreview } : {}),
		};
	}

	/** Clear persisted and in-memory telemetry for one session. */
	clear(sessionId: string) {
		if (!validSessionId(sessionId)) return;
		this.buckets.delete(sessionId);
		try {
			const file = telemetryFile(this.dataDir, sessionId, false);
			if (existsSync(file)) rmSync(file, { force: true });
		} catch {
			/* Missing or already removed. */
		}
	}
}

/**
 * Shared per-conversation cleanup called under the session ownership lock on conversation deletion.
 * Removes telemetry JSONL and subagent transcript `.jsonl` files while strictly preserving
 * retained subagent `worktrees/` per ADR 002 / ADR 003.
 */
export function cleanupConversationArtifacts(dataDir: string, sessionId: string, telemetry?: RequestTelemetryStore) {
	if (!validSessionId(sessionId)) return;
	// 1. Telemetry file
	if (telemetry) {
		telemetry.clear(sessionId);
	} else {
		try {
			const file = telemetryFile(dataDir, sessionId, false);
			if (existsSync(file)) rmSync(file, { force: true });
		} catch { /* ignore */ }
	}

	// 2. Subagent `.jsonl` transcripts ONLY — never delete `worktrees/` (ADR 002 / 003)
	try {
		const base = piPath(join(dataDir, "pi"), dataDir);
		const subDir = piPath(join(base, "subagents", sessionId), dataDir);
		if (!existsSync(subDir)) return;
		if (realpathSync.native(subDir) !== join(realpathSync.native(base), "subagents", sessionId)) return;
		const entries = readdirSync(subDir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.isFile() && entry.name.endsWith(".jsonl")) {
				rmSync(join(subDir, entry.name), { force: true });
			}
		}
		// Remove directory only if completely empty (i.e., no retained worktrees/ or other files)
		if (readdirSync(subDir).length === 0) {
			rmdirSync(subDir);
		}
	} catch {
		/* Non-fatal cleanup; never break conversation deletion. */
	}
}

const sharedStores = new Map<string, RequestTelemetryStore>();

/** Return the process-wide RequestTelemetryStore scoped to a specific dataDir. */
export function sharedTelemetry(dataDir: string): RequestTelemetryStore {
	let store = sharedStores.get(dataDir);
	if (!store) {
		store = new RequestTelemetryStore(dataDir);
		sharedStores.set(dataDir, store);
	}
	return store;
}

/** Startup hygiene: prune telemetry files older than 14 days or exceeding 100 MiB total. */
export function pruneTelemetryDir(dataDir: string, now = Date.now()) {
	try {
		const dir = telemetryDir(dataDir, false);
		if (!existsSync(dir)) return;
		const files: { path: string; mtimeMs: number; size: number }[] = [];
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
			const full = join(dir, entry.name);
			try {
				const st = statSync(full);
				if (now - st.mtimeMs > PRUNE_MAX_AGE_MS) {
					rmSync(full, { force: true });
				} else {
					files.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
				}
			} catch { /* skip disappeared file */ }
		}
		let total = files.reduce((s, f) => s + f.size, 0);
		if (total > PRUNE_MAX_TOTAL_BYTES) {
			files.sort((a, b) => a.mtimeMs - b.mtimeMs);
			for (const f of files) {
				if (total <= PRUNE_MAX_TOTAL_BYTES) break;
				try {
					rmSync(f.path, { force: true });
					total -= f.size;
				} catch { /* ignore */ }
			}
		}
	} catch {
		/* Startup pruning is best-effort. */
	}
}
