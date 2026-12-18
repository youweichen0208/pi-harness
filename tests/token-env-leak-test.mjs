import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
/**
 * PI_WEB_TOKEN authenticates browsers; it must not be inherited by terminals (or the
 * agent's bash tool), where `env` would put it into model context.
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

const TOKEN = 'tok-' + randomUUID();
const root = mkdtempSync(join(tmpdir(), 'pi-envleak-'));
const cwd = join(root, 'ws'); mkdirSync(cwd);
const server = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...profileEnv(join(root, "data")), PI_WEB_TOKEN: TOKEN, SHELL: process.env.SHELL || '/bin/sh' } });
const { port: PORT } = server;
try {
	const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${TOKEN}`);
	let output = '';
	await new Promise(resolve => ws.on('open', resolve));
	ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'terminal_output') output += m.data; });
	ws.send(JSON.stringify({ type: 'hello', protocolVersion: PROTOCOL_VERSION, clientId: randomUUID() }));
	await sleep(1500);
	ws.send(JSON.stringify({ type: 'terminal_create', terminalId: 'envcheck', cwd, cols: 120, rows: 30 }));
	await sleep(1500);
	// Print a marker around the lookup so an empty variable is distinguishable from "no output yet".
	ws.send(JSON.stringify({ type: 'terminal_input', terminalId: 'envcheck', data: 'echo "[[${PI_WEB_TOKEN}]]"; env | grep -c PI_WEB_TOKEN; echo END-MARK\r' }));
	for (let i = 0; i < 100 && !/END-MARK\s*\r?\n/.test(output.replace(/echo "[^\n]*END-MARK/g, '')); i++) await sleep(100);
	assert(output.includes('[[]]'), `terminal did not run the probe: ${JSON.stringify(output.slice(-300))}`);
	assert(!output.includes(TOKEN), 'PI_WEB_TOKEN must not be visible inside terminals');
	ws.close();
	// Anonymous health checks stay open but must never receive the token cookie.
	const anonymous = await fetch(`http://127.0.0.1:${PORT}/api/health`);
	assert.equal(anonymous.status, 200);
	assert.equal(anonymous.headers.get('set-cookie'), null, 'anonymous /api/health must not set the token cookie');
	assert.equal((await fetch(`http://127.0.0.1:${PORT}/`)).status, 401);
	const withToken = await fetch(`http://127.0.0.1:${PORT}/api/health?token=${TOKEN}`);
	assert.match(withToken.headers.get('set-cookie') ?? '', /pi_web_token=/, 'an authenticated request still gets the cookie');
	console.log('PASS PI_WEB_TOKEN is not inherited by terminals, and only authenticated requests get the token cookie');
} finally {
	await server.stop();
	rmSync(root, { recursive: true, force: true });
}
