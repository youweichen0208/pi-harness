import { cpSync, mkdtempSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { testEnv } from "../../../tests/lib/test-env.mjs";

export const root = fileURLToPath(new URL("../../../", import.meta.url));
export const bench = join(root, "evals/harness-bench");
export const scratch = join(root, ".scratch/native-pi/v95");
export const defaultImage = "pi-bench:native-v95";
export function localBuild() {
	mkdirSync(scratch, { recursive: true });
	const dir = mkdtempSync(join(scratch, "build-"));
	const server = join(dir, "dist/server");
	cpSync(join(root, "dist/server"), server, { recursive: true });
	cpSync(join(bench, "container/profile.mjs"), join(server, "pi/runtime-profile.js"));
	cpSync(join(bench, "lib/build-profile.mjs"), join(server, "pi/build-profile.mjs"));
	return { dir, entry: join(server, "index.js") };
}

export async function buildImage({ image = defaultImage, product = false } = {}) {
	const src = "evals/harness-bench";
	const files = ["package.json", "package-lock.json", "scripts/check-lockfile.mjs", "dist/server", "web/dist",
		"tests/lib/isolated-server.mjs", "tests/lib/test-env.mjs", src + "/container", src + "/lib/build-profile.mjs"];
	const env = testEnv({ COPYFILE_DISABLE: "1" });
	const tar = spawn("tar", ["-czf", "-", ...files], { cwd: root, env, stdio: ["ignore", "pipe", "inherit"] });
	const build = spawn("docker", ["build", "--target", product ? "runtime" : "benchmark", "-f",
		src + "/container/Dockerfile", "-t", image, "-"], { cwd: root, env, stdio: ["pipe", "inherit", "inherit"] });
	build.stdin.on("error", () => tar.kill());
	tar.stdout.pipe(build.stdin);
	const codes = await Promise.all([once(tar, "close"), once(build, "close")]);
	if (codes.some(([code]) => code !== 0)) throw Error("Docker build failed");
}
if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
	await buildImage({ image: process.argv[2] || defaultImage, product: process.argv.includes("--product") });
}
