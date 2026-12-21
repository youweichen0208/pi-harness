import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bench, scratch } from "./build.mjs";
import { testEnv } from "../../../tests/lib/test-env.mjs";

export const sources = join(scratch, "sources");
const file = join(bench, "tasks/upstream.json");
export const upstream = JSON.parse(readFileSync(file));
export function fetchSources(update = false) {
	mkdirSync(sources, { recursive: true });
	for (const [id, spec] of Object.entries(upstream)) {
		for (const kind of ["base", "reference"]) {
			if (!spec[kind]) continue;
			const name = id + "-" + kind;
			const tar = join(sources, name + ".tar.gz");
			if (!existsSync(tar)) {
				const url = "https://codeload.github.com/" + spec.repo + "/tar.gz/" + spec[kind];
				execFileSync("curl", ["-q", "--fail", "--silent", "--show-error", "--retry", "3", "--max-time", "180", "-o", tar + ".part", url], { env: testEnv() });
				renameSync(tar + ".part", tar);
			}
			const key = kind + "Digest";
			const digest = createHash("sha256").update(readFileSync(tar)).digest("hex");
			if (!spec[key] && update) spec[key] = digest;
			if (spec[key] !== digest) throw Error("Source archive checksum mismatch for " + name);
			console.log("Verified", name, digest);
			const path = join(sources, name);
			if (!existsSync(path)) {
				mkdirSync(path + ".tmp", { recursive: true });
				execFileSync("tar", ["-xzf", tar, "--strip-components=1", "-C", path + ".tmp"], { env: testEnv() });
				renameSync(path + ".tmp", path);
			}
		}
	}
	if (update) writeFileSync(file, JSON.stringify(upstream, null, "\t") + "\n");
}
if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) fetchSources(process.argv.includes("--freeze"));
