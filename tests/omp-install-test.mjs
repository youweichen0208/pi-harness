// Validate installer concurrency, recovery and offline reuse with the signed release bytes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { ensureOmp, ompTarget } from "#omp-runtime";
import lock from "../runtime/omp-runtime.lock.json" with { type: "json" };

const source = await ensureOmp(process.env.HARNESS_TEST_OMP_CACHE || join(tmpdir(), "pi-harness-test-omp"));
const cache = await mkdtemp(join(tmpdir(), "omp-installer-"));
// Keep the copied installer within reach of the package's own node_modules.
const oldPackage = await mkdtemp(new URL("../node_modules/.omp-installer-test-", import.meta.url));
const fetchRelease = globalThis.fetch;
let calls = 0;
try {
	const target = ompTarget();
	const previousBytes = Buffer.from("offline fixture for the previous release");
	const version = "0.0.0-install-fixture";
	const previous = {
		version, tag: "v" + version,
		platforms: { [target]: { ...lock.platforms[target], size: previousBytes.length,
			sha256: createHash("sha256").update(previousBytes).digest("hex") } },
	};
	const oldModule = join(oldPackage, "ensure-omp.mjs");
	await copyFile(new URL("../runtime/ensure-omp.mjs", import.meta.url), oldModule);
	await writeFile(join(oldPackage, "omp-runtime.lock.json"), JSON.stringify(previous));
	const { ensureOmp: ensurePrevious } = await import(pathToFileURL(oldModule).href);
	globalThis.fetch = async () => new Response(previousBytes);
	const old = await ensurePrevious(cache);
	globalThis.fetch = async () => { calls++; return new Response("truncated"); };
	await assert.rejects(ensureOmp(cache), /checksum mismatch/);
	const directory = join(cache, lock.tag, ompTarget());
	assert.deepEqual(await readdir(directory), []);
	assert.deepEqual(await readFile(old), previousBytes, "failed upgrade overwrote the prior version");
	calls = 0;
	globalThis.fetch = async () => { calls++; return new Response(Readable.toWeb(createReadStream(source))); };
	const [a, b] = await Promise.all([ensureOmp(cache), ensureOmp(cache)]);
	assert.equal(a, b); assert.equal(calls, 1); assert.equal(dirname(a), directory);
	await writeFile(a, "corrupt");
	assert.equal(await ensureOmp(cache), a); assert.equal(calls, 2);
	assert.equal((await stat(a)).size, lock.platforms[ompTarget()].size);
	globalThis.fetch = () => { throw Error("Unexpected network request"); };
	assert.equal(await ensureOmp(cache), a);
	assert.notEqual(a, old);
	assert.equal(await ensurePrevious(cache), old);
	assert.equal(await ensureOmp(cache), a);
	console.log("PASS locked OMP installer: concurrent cold cache, truncated release, corrupted cache, offline version switch and rollback");
} finally {
	globalThis.fetch = fetchRelease;
	await Promise.all([cache, oldPackage].map(path => rm(path, { recursive: true, force: true })));
}
