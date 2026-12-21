import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { detectUsageSemantics, normalizeUsage } from "../../../server/pi/usage-semantics.ts";
import { messageText } from "./simulator.mjs";
import { readTrace } from "./trace.mjs";

const kinds = ["input", "output", "cacheRead", "cacheWrite"];
const same = (a, b) => !!a && !!b && kinds.every(k => (a[k] ?? 0) === (b[k] ?? 0));
const total = usages => Object.fromEntries(kinds.map(k => [k, usages.reduce((sum, usage) => sum + (usage?.[k] ?? 0), 0)]));
const attemptId = a => a.safeResponseHeaders?.["x-request-id"];
const eventTime = event => event.at ?? Date.parse(event.ts ?? event.timestamp);
const success = rec => rec.status >= 200 && rec.status < 300;

export function costOf(records, schedule) {
	if (schedule && (!kinds.every(k => Number.isFinite(schedule[k]) && schedule[k] >= 0) ||
		!["inclusive-input", "standard"].includes(schedule.semantics))) throw Error("Incomplete or invalid USD price per million tokens");
	const semantics = schedule?.semantics ?? detectUsageSemantics(records);
	const measured = records.filter(r => r.usage).map(r => normalizeUsage(r.usage, semantics));
	const tokens = total(measured);
	tokens.total = kinds.reduce((sum, k) => sum + tokens[k], 0);
	const usd = prices => prices ? kinds.reduce((sum, k) => sum + tokens[k] * prices[k], 0) / 1e6 : null;
	const first = measured[0];
	return {
		tokens, semantics, inferred: !schedule, actual: usd(schedule), normalized: usd(schedule && { ...schedule, cacheRead: schedule.input }),
		peakContext: Math.max(0, ...measured.map(u => u.totalTokens)), firstCacheRead: first?.cacheRead ?? 0,
		firstHit: first?.promptTokens ? first.cacheRead / first.promptTokens : null,
	};
}

function matchSummaries({ transcript, events, records, actors, issues }) {
	const summaries = [], windows = [];
	for (const e of events) {
		if (!/^(branch_summary|compaction)_(start|end)$/.test(e.type)) continue;
		const type = e.type.replace(/_(start|end)$/, "");
		if (e.type.endsWith("_start")) windows.push({ type, sessionId: e.sessionId, start: eventTime(e) });
		else {
			const open = windows.findLast(w => w.type === type && w.sessionId === e.sessionId && !w.end);
			if (open) open.end = eventTime(e);
		}
	}
	const entries = transcript.filter(e => e.type === "compaction" || e.type === "branch_summary");
	const spans = entries.map(e => {
		const at = eventTime(e);
		const candidates = windows.filter(w => w.type === e.type && (!w.sessionId || w.sessionId === e.sessionId) &&
			w.start <= at + 300 && w.end >= at - 300);
		const within = candidates.filter(w => w.start <= at && at <= w.end);
		const w = within.length === 1 ? within[0] : candidates.length === 1 ? candidates[0] : undefined;
		// Branch changes may be recorded only in the conversation. Constrain the
		// search to the gap after the preceding persisted entry in that session.
		const previous = transcript.slice(0, transcript.indexOf(e)).findLast(p => p.sessionId === e.sessionId);
		return { entry: e, start: w?.start ?? (previous ? eventTime(previous) : at - 600000), end: w?.end ?? at, requests: [] };
	});
	for (const r of records.filter(r => r.summaryRequest)) {
		const possible = spans.filter(s => r.upstreamAt >= s.start - 300 && r.endedAt <= s.end + 300);
		const exact = possible.filter(s => r.upstreamAt >= s.start && r.endedAt <= s.end);
		const span = exact.length === 1 ? exact[0] : possible.length === 1 ? possible[0] : null;
		if (!span || actors[r.requestId]) { issues.push("ambiguous summary " + r.requestId); continue; }
		span.requests.push(r);
		actors[r.requestId] = span.entry.type === "compaction" ? "compaction" : "branch-summary";
	}
	for (const { entry, requests, start, end } of spans) {
		const raw = total(requests.map(r => r.usage));
		const count = requests.filter(success).length;
		if (!count || count > (entry.type === "compaction" ? 2 : 1)) issues.push("unmatched summary " + (entry.id ?? entry.type));
		summaries.push({ type: entry.type, start, end, sessionId: entry.sessionId, requestIds: requests.map(r => r.requestId),
			raw, reported: entry.usage, equal: same(raw, entry.usage) });
	}
	return summaries;
}

// Pi can persist an aborted assistant turn when a timed-out shell returns
// after the request clock has stopped. It is not a provider response. Require
// positive evidence for the cancellation and every previous wire dispatch.
function localShellAbort(events,transcript,ordered,rpc,message) {
	const empty=e=>e?.stopReason==="aborted" && !e.responseId && e.usage?.totalTokens===0 &&
		kinds.every(k=>e.usage[k]===0);
	if (!empty(rpc) || !empty(message) || !Number.isFinite(rpc.timestamp) || rpc.timestamp!==message.timestamp ||
		!rpc.model || rpc.model!==message.model || !Array.isArray(message.content) || message.content.length) return;
	const terminal=events.at(-1), end=events.findLast(e=>e.type==="tool_end");
	const previous=transcript.at(-2)?.message;
	if (terminal?.type!=="run_end" || terminal.error!=="Agent timeout" ||
		!events.some(e=>e.type==="run_error" && e.message===terminal.error) || transcript.at(-1)?.message!==message ||
		end?.detail!=="Command aborted" || !end.isError || !end.toolCallId || end.toolName!=="bash" ||
		previous?.role!=="toolResult" || previous.toolName!==end.toolName || !previous.isError ||
		previous.toolCallId!==end.toolCallId || events.indexOf(end)>=events.indexOf(rpc)) return;
	const dispatch=events.filter(e=>e.type==="dispatch");
	if (!ordered.length || dispatch.length!==ordered.length || dispatch.some((e,i)=>e.requestId!==ordered[i].requestId) ||
		events.indexOf(dispatch.at(-1))>=events.indexOf(end)) return;
	return {toolCallId:end.toolCallId,timestamp:rpc.timestamp,reason:terminal.error};
}

/** A wire ID is counted once. Neither nearest timestamp nor identical token counts
 * can disambiguate concurrent children. Only the official CLI arm is serial. */
export function auditRequests({ arm, records, hooks = [], transcript = [], events = [], mapping, droppedCount = 0, streamSnapshots = new Map() }) {
	const native = arm === "N" || arm === "native-pi";
	const issues = [], drift = [], actors = Object.create(null), mismatches = [];
	const byId = new Map(), matched = [], streamErrors=[];
	const ordered = [...records].sort((a, b) => a.seq - b.seq);
	for (const r of ordered) {
		if (!r.requestId || byId.has(r.requestId)) issues.push("missing or repeated relay ID");
		byId.set(r.requestId, r);
		if (success(r) && mapping && !mapping[r.model]?.includes(r.responseModel)) drift.push(r.requestId);
		if (success(r) && (!r.responseModel || !r.usage || r.usageSource === "unknown")) issues.push("unmeasured response " + r.requestId);
	}
	if (droppedCount) issues.push("dropped telemetry");
	const summaries = matchSummaries({ events, transcript, records: ordered, actors, issues });
	const main = ordered.filter(r => !r.summaryRequest);
	const bind = (r, actor, evidence) => {
		if (actors[r.requestId]) { issues.push("duplicate attribution " + r.requestId); return; }
		actors[r.requestId] = actor;
		matched.push({ requestId: r.requestId, actor, ...evidence });
	};
	let localAbort;
	if (native) {
		const errorTurns=transcript.filter(e=>e.type==="message" && e.message?.role==="assistant" && e.message.stopReason==="error");
		const rpc = events.filter(e => e.type === "rpc_assistant" && e.stopReason !== "error");
		const messages = transcript.filter(e => e.type === "message" && e.message?.role === "assistant" && e.message.stopReason !== "error").map(e => e.message);
		const retryEvents = events.filter(e => e.type === "auto_retry_start" || e.type === "rpc_assistant" && e.stopReason === "error");
		const used = new Set();
		let i = 0;
		for (const r of main) {
			if (!success(r)) {
				const retry = retryEvents.find(e => !used.has(e) && eventTime(e) >= r.upstreamAt - 300 && eventTime(e) <= r.endedAt + 5000);
				if (!retry) { issues.push("unconfirmed CLI retry " + r.requestId); continue; }
				used.add(retry);
				bind(r, "parent-normal", { retry: true });
				continue;
			}
			// A provider may send headers and partial usage before a stream
			// error. Match this paid attempt by provider ID and both transcripts.
			if (r.responseId && !r.stopReason) {
				const errors=retryEvents.filter(e=>e.type==="rpc_assistant" && !used.has(e) && e.responseId===r.responseId);
				const saved=errorTurns.filter(e=>e.message.responseId===r.responseId);
				if (errors.length || saved.length) {
					const a=errors[0], b=saved[0]?.message;
					if (errors.length!==1 || saved.length!==1 || !Number.isFinite(a.timestamp) ||
						a.timestamp!==b.timestamp || a.model!==b.model || !same(r.usage,a.usage) || !same(r.usage,b.usage)) {
						mismatches.push(r.requestId);
					} else {
						used.add(a);
						streamErrors.push(r.requestId);
						bind(r,"parent-normal",{streamError:true,responseId:a.responseId});
					}
					continue;
				}
			}
			const a = rpc[i], b = messages[i++];
			if (!a || !b || a.timestamp !== b.timestamp || a.responseId !== b.responseId || (r.responseId && a.responseId !== r.responseId)) {
				issues.push("RPC/session identity mismatch " + r.requestId);
				continue;
			}
			if (!same(r.usage, a.usage) || !same(r.usage, b.usage)) mismatches.push(r.requestId);
			bind(r, "parent-normal", { index: i, responseId: a.responseId });
		}
		if (rpc.length===i+1 && messages.length===i+1) {
			localAbort=localShellAbort(events,transcript,ordered,rpc[i],messages[i]);
		}
		if (!localAbort && (rpc.length !== i || messages.length !== i)) issues.push("unexpected RPC/session entry count");
	} else {
		for (const row of hooks) {
			if (row.source !== "hook") continue;
			const attempts = row.attempts ?? [];
			if (!attempts.length) issues.push("empty hook");
			for (const [i, attempt] of attempts.entries()) {
				const id = attemptId(attempt), r = byId.get(id);
				if (!r || r.summaryRequest) { issues.push("unknown hook attempt " + (id ?? "<missing>")); continue; }
				if (attempt.httpStatus !== r.status) issues.push("status mismatch " + id);
				if (attempt.outcome === "in_flight" || attempt.outcome === "orphaned") issues.push("unfinished hook " + id);
				if (success(r)) {
					if (attempt.outcome==="stream_error") streamErrors.push(id);
					if (i===attempts.length-1) {
						if (!same(r.usage,row.rawUsage??row.usage)) mismatches.push(id);
					} else {
						// The final row describes only the newest attempt. An
						// earlier HTTP 200 needs its own saved usage AND message.
						const history=streamSnapshots.get(id);
						const saved=transcript.filter(e=>e.sessionId===row.sessionId && e.type==="message" &&
							e.message?.role==="assistant" && e.message.responseId===r.responseId);
						const fields=["sessionId","runtimeId","localSeq","actor","actorKey"];
						if (attempt.outcome!=="stream_error" || r.stopReason || !r.responseId ||
							!history?.length || !history.every(h=>fields.every(k=>h[k]===row[k]) &&
								h.attempts.length===i+1 && h.attempts.every((a,j)=>attemptId(a)===attemptId(attempts[j]) &&
									a.httpStatus===attempts[j].httpStatus && a.outcome===attempts[j].outcome) && same(h.rawUsage,r.usage)) ||
							saved.length!==1 || saved[0].message.stopReason!=="error" || !same(r.usage,saved[0].message.usage)) mismatches.push(id);
					}
					if (row.responseModel && row.responseModel !== r.responseModel) issues.push("monitor response model mismatch " + id);
				}
				if (row.thinkingLevel && row.thinkingLevel !== "high" && row.actor !== "cache-warm") issues.push("thinking level mismatch " + id);
				bind(r, row.actor, { sessionId: row.sessionId, seq: row.seq, attempt: i + 1, actorKey: row.actorKey });
			}
		}
		const warms = matched.filter(x => x.actor === "cache-warm");
		for (const e of transcript.filter(e => e.type === "usage" && e.kind === "cache_warm")) {
			const possible = warms.filter(w => !w.transcript && (!e.sessionId || e.sessionId === w.sessionId) &&
				same(byId.get(w.requestId).usage, e.usage) && Math.abs(byId.get(w.requestId).endedAt - eventTime(e)) < 5000);
			if (possible.length === 1) possible[0].transcript = true;
			else issues.push("unresolved cache warm");
		}
	}
	const missing = ordered.filter(r => !actors[r.requestId]).map(r => r.requestId);
	const ok = !!ordered.length && !issues.length && !missing.length && !mismatches.length && !drift.length;
	return { ok, issues, missing, drift, droppedCount, mismatches, total: ordered.length, matched: Object.keys(actors).length,
		mainCoverage: main.length ? matched.length / main.length : null, actors, attempts: matched, summaries, localAbort, streamErrors };
}

const files = dir => existsSync(dir) ? readdirSync(dir, { recursive: true }).filter(f => f.endsWith(".jsonl")) : [];
function rows(path, previous) {
	if (!previous || !existsSync(previous)) return readTrace(path);
	const source = readFileSync(path);
	const prior = readFileSync(previous);
	const offset = prior.lastIndexOf(10) + 1;
	if (!source.subarray(0, offset).equals(prior.subarray(0, offset))) throw Error("Append-only evidence truncated or changed");
	return source.subarray(offset, source.lastIndexOf(10) + 1).toString().split("\n").filter(Boolean).map(line => JSON.parse(line));
}
export function auditArchive(out, { arm, mapping, previous, prompt } = {}) {
	const events = readTrace(join(out, "trace.jsonl"));
	const records = events.filter(e => e.type === "llm_response");
	const transcript = [], hooks = new Map(), streamSnapshots=new Map();
	let droppedCount = 0;
	const read = name => rows(join(out, name), previous && join(previous, name));
	for (const name of files(join(out, "mirror"))) {
		for (const row of read(join("mirror", name))) {
			if (name === "events.jsonl") {
				// The store emits its cumulative count on every drop.
				if (row.type === "dropped") droppedCount++;
			} else {
				const sessionId = name.slice(0, -6);
				const last=row.attempts?.at(-1);
				if (row.source==="hook" && row.stopReason==="error" && last?.outcome==="stream_error") {
					const id=attemptId(last);
					if (!streamSnapshots.has(id)) streamSnapshots.set(id,[]);
					streamSnapshots.get(id).push({...row,sessionId});
				}
				hooks.set(sessionId + "/" + row.runtimeId + "/" + row.localSeq, { ...row, sessionId });
			}
		}
	}
	const sessionFiles = arm === "N" ? ["session.jsonl"] : files(join(out, "sessions")).map(f => join("sessions", f));
	for (const name of [...sessionFiles, ...files(join(out, "subagents")).map(f => join("subagents", f))]) {
		if (!existsSync(join(out, name))) continue;
		const sessionId = readTrace(join(out, name))[0]?.id;
		for (const e of read(name)) transcript.push({ ...e, sessionId, at: Date.parse(e.timestamp) });
	}
	const result = auditRequests({ arm, mapping, records, hooks: [...hooks.values()], transcript, events, droppedCount, streamSnapshots });
	for (const e of events.filter(e => e.type === "plan_approved" && e.action === "execute")) {
		const first = transcript.find(t => t.sessionId === e.to && t.message?.role === "user")?.message;
		const text = typeof first?.content === "string" ? first.content : messageText(first);
		if (!text.includes("## Original request") || !text.includes("<request>\n" + prompt.trim() + "\n</request>")) {
			result.issues.push("Fresh Context missing original request");
			result.ok = false;
		}
	}
	return result;
}
