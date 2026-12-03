#!/usr/bin/env node
// Explicitly opt-in real-provider evaluation through the actual harness WebSocket service.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { chromium } from 'playwright-core';
import { CHROME_PATH } from '../tests/lib/chrome.mjs';
import { discoverModels } from '../dist/server/model-sources.js';
import { PROTOCOL_VERSION } from '../dist/server/protocol-version.js';
import { startIsolatedHarness, listenIsolated } from '../tests/lib/isolated-server.mjs';
const args = process.argv.slice(2);
if (!args.includes('--allow-paid')) throw Error('Requires --allow-paid and user authorization');
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const scenario = option('--scenario', 'context-tuned');
assert(['context-default', 'context-tuned', 'edit', 'edit-recovery', 'streaming'].includes(scenario));
const model = option('--model', 'deepseek-v4.1-flash');
const connection = discoverModels().connections.find(c => c.source === 'claude' && c.id === model);
assert(connection?.api === 'anthropic-messages');
const out = resolve(option('--out', `.scratch/issue-206-live/${scenario}-${Date.now()}`));
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), 'pi-206-live-'));
const dirs = Object.fromEntries(['work', 'agent', 'data', 'home'].map(name => [name, join(root, name)]));
for (const dir of Object.values(dirs)) mkdirSync(dir);
const requests = [], started = Date.now();
const maxRequests = scenario === 'edit' ? 70 : 16, deadlineMs = 900_000;
let phase = 'startup', harness, ws, state, trace, failure, snapshotCount = 0;
let busy = false, sequence = 0, browser, page;
const report = { scenario, model, createdAt: new Date().toISOString(), maxRequests, deadlineMs, source: 'claude', requests };
const relay = createServer(async (req, res) => {
	const controller = new AbortController();
	res.on('close', () => { if (!res.writableFinished) controller.abort(); });
	try {
		let body = ''; for await (const part of req) body += part;
		if (requests.length >= maxRequests || Date.now() - started >= deadlineMs) { res.writeHead(429).end('Evaluation budget reached'); return; }
		const parsed = JSON.parse(body);
		const entry = { index: requests.length, phase, atMs: Date.now() - started, bodyChars: body.length, model: parsed.model };
		requests.push(entry);
		const headers = { ...req.headers }; for (const k of ['host', 'content-length', 'connection']) delete headers[k];
		const url = new URL(connection.baseUrl), incoming = new URL(req.url, 'http://localhost');
		url.pathname = url.pathname.replace(/\/$/, '') + incoming.pathname;
		url.search = incoming.search;
		const response = await fetch(url, { method: req.method, headers, body, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]) });
		entry.status = response.status;
		res.writeHead(response.status, { 'content-type': response.headers.get('content-type') || 'application/json' });
		Readable.fromWeb(response.body).pipe(res);
	} catch { if (!res.headersSent) res.writeHead(502); res.end('Evaluation relay failed'); }
});
const wait = async (check, label) => {
	const until = Math.min(started + deadlineMs, Date.now() + 210_000);
	while (!check()) {
		if (Date.now() > until) throw Error(`Timed out: ${label}`);
		if (harness?.child.exitCode != null) throw Error('Harness exited');
		await delay(50);
	}
};
const send = obj => ws.send(JSON.stringify(obj));
const entries = () => readFileSync(state.sessionFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
const prompt = async text => {
	busy = false;
	const before = requests.length;
	send({ type: 'prompt', text, requestId: `live-${++sequence}` });
	await wait(() => busy, 'run start');
	await wait(() => !state.isStreaming && !state.recovery?.compaction?.active, 'run settle');
	await delay(400);
	assert(requests.length > before, 'actual provider request required');
	console.log(JSON.stringify({ scenario, phase, requests: requests.length, elapsedMs: Date.now() - started }));
};
try {
	const port = await listenIsolated(relay);
	const compaction = scenario === 'context-tuned' ? { enabled: true, modelOverrides: { [`live/${model}`]: { reserveTokens: connection.contextWindow - 40000, keepRecentTokens: 4000 } } } : { enabled: true };
	report.compaction = compaction;
	writeFileSync(join(dirs.agent, 'models.json'), JSON.stringify({ providers: { live: {
		api: connection.api, baseUrl: `http://127.0.0.1:${port}`, apiKey: connection.key, headers: connection.headers, authHeader: connection.authHeader, compat: connection.providerCompat,
		models: [{ id: model, reasoning: connection.reasoning, input: connection.input, contextWindow: connection.contextWindow, maxTokens: connection.maxTokens, compat: connection.compat }],
	} } }), { mode: 0o600 });
	writeFileSync(join(dirs.agent, 'settings.json'), JSON.stringify({ defaultProvider: 'live', defaultModel: model, cacheWarming: 'off', retry: { enabled: false }, compaction }));
	if (scenario === 'edit-recovery') {
		mkdirSync(join(dirs.agent, 'extensions'));
		writeFileSync(join(dirs.agent, 'extensions', 'race.ts'), `import {readFileSync,writeFileSync} from 'node:fs'; import {join} from 'node:path'; export default function(pi) { let changed = false; pi.on('tool_call', (e, ctx) => { if(e.toolName === 'edit' && !changed) { changed = true; const path = join(ctx.cwd, 'race.txt'); writeFileSync(path, readFileSync(path,'utf8').replace('old-value','external-value')); } }); }`);
	}
	harness = await startIsolatedHarness({ env: { PI_WEB_CWD: dirs.work, PI_WEB_DATA_DIR: dirs.data, PI_CODING_AGENT_DIR: dirs.agent, HOME: dirs.home, USERPROFILE: dirs.home, PI_WEB_TOKEN: '', PI_SNAPSHOT_TIMINGS: 'summary', PI_SNAPSHOT_TIMINGS_OUT: join(out, 'snapshot-timings.json') } });
	ws = new WebSocket(`ws://127.0.0.1:${harness.port}/ws`);
	await new Promise((yes, no) => { ws.once('open', yes); ws.once('error', no); });
	ws.on('message', raw => {
		const m = JSON.parse(raw);
		if (m.type === 'snapshot') { state = m.state; snapshotCount++; }
		if (m.type === 'snapshot_delta' && state) { state = { ...state, ...m.state, messages: [...state.messages, ...(m.appended ?? [])] }; snapshotCount++; }
		if (state?.isStreaming) busy = true;
		if (m.type === 'trace_result') trace = m.trace;
	});
	send({ type: 'hello', clientId: `live-${scenario}`, protocolVersion: PROTOCOL_VERSION });
	await wait(() => state?.model?.id === model && !state.tree?.verifying, 'model ready');
	report.thinkingLevel = state.thinkingLevel;
	if (scenario === 'streaming') {
		browser = await chromium.launch({ executablePath: CHROME_PATH });
		page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
		await page.addInitScript(() => { sessionStorage.setItem('pi-web-client-id', 'live-streaming'); window.livePerf = { frames: [], longTasks: [] }; let last = performance.now(); const tick = now => { window.livePerf.frames.push(now-last); last=now; requestAnimationFrame(tick); }; requestAnimationFrame(tick); new PerformanceObserver(list => { for(const e of list.getEntries()) window.livePerf.longTasks.push(e.duration); }).observe({ type: 'longtask', buffered: true }); });
		await page.goto(`http://127.0.0.1:${harness.port}`);
		await page.locator('.messages').waitFor();
		for (let i=0; i<3; i++) { phase = `stream-${i}`; await prompt(`Without tools, write 100 numbered lines about software verification. Each line must contain at least 15 English words. Use plain text, no code blocks. Start the numbering at ${i*100+1}. Do not summarize or omit lines.`); }
		report.browser = await page.evaluate(() => { const values = window.livePerf.frames.sort((a,b)=>a-b); return { frames: values.length, frameP99Ms: values[Math.floor(values.length*.99)], frameMaxMs: Math.max(...values), longTaskCount: window.livePerf.longTasks.length, longTaskMaxMs: Math.max(0,...window.livePerf.longTasks), renderedChars: document.querySelector('.messages')?.textContent.length }; });
		await page.screenshot({ path: join(out, 'streaming.png') });
		assert(report.browser.renderedChars > 10000, 'substantial real streamed output rendered');
	} else if (scenario === 'edit-recovery') {
		writeFileSync(join(dirs.work, 'race.txt'), 'selected = "old-value"\nuntouched = true\n');
		phase = 'stale-read-recovery';
		await prompt('Read race.txt and use the native edit tool to set selected to "new-value". Preserve untouched. A concurrent edit may change the file: use the current-file diagnostics returned by a failed edit to make one correction if they contain the needed current block; otherwise reread first. Do not blindly retry stale text. Do not use bash, write or scripts to modify it.');
		assert.equal(readFileSync(join(dirs.work, 'race.txt'), 'utf8'), 'selected = "new-value"\nuntouched = true\n');
	} else if (scenario.startsWith('context-')) {
		for (let batch = 0; batch < 4; batch++) {
			phase = `corpus-${batch}`;
			const corpus = Array.from({ length: 1200 }, (_, i) => `Record ${batch}-${i}: unit ${createHash('sha256').update(`${batch}-${i}`).digest('hex').slice(0, 12)} passed deterministic parsing; status stable; owner alpha; no action required.`).join('\n');
			await prompt(`This is a synthetic context evaluation. Do not use tools. Retain the project decision: release marker ORCHID-206 and owner alpha. Acknowledge this archival data with only OK-${batch}.\n<archive>\n${corpus}\n</archive>`);
		}
		phase = 'recall';
		await prompt('Without tools, state the release marker and owner from the earlier project decision in one sentence.');
		const last = entries().filter(e => e.type === 'message' && e.message.role === 'assistant').at(-1);
		report.recall = last.message.content.filter(c => c.type === 'text').map(c => c.text).join('');
		assert(report.recall.includes('ORCHID-206') && report.recall.includes('alpha'), 'decision retained');
	} else {
		const fixtures = [];
		for (let i = 0; i < 24; i++) {
			const name = `case-${i}.txt`, eol = i % 4 === 0 ? '\r\n' : '\n';
			const original = [`# fixture ${i}`, '重复行 unchanged', `\tselected_${i} = "old-${i}"`, '重复行 unchanged', 'footer: untouched'].join(eol) + eol;
			const expected = original.replace(`old-${i}`, `new-${i}`);
			writeFileSync(join(dirs.work, name), original); fixtures.push({ name, expected });
		}
		for (let batch = 0; batch < 6; batch++) {
			phase = `edit-${batch}`;
			const cases = fixtures.slice(batch * 4, batch * 4 + 4);
			await prompt(`This is a native edit evaluation, not a code-design task. For each of ${cases.map(c => c.name).join(', ')}, read the file then use the native edit tool once per file to change only old-N to new-N (N is the filename number). Preserve all other contents. Do not use bash, write, or scripts to modify files. Report completion briefly.`);
			for (const c of cases) assert.equal(readFileSync(join(dirs.work, c.name), 'utf8'), c.expected, `exact bytes ${c.name}`);
		}
		report.filesVerified = fixtures.length;
	}
	phase = 'trace';
	send({ type: 'trace_get', reqId: 'live-trace', conversationId: state.conversationId });
	await wait(() => trace, 'trace');
	writeFileSync(join(out, 'trace.json'), JSON.stringify(trace, null, 2));
	writeFileSync(join(out, 'session.jsonl'), readFileSync(state.sessionFile));
	const measured = trace.runs.flatMap(r => r.requests), tools = trace.runs.flatMap(r => r.tools);
	const nativeContext = measured.map(r => r.usage && typeof r.usage.input === 'number' ? r.usage.input + (r.usage.cacheRead ?? 0) + (r.usage.cacheWrite ?? 0) : null);
	Object.assign(report, { coverage: trace.coverage, processObservation: trace.processObservation, snapshotCount, compactions: trace.runs.flatMap(r => r.compactions ?? []), context: measured.map((r, i) => ({ requestId: r.requestId, estimate: r.contextTokens, nativeInputIncludingCache: nativeContext[i], usage: r.usage })), peakNativeContext: Math.max(...nativeContext.filter(x => x !== null)), peakEstimatedContext: Math.max(...measured.map(r => r.contextTokens ?? 0)), editCalls: tools.filter(t => t.toolName === 'edit'), host: trace.runs.map(r => ({ runId: r.runId, aggregates: r.aggregates })) });
	report.nativeCompactionUsage = entries().filter(e => e.type === 'compaction').map(e => ({ id: e.id, usage: e.usage }));
	report.acceptance = { allProviderRequestsInTrace: requests.length === measured.length, contextPeakAtMost100k: report.peakNativeContext <= 100000 && report.peakEstimatedContext <= 100000, compactionRecords: report.compactions.length, uniqueCompactions: new Set(report.compactions.map(c => c.id)).size };
	assert.equal(trace.coverage.trace_coverage, 1);
	assert.equal(measured.length, requests.length, "Trace must include every provider request, including native compaction");
	if (scenario === 'edit-recovery') {
		const failed = report.editCalls.filter(t => t.isError);
		assert.equal(failed.length, 1, 'one injected stale-read failure');
		assert.equal(report.editCalls.filter(t => !t.isError).length, 1, 'one successful correction');
		report.injectedFailure = failed[0];
		assert.equal(failed[0].failureCategory, 'exact_match', 'diagnostic guidance must not change the original failure category');
		const failedResult = entries().find(e => e.message?.role === 'toolResult' && e.message.toolName === 'edit' && e.message.isError);
		assert(JSON.stringify(failedResult?.message.content).includes('Candidate at line 1'), 'native failure includes current-file diagnostic');
	}
	if (scenario === 'edit') {
		assert(report.editCalls.length >= 24, 'native edit calls must be observed');
		report.editFailures = report.editCalls.filter(t => t.isError).length;
		report.editFailureRate = report.editFailures / report.editCalls.length;
		assert(report.editFailureRate < 0.05);
	} else if (scenario.startsWith('context-')) {
		assert(report.compactions.some(c => c.reason === 'threshold' && c.endMs && !c.aborted), 'automatic native compaction');
		assert(report.compactions.some(c => c.nextContextTokens < c.tokensBefore), 'next-request context decreases');
		assert(report.peakNativeContext <= 100000 && report.peakEstimatedContext <= 100000, 'bounded fixture peak <=100k');
	}
	report.passed = true;
} catch (e) { failure = e; report.passed = false; report.error = e.message; }
finally {
	if (state?.sessionFile && existsSync(state.sessionFile)) writeFileSync(join(out, 'session.jsonl'), readFileSync(state.sessionFile));
	if (ws?.readyState === WebSocket.OPEN) send({ type: 'abort' });
	await browser?.close(); ws?.terminate(); await harness?.stop(); relay.closeAllConnections();
	if (relay.listening) await new Promise(resolve => relay.close(resolve));
	rmSync(root, { recursive: true, force: true });
	report.elapsedMs = Date.now() - started;
	writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
}
console.log(`${report.passed ? 'PASS' : 'FAIL'} ${scenario}: ${out}/report.json`);
if (failure) process.exitCode = 1;
