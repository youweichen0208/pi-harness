import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
/**
 * A malformed client message must never take the server down.
 * These types used to crash the whole process (TypeError in the handler):
 * the server must stay up, report sync failures as a notice, and keep serving.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";

const root = mkdtempSync(join(tmpdir(), 'pi-malformed-'));
const cwd = join(root, 'ws'); mkdirSync(cwd);
const server = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...profileEnv(join(root, "data")) } });
const { port: PORT } = server;
let exited = null;
server.child.on('exit', (code, signal) => { exited = { code, signal }; });

const CRASHERS = {
	edit_message: { messageId: 'm', text: [] },
	browse_dirs: { path: 123 },
	list_files: { path: 123 },
	search_files: { query: 123, reqId: 1 },
	set_provider_api_key: { provider: [], apiKey: [] },
	clear_provider_api_key: { provider: {} },
	save_model_config: { providerId: [], config: null },
	clone_provider: { provider: [], reqId: 1 },
	terminal_input: {},
	plugin_settings: {},
};

try {
	const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
	const notices = [];
	await new Promise(resolve => ws.on('open', resolve));
	ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'notice') notices.push(m.text); });
	ws.send(JSON.stringify({ type: 'hello', protocolVersion: PROTOCOL_VERSION, clientId: randomUUID() }));
	await sleep(1500);
	for (const [type, fields] of Object.entries(CRASHERS)) {
		ws.send(JSON.stringify({ type, ...fields }));
		await sleep(60);
		assert.equal(exited, null, `server must survive malformed "${type}"\n${server.logs.slice(-600)}`);
	}
	ws.send(JSON.stringify({ type: 'ping-after-malformed-and-not-a-real-type' }));
	ws.send('not json at all');
	ws.send(JSON.stringify({ type: 'get_state' }));
	await sleep(500);
	assert.equal(exited, null);
	assert((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok, 'server still answers HTTP');
	assert(notices.some(t => /请求处理失败/.test(t)), 'synchronous failures are reported to the client');
	ws.close();
	// A clientId that could leave uploads/<clientId>/ is refused at the handshake (4400).
	for (const bad of ['../../escape', 'a/b', '.hidden']) {
		const evil = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
		const closed = new Promise(resolve => evil.on('close', code => resolve(code)));
		await new Promise(resolve => evil.on('open', resolve));
		evil.send(JSON.stringify({ type: 'hello', protocolVersion: PROTOCOL_VERSION, clientId: bad }));
		assert.equal(await closed, 4400, `clientId ${bad} must be rejected`);
	}
	console.log('PASS malformed messages are contained; server stays up; unsafe clientIds are refused');
} finally {
	await server.stop();
	rmSync(root, { recursive: true, force: true });
}
