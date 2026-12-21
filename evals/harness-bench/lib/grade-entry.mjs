// Read by the orchestrator and passed only to a detached scoring container.
import { cpSync } from "node:fs";
import { spawnSync } from "node:child_process";
cpSync("/input", "/work", { recursive: true, verbatimSymlinks: true });
process.chdir("/work");
const send = process.stdout.write.bind(process.stdout);
const options = JSON.parse(process.env.SCORING_OPTIONS);
let checks;
let samples;
if (options.benchmarkTask) {
	const timing = spawnSync(process.execPath, ["/judge/workload.mjs",options.benchmarkTask,String(options.stage)], {
		encoding:"utf8",timeout:30000, maxBuffer:1024*1024,
	});
	const line=timing.stdout?.trim().split("\n").at(-1);
	if (timing.status===0 && line?.startsWith("WORKLOAD ")) {
		try { samples=JSON.parse(line.slice(9)); } catch {}
	}
}
const started = performance.now();
try {
	if (options.python) {
		const result = spawnSync("python3", ["/hidden/verify.py", String(options.stage)], {
			env: { ...process.env, PYTHONPATH: "/judge:/work/src:/work", PYTHONDONTWRITEBYTECODE: "1" },
			timeout: 90000, maxBuffer: 4 * 1024 * 1024, encoding: "utf8",
		});
		if (result.status !== 0) throw Error((result.stderr || result.error?.message || "Python verifier failed").slice(-1800));
		checks = JSON.parse(result.stdout.trim().split("\n").at(-1));
	} else {
		const { verify } = await import("file:///hidden/verify.mjs");
		const result = await verify("/work", options);
		checks = result.checks ?? result;
	}
} catch (error) {
	checks = [{ name: "unloadable", ok: false, detail: String(error.stack ?? error).slice(0, 1800) }];
}
const verificationMs = performance.now() - started;
const elapsed = options.benchmarkTask ? null : verificationMs;
send("\nBENCH_RESULT " + JSON.stringify({ checks, elapsed, verificationMs, samples }) + "\n", () => process.exit(0));
