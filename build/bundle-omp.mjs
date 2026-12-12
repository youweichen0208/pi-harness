import { ensureOmp } from "../runtime/ensure-omp.mjs";
import manifest from "../runtime/omp-runtime.lock.json" with { type: "json" };
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import { homedir } from "node:os";

export async function bundleOmp(appRoot, platform, arch) {
	const target = (platform === "win32" ? "windows" : platform) + "-" + arch;
	const cache = process.env.PI_WEB_OMP_CACHE_DIR || join(homedir(), ".cache", "pi-harness", "omp");
	const executable = await ensureOmp(cache, target);
	const dir = join(appRoot, "runtime", "bundled");
	await mkdir(dir, { recursive: true });
	// Outer app signing must preserve the publisher's original Mach-O signature and bytes.
	await pipeline(createReadStream(executable), createGzip({ level: 1 }), createWriteStream(join(dir, manifest.platforms[target].assetName + ".gz")));
}
