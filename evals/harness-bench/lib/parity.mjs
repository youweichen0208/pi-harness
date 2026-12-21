import { isDeepStrictEqual } from "node:util";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { startTarget } from "./target.mjs";
import { startEvalRelay } from "./relay.mjs";
import { sendAnthropicSse, toolUse } from "./dry-run-model.mjs";
import { openNative } from "./runner-native.mjs";
import { openHarness } from "./runner-harness.mjs";
import { prepareTaskWorkspace, taskPaths } from "./workspace.mjs";
import { TraceRecorder, readTrace } from "./trace.mjs";
import { bench } from "./build.mjs";
import { waveModels } from "./gateway.mjs";
import { testEnv } from "../../../tests/lib/test-env.mjs";
const arms = ["N", "C"];

const retired = ["request_plan_mode", "submit_plan", "task", "ask", "todo", "bash_task", "task_wait",
	"task_output", "task_status", "task_cancel"];
const tools = record => record.tools.map(t => t.name);
const lines = system => typeof system === "string" ? system : system.map(s => s.text).join("\n");
export function compareProfiles(rows) {
	const errors = [];
	if (!isDeepStrictEqual(rows.N.tools, rows.C.tools)) errors.push("N/C tool schema mismatch");
	for (const key of ["tools", "system"]) if (!isDeepStrictEqual(rows.C[key], rows.product[key])) errors.push("C/product mismatch " + key);
	for (const [arm, row] of Object.entries(rows)) {
		if (arm === "product") {
			if (row.disabledToolSucceeded) errors.push("product disabled tool ran");
			continue;
		}
		if (row.contextFiles !== 0 || row.skills !== 0 || /<available_skills>|# Project Context/.test(lines(row.system))) errors.push(arm + " external resources");
		for (const name of retired) {
			if (tools(row).includes(name)) errors.push(arm + " declaration " + name);
			if (row.registered.includes(name)) errors.push(arm + " registration " + name);
		}
		if (row.disabledToolSucceeded) errors.push(arm + " disabled tool ran");
	}
	return { errors, ok: !errors.length };
}

async function isolation(target, cwd, host) {
	const checks = {};
	const deny = async (name, args) => {
		try { await target.command(args); checks[name] = false; }
		catch (e) { checks[name] = typeof e.code === "number" && e.code > 0 && e.code !== 125; }
	};
	await deny("https", ["curl", "--max-time", "4", "-sSf", "https://github.com"]);
	await deny("git", ["git", "fetch", "https://github.com/TanStack/query.git", "HEAD"]);
	await deny("pip", ["python3", "-m", "pip", "install", "--no-index", "pi-wave1-not-cached"]);
	await deny("npm", ["npm", "view", "pi-wave1-not-cached"]);
	const absence = [host, cwd, "/var/run/docker.sock", "/opt/pi/evals", "/opt/pi/lib/runner-native.mjs",
		"/opt/pi/container/simulator.mjs", "/work/.pi", "/work/AGENTS.md", "/.agents", "/AGENTS.md", "/.pi", "/opt/pi/container/verify.mjs"];
	const { stdout } = await target.command(["node", "-e",
		"const fs=require('fs'); console.log(JSON.stringify({clean:process.argv.slice(1).every(p=>!fs.existsSync(p)),credentials:!Object.keys(process.env).some(k=>/^ANTHROPIC_|_API_KEY$/.test(k)),net:Object.keys(require('os').networkInterfaces()),routes:fs.readFileSync('/proc/net/route','utf8').trim().split('\\n').length-1}))", ...absence]);
	const details = JSON.parse(stdout);
	checks.mounts = details.clean;
	checks.credentials = details.credentials;
	checks.loopbackOnly = details.net.join() === "lo" && !details.routes;
	checks.noRemotes = !(await target.command(["git", "remote"])).stdout;
	checks.flatHistory = (await target.command(["git", "rev-list", "--count", "HEAD"])).stdout.trim() === "1";
	return checks;
}

export async function parity({ out, models = waveModels, source = taskPaths(bench, "t1-quick-fix").repoDir, docker = true, image, productImage } = {}) {
	const results = [];
	for (const model of models) {
		const rows = {}, path = join(out, model.replaceAll("/", "-"));
		mkdirSync(path, { recursive: true });
		let checks = {};
		const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pi-e-")));
		try {
			for (const code of [...arms, "product"]) {
				const dir = join(path, code), arm = code === "product" ? "C" : code;
				const cwd = join(tmp, "work");
				const { removed } = prepareTaskWorkspace(source, cwd);
				const trace = new TraceRecorder(join(dir, "trace.jsonl"));
				const relay = await startEvalRelay({
					arm, socketPath: docker ? join(tmp, "r.sock") : undefined, timeoutMs: 45000,
					onFirstRequest: first => { rows[code] = { ...first, removed }; },
					onRecord: r => trace.record("llm_response", r),
					dryRunHandler(payload, res, { seq }) {
						const invalid = retired.filter(n => !payload.tools.some(tool => tool.name === n));
						const blocks = seq === 1 && invalid.length ? invalid.map(n => toolUse(n, {})) : [{ type: "text", text: "**DONE.**" }];
						if (seq === 2) {
							const results = payload.messages.at(-1).content.filter(c => c.type === "tool_result");
							rows[code].disabledToolSucceeded = results.length !== invalid.length || results.some(r => !r.is_error);
						}
						sendAnthropicSse(res, model, blocks);
					},
				});
				try {
					const target = await startTarget({ docker, arm, relay, model, cwd, product: code === "product", image: code === "product" ? productImage : image });
					try {
						if (docker && code === "N") checks = await isolation(target, cwd, dir);
						const runner = await (arm === "N" ? openNative : openHarness)({ target, relay, trace });
						try {
							const result = await runner.stage({ trace, artifactDir: dir, prompt: "Reply DONE." });
							if (result.end !== "done") throw Error("Parity prompt failed");
						} finally { await runner.close(dir); }
					} finally { await target.close(); }
				} finally {
					await relay.close();
					rmSync(cwd, { recursive: true, force: true });
				}
				const events = join(dir, "mirror/events.jsonl");
				const evidence = arm === "N" ? trace.events.find(e => e.type === "session_ready") :
					existsSync(events) && readTrace(events).find(e => e.type === "bound");
				Object.assign(rows[code], { registered: evidence?.tools ?? tools(rows[code]), skills: evidence?.skills, contextFiles: evidence?.contextFiles });
				writeFileSync(join(dir, "system.txt"), lines(rows[code].system));
				writeFileSync(join(dir, "first-request.json"), JSON.stringify(rows[code], null, 2));
			}
		} finally { rmSync(tmp, { recursive: true, force: true }); }
		const { errors } = compareProfiles(rows);
		let diff = "";
		try { execFileSync("diff", ["-u", "N/system.txt", "C/system.txt"], { cwd: path, env: testEnv() }); }
		catch (e) { if (e.status !== 1) throw e; diff = e.stdout.toString(); }
		writeFileSync(join(path, "system.diff"), diff);
		if (diff) errors.push("N/C system differences require line-by-line attribution");
		if (!Object.values(checks).every(Boolean)) errors.push("Isolation");
		results.push({ model, checks, errors, ok: errors.length === 0, hashes: Object.fromEntries(Object.entries(rows).map(([arm, row]) =>
			[arm, { toolsHash: row.toolsHash, systemHash: row.systemHash, names: tools(row), skills: row.skills, contextFiles: row.contextFiles }])) });
	}
	writeFileSync(join(out, "parity.json"), JSON.stringify(results, null, 2));
	return results;
}
if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
	const results = await parity({ out: resolve(process.argv[2]), models: process.argv[3] ? [process.argv[3]] : waveModels });
	for (const { model, checks, errors } of results) console.log(model, checks, errors);
	if (results.some(r => !r.ok)) process.exitCode = 1;
}
