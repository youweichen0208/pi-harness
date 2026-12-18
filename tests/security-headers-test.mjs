/** Baseline security headers are present on app pages, API routes and auth failures. */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";

const root = mkdtempSync(join(tmpdir(), 'pi-headers-'));
const cwd = join(root, 'ws'); mkdirSync(cwd);
const server = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...profileEnv(join(root, "data")), PI_WEB_TOKEN: 'secret' } });
const { port: PORT } = server;
try {
	for (const [label, path, status] of [['health (open)', '/api/health', 200], ['page with token', '/?token=secret', 200], ['401 without token', '/', 401]]) {
		const response = await fetch(`http://127.0.0.1:${PORT}${path}`);
		assert.equal(response.status, status, label);
		assert.equal(response.headers.get('content-security-policy'), "frame-ancestors 'self'", `${label}: CSP`);
		assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN', `${label}: X-Frame-Options`);
		assert.equal(response.headers.get('x-content-type-options'), 'nosniff', `${label}: nosniff`);
		assert.equal(response.headers.get('referrer-policy'), 'no-referrer', `${label}: Referrer-Policy`);
	}
	console.log('PASS security headers on pages, API and 401 responses');
} finally {
	await server.stop();
	rmSync(root, { recursive: true, force: true });
}
