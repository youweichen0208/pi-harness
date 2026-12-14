/** The footer must receive pi-harness's own release version. */
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { startIsolatedHarness } from './lib/isolated-server.mjs';

const root = mkdtempSync(join(tmpdir(), 'pi-version-handshake-'));
const expected = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
let server;
try {
	server = await startIsolatedHarness({ env: {
		PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, 'data'), PI_WEB_OMP_HOME: join(root, 'agent'),
	} });
	const { port } = server;
	const version = await new Promise((resolve, reject) => {
		const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Origin: `http://127.0.0.1:${port}` } });
		const timer = setTimeout(() => { socket.terminate(); reject(new Error('ready timeout')); }, 8000);
		socket.on('open', () => socket.send(JSON.stringify({ type: 'hello', clientId: 'version-regression' })));
		socket.on('message', (data) => {
			const message = JSON.parse(data.toString());
			if (message.type !== 'ready') return;
			clearTimeout(timer);
			socket.close();
			resolve(message.serverVersion);
		});
		socket.on('error', (error) => { clearTimeout(timer); reject(error); });
	});
	assert.equal(version, expected, `ready.serverVersion should be pi-harness ${expected}, got ${version}`);
	console.log(`PASS ready.serverVersion is pi-harness v${expected}`);
} finally {
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
