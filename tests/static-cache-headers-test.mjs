import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
// v94 protects upgrade and rollback with no-store HTML and immutable hashed assets.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = mkdtempSync(join(tmpdir(), 'pi-static-cache-'));

let server;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_TOKEN: '', PI_WEB_CWD: base, ...profileEnv(join(base, 'data'), { models: { providers: {} } }) } });
	const { port } = server;

	const head = async path => (await fetch(`http://127.0.0.1:${port}${path}`)).headers;

	const root = await head('/');
	assert.equal(root.get('cache-control'), 'no-store', 'the SPA entry point must not be stored');
	const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
	const asset = html.match(/\/assets\/[A-Za-z0-9._-]+\.(?:js|css)/)?.[0];
	assert(asset, `index.html must reference a hashed asset bundle:\n${html.slice(0, 400)}`);

	// Hashed assets stay immutable — they are addressed by content.
	const assetHeaders = await head(asset);
	assert.equal(assetHeaders.get('cache-control'), 'public, max-age=31536000, immutable', `hashed assets keep the immutable policy (${asset})`);

	// A deep SPA route is served the same entry point and must not be cached.
	const deep = await head('/some/deep/route');
	assert.equal(deep.get('cache-control'), 'no-store', 'a deep SPA route reuses the entry point without storing it');

	const conditional = await fetch(`http://127.0.0.1:${port}/`, { headers: { 'if-none-match': root.get('etag') ?? '' } });
	assert.equal(conditional.status, 200, 'a conditional load still delivers the current entry point instead of confirming a stale copy');
	assert.equal((await conditional.text()).match(/\/assets\/[A-Za-z0-9._-]+\.(?:js|css)/)?.[0], asset, 'the delivered entry point references the same current asset hash');

	console.log('PASS static caching: index.html and SPA routes use no-store, hashed assets stay immutable');
} finally {
	await server?.stop();
	rmSync(base, { recursive: true, force: true, maxRetries: 8 });
}
