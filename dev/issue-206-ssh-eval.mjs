#!/usr/bin/env node
// Explicit node selection required. Measures the real harness SSH exec implementation.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { NodeWorkbench } from '../dist/server/node-workbench.js';
import { PluginSecrets } from '../dist/server/plugin-facilities.js';
import { startRemoteExecution } from '../dist/server/remote-execution.js';
const args = process.argv.slice(2);
const option = (key, fallback) => args.includes(key) ? args[args.indexOf(key) + 1] : fallback;
const nodeId = option('--allow-node', '');
assert(nodeId, 'Requires an explicitly authorized saved node ID via --allow-node');
const source = resolve(option('--data-dir', join(homedir(), '.pi-web')));
const node = JSON.parse(readFileSync(join(source, 'nodes.json'), 'utf8')).nodes.find(n => n.id === nodeId);
assert(node?.fingerprint, 'Requires a previously trusted saved host fingerprint; trust is never bypassed');
const out = resolve(option('--out', '.scratch/issue-206-ssh'));
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), 'pi-206-ssh-'));
let workbench, active = true, failure;
const report = { createdAt: new Date().toISOString(), nodeId, samplesPerArm: 10, command: 'printf pi-206-benchmark', cold: [], reused: [] };
const percentile = (values, q) => [...values].sort((a,b) => a-b)[Math.ceil(values.length*q)-1];
const started = performance.now();
try {
	writeFileSync(join(root, 'nodes.json'), JSON.stringify({ nodes: [node], sources: [] }), { mode: 0o600 });
	// Do not construct the source secret store when its key is absent: that could create a key.
	if (existsSync(join(source, 'secrets.key'))) {
		const secret = new PluginSecrets(source, join(source, 'node-workbench')).get(`node:${nodeId}:secret`);
		if (secret !== undefined) {
			mkdirSync(join(root, 'node-workbench'));
			new PluginSecrets(root, join(root, 'node-workbench')).set(`node:${nodeId}:secret`, secret);
		}
	}
	const execute = async lease => {
		const task = await startRemoteExecution(lease, '/', report.command, 10, () => {});
		const result = await task.finished;
		assert.equal(result.state, 'done'); assert.equal(result.output, 'pi-206-benchmark');
	};
	// Interleave arms to reduce drift. Cold includes connect/probe; reused excludes initial warmup.
	const warm = new NodeWorkbench(root); workbench = warm;
	const lease = await warm.acquireExecConnection('benchmark-warm', nodeId, () => active);
	await execute(lease);
	for (let i = 0; i < report.samplesPerArm; i++) {
		assert(performance.now() - started < 240000, 'Evaluation deadline exceeded');
		const cold = new NodeWorkbench(root);
		try {
			const at = performance.now();
			await execute(await cold.acquireExecConnection(`benchmark-cold-${i}`, nodeId, () => active));
			report.cold.push(performance.now() - at);
		} finally { await cold.dispose(); }
		const at = performance.now(); await execute(lease);
		report.reused.push(performance.now() - at);
		console.log(JSON.stringify({ sample: i + 1, coldMs: report.cold.at(-1), reusedMs: report.reused.at(-1) }));
	}
	report.coldP50Ms = percentile(report.cold, .5); report.reusedP50Ms = percentile(report.reused, .5);
	report.reductionPercent = 100 * (1 - report.reusedP50Ms / report.coldP50Ms);
	report.passed = report.reusedP50Ms < report.coldP50Ms;
	report.scope = 'Same readonly command and timeout supervisor, fresh connections versus reused connection; not a comparison to a historical custom SSH script.';
} catch (e) { failure = e; report.passed = false; report.error = e.message; }
finally { active = false; await workbench?.dispose(); rmSync(root, { recursive: true, force: true }); writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2)); }
console.log(`${report.passed ? 'PASS' : 'FAIL'} SSH comparison: ${out}/report.json`);
if (failure || !report.passed) process.exitCode = 1;
