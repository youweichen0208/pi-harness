import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { createGunzip } from "node:zlib";
import { existsSync } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import lockfile from "proper-lockfile";
import manifest from "./omp-runtime.lock.json" with { type: "json" };

export const ompVersion = manifest.version;

export function ompTarget() {
	const platform = process.platform === "win32" ? "windows" : process.platform;
	const musl = platform === "linux" && !process.report.getReport().header.glibcVersionRuntime;
	return [platform, ...(musl ? ["musl"] : []), process.arch].join("-");
}

async function valid(path, asset) {
	try {
		const stat = await lstat(path);
		if (!stat.isFile() || stat.size !== asset.size) return false;
		const hash = createHash("sha256");
		for await (const chunk of createReadStream(path)) hash.update(chunk);
		return hash.digest("hex") === asset.sha256;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}

// Verify before making a downloaded file executable. Existing installs remain available on failure.
async function download(path, asset) {
	const tmp = path + "." + randomUUID() + ".part";
	const errors = [];
	try {
		const bundled = new URL("./bundled/" + asset.assetName + ".gz", import.meta.url);
		const sources = existsSync(bundled) ? [bundled] : [asset.assetApiUrl, asset.downloadUrl];
		for (const url of sources) {
			try {
				let input;
				if (url === bundled) {
					input = createReadStream(bundled);
				} else {
					const response = await fetch(url, { headers: { Accept: "application/octet-stream" }, signal: AbortSignal.timeout(600_000) });
					if (!response.ok || !response.body) {
						await response.body?.cancel();
						throw Error("HTTP " + response.status);
					}
					input = response.body;
				}
				const hash = createHash("sha256");
				let bytes = 0;
				const verifier = new Transform({
					transform(chunk, _encoding, done) {
						bytes += chunk.length;
						if (bytes > asset.size) return done(Error("OMP release exceeds locked size"));
						hash.update(chunk);
						done(null, chunk);
					},
				});
				const streams = url === bundled ? [input, createGunzip(), verifier] : [input, verifier];
				await pipeline([...streams, createWriteStream(tmp, { flags: "wx", mode: 0o600 })]);
				if (bytes !== asset.size || hash.digest("hex") !== asset.sha256) throw Error("OMP release checksum mismatch");
				await chmod(tmp, 0o700);
				await rename(tmp, path);
				return;
			} catch (error) {
				errors.push(error.message);
				await rm(tmp, { force: true });
			}
		}
		throw Error(`Unable to install OMP ${manifest.tag}: ${errors.join(", ")}`);
	} finally {
		await rm(tmp, { force: true });
	}
}

export async function ensureOmp(cache, target = ompTarget()) {
	const asset = manifest.platforms[target];
	if (!asset) throw Error("Unsupported OMP platform: " + target);
	const directory = join(cache, manifest.tag, target);
	const path = join(directory, target.startsWith("windows-") ? "omp.exe" : "omp");
	await mkdir(directory, { recursive: true, mode: 0o700 });
	if (await valid(path, asset)) return path;
	const release = await lockfile.lock(directory, { retries: { retries: 1200, minTimeout: 250, maxTimeout: 1000 }, stale: 30000 });
	try {
		if (!await valid(path, asset)) await download(path, asset);
		return path;
	} finally {
		await release();
	}
}
