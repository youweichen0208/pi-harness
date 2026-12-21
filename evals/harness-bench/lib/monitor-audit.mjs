import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { auditArchive } from "./audit.mjs";

/**
 * Cross-checks the Request Monitor's host telemetry against the eval relay,
 * which sees every upstream HTTP request and is therefore the ground truth.
 */

function readJsonl(file) {
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap(line => {
		try { return [JSON.parse(line)]; } catch { return []; }
	});
}

function readJson(file) {
	try { return JSON.parse(readFileSync(file, "utf8")); } catch { return undefined; }
}

/** Last write per seq wins; the store appends updates for in-flight records. */
export function loadTelemetry(artifactDir) {
	const dir = join(artifactDir, "telemetry");
	const sessions = [];
	if (!existsSync(dir)) return sessions;
	for (const name of readdirSync(dir).filter(n => n.endsWith(".jsonl"))) {
		const bySeq = new Map();
		let meta;
		for (const row of readJsonl(join(dir, name))) {
			if (row._meta) { meta = row; continue; }
			if (typeof row.seq === "number") bySeq.set(row.seq, row);
		}
		sessions.push({ sessionId: name.replace(/\.jsonl$/, ""), meta, records: [...bySeq.values()].sort((a, b) => a.seq - b.seq) });
	}
	return sessions;
}

const sameUsage = (a, b) => !!a && !!b && a.input === b.input && a.output === b.output && a.cacheRead === b.cacheRead && a.cacheWrite === b.cacheWrite;
const relayActor = hint => hint === "parent-plan" ? "parent-plan" : hint === "subagent" ? "subagent" : "parent-normal";
const pct = (n, d) => d ? Math.round((n / d) * 1000) / 10 : null;
const median = xs => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };

export function auditArm(artifactDir) {
	const meta = readJson(join(artifactDir, "manifest.json"));
	if (meta?.stage && meta.arm && meta.model) {
		const previous = join(dirname(artifactDir), "s" + (meta.stage - 1));
		const prompt = join(artifactDir, "prompt.md");
		return { method: "wire", ...auditArchive(artifactDir, {
			arm: meta.arm, prompt: existsSync(prompt) ? readFileSync(prompt, "utf8") : "",
			previous: meta.stage > 1 && meta.track !== "reset" ? previous : undefined,
			mapping: { [meta.model]: meta.mapping ?? [meta.model] },
		}) };
	}
	return { method: "legacy-estimate", ok: false, ...legacyEstimate(artifactDir) };
}

function legacyEstimate(artifactDir) {
	const trace = readJsonl(join(artifactDir, "trace.jsonl"));
	const relay = trace.filter(e => e.type === "llm_response").map(r => ({ ...r, t: Date.parse(r.startedAt) }));
	const sessions = loadTelemetry(artifactDir);
	const monitor = sessions.flatMap(s => s.records.map(r => ({ ...r, sessionId: s.sessionId })));
	const hook = monitor.filter(r => r.source === "hook");
	const snapshot = readJson(join(artifactDir, "monitor-snapshot.json"));

	// Pass 1: exact raw usage within ±10s. Pass 2: nearest start within 3s.
	// Model ids are not matched: the monitor records the upstream responseModel, the relay the requested id.
	const used = new Set();
	const pairs = [];
	const unmatchedRelay = [];
	for (const r of relay) {
		const candidates = hook.filter(m => !used.has(m));
		let best = candidates
			.filter(m => sameUsage(m.rawUsage ?? m.usage, r.usage) && Math.abs(m.startedAt - r.t) < 10_000)
			.sort((a, b) => Math.abs(a.startedAt - r.t) - Math.abs(b.startedAt - r.t))[0];
		let how = "usage";
		if (!best) {
			best = candidates
				.filter(m => Math.abs(m.startedAt - r.t) < 3_000)
				.sort((a, b) => Math.abs(a.startedAt - r.t) - Math.abs(b.startedAt - r.t))[0];
			how = "time";
		}
		if (best) { used.add(best); pairs.push({ relay: r, mon: best, how }); }
		else unmatchedRelay.push(r);
	}
	const phantom = hook.filter(m => !used.has(m));

	const confusion = {};
	const usageMismatch = [];
	const toolsMismatch = [];
	const msgCountDelta = [];
	const schemaDelta = [];
	const headerDelta = [];
	const statusMismatch = [];
	const modelIds = {};
	for (const { relay: r, mon: m } of pairs) {
		const key = `${relayActor(r.actorHint)} -> ${m.actor}`;
		confusion[key] = (confusion[key] ?? 0) + 1;
		if (m.model && r.model && m.model !== r.model) { const mk = `${r.model} -> ${m.model}`; modelIds[mk] = (modelIds[mk] ?? 0) + 1; }
		if (r.status === 200 && !sameUsage(m.rawUsage ?? m.usage, r.usage)) {
			usageMismatch.push({ relaySeq: r.seq, monSeq: m.seq, sessionId: m.sessionId, relay: r.usage, monitor: m.rawUsage ?? m.usage, stop: m.stopReason });
		}
		if (typeof m.logicalToolsCount === "number" && m.logicalToolsCount !== r.toolCount) {
			toolsMismatch.push({ relaySeq: r.seq, monSeq: m.seq, relay: r.toolCount, monitor: m.logicalToolsCount, relayTools: r.toolNames });
		}
		if (typeof m.logicalMessageCount === "number") msgCountDelta.push(m.logicalMessageCount - r.messageCount);
		if (typeof m.logicalToolSchemaChars === "number" && r.toolSchemaChars) schemaDelta.push(m.logicalToolSchemaChars - r.toolSchemaChars);
		const firstByte = m.attempts?.at(-1)?.headersMs ?? m.headersMs;
		if (typeof firstByte === "number" && typeof r.ttftMs === "number") headerDelta.push(firstByte - r.ttftMs);
		const monStatus = m.attempts?.at(-1)?.httpStatus;
		if (r.status && monStatus && r.status !== monStatus) statusMismatch.push({ relaySeq: r.seq, monSeq: m.seq, relay: r.status, monitor: monStatus });
	}

	const sum = (rows, pick) => rows.reduce((acc, row) => {
		const u = pick(row) ?? {};
		acc.input += u.input ?? 0; acc.output += u.output ?? 0; acc.cacheRead += u.cacheRead ?? 0; acc.cacheWrite += u.cacheWrite ?? 0;
		return acc;
	}, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

	const relayErrors = relay.filter(r => r.status !== 200);
	const monErrors = hook.filter(m => (m.attempts ?? []).some(a => a.outcome !== "ok" && a.outcome !== "in_flight"));
	const inFlight = hook.filter(m => (m.attempts ?? []).some(a => a.outcome === "in_flight" || a.outcome === "orphaned"));

	const alertCounts = {};
	for (const a of snapshot?.alerts ?? []) alertCounts[`${a.severity}:${a.code}`] = a.count;

	return {
		artifactDir,
		relay: { total: relay.length, errors: relayErrors.length, usage: sum(relay, r => r.usage), byActor: countBy(relay, r => relayActor(r.actorHint)) },
		monitor: {
			sessions: sessions.length,
			total: monitor.length,
			hook: hook.length,
			transcript: monitor.length - hook.length,
			errors: monErrors.length,
			inFlightOrOrphaned: inFlight.length,
			usage: sum(hook, m => m.rawUsage ?? m.usage),
			byActor: countBy(monitor, m => m.actor),
		},
		matching: {
			matched: pairs.length,
			byUsage: pairs.filter(p => p.how === "usage").length,
			byTimeOnly: pairs.filter(p => p.how === "time").length,
			coveragePct: pct(pairs.length, relay.length),
			missedByMonitor: unmatchedRelay.map(r => ({ seq: r.seq, startedAt: r.startedAt, actorHint: r.actorHint, status: r.status, model: r.model, messageCount: r.messageCount })),
			phantomInMonitor: phantom.map(m => ({ seq: m.seq, sessionId: m.sessionId, actor: m.actor, startedAt: m.startedAt, attempts: m.attempts?.map(a => a.outcome) })),
		},
		accuracy: {
			actorConfusion: confusion,
			modelIdDivergence: modelIds,
			usageMismatch,
			toolsCountMismatch: toolsMismatch,
			statusMismatch,
			messageCountDelta: { median: median(msgCountDelta), nonZero: msgCountDelta.filter(d => d !== 0).length },
			toolSchemaCharsDelta: { median: median(schemaDelta) },
			firstByteDeltaMs: { median: median(headerDelta), max: headerDelta.length ? Math.max(...headerDelta) : null },
		},
		snapshot: snapshot?.summary ? {
			conversationId: snapshot.conversationId,
			captureMode: snapshot.captureMode,
			totalRequests: snapshot.summary.totalRequests,
			tokens: snapshot.summary.tokens,
			cacheHitRate: snapshot.summary.cacheHitRate,
			steadyCacheHitRate: snapshot.summary.steadyCacheHitRate,
			parentCacheHitRate: snapshot.summary.parentCacheHitRate,
			subagentCacheHitRate: snapshot.summary.subagentCacheHitRate,
			cacheBustCount: snapshot.summary.cacheBustCount,
			p95TtftMs: snapshot.summary.p95TtftMs,
			alertCounts: snapshot.summary.alertCounts,
		} : { error: snapshot?.httpStatus ?? snapshot?.error ?? "missing" },
		alerts: alertCounts,
	};
}

function countBy(rows, fn) {
	const out = {};
	for (const row of rows) { const k = fn(row); out[k] = (out[k] ?? 0) + 1; }
	return out;
}

export function renderAuditMarkdown(label, a) {
	if (a.method === "wire") return [
		"### " + label,
		"- 请求对账 " + a.matched + "/" + a.total + "，" + (a.ok ? "通过" : "需核查"),
		"- 监控丢弃 " + a.droppedCount + "，用量不一致 " + a.mismatches.length + "，模型漂移 " + a.drift.length,
		"- 摘要 " + a.summaries.length + " 条，合并用量不同 " + a.summaries.filter(s => !s.equal).length + " 条",
		...a.issues.map(s => "- " + s), "",
	].join("\n");
	const u = x => `in=${x.input} out=${x.output} cr=${x.cacheRead} cw=${x.cacheWrite}`;
	return [
		`### ${label} · 历史估算，不能用于正式对账`,
		`- Relay (ground truth): ${a.relay.total} reqs, errors=${a.relay.errors}, ${u(a.relay.usage)}, actors=${JSON.stringify(a.relay.byActor)}`,
		`- Monitor: ${a.monitor.total} recs in ${a.monitor.sessions} session file(s) (hook=${a.monitor.hook}, transcript=${a.monitor.transcript}), errors=${a.monitor.errors}, inflight/orphaned=${a.monitor.inFlightOrOrphaned}, ${u(a.monitor.usage)}, actors=${JSON.stringify(a.monitor.byActor)}`,
		`- Matching: ${a.matching.matched}/${a.relay.total} (${a.matching.coveragePct}%) — by usage ${a.matching.byUsage}, time-only ${a.matching.byTimeOnly}; missed=${a.matching.missedByMonitor.length}, phantom=${a.matching.phantomInMonitor.length}`,
		`- Actor confusion: ${JSON.stringify(a.accuracy.actorConfusion)}`,
		`- Model id (requested -> monitor): ${JSON.stringify(a.accuracy.modelIdDivergence)}`,
		`- Usage mismatches: ${a.accuracy.usageMismatch.length}; tool-count mismatches: ${a.accuracy.toolsCountMismatch.length}; status mismatches: ${a.accuracy.statusMismatch.length}`,
		`- msgCount Δ median=${a.accuracy.messageCountDelta.median} (nonzero ${a.accuracy.messageCountDelta.nonZero}); schemaChars Δ median=${a.accuracy.toolSchemaCharsDelta.median}; first-byte Δ median=${a.accuracy.firstByteDeltaMs.median}ms max=${a.accuracy.firstByteDeltaMs.max}ms`,
		`- Snapshot(final conv): ${JSON.stringify(a.snapshot)}`,
		`- Alerts: ${JSON.stringify(a.alerts)}`,
		"",
	].join("\n");
}
