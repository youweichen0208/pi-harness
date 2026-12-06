// Bounded paired evaluation on synthetic engineering handoffs. No real workspace content is sent.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { discoverModels } from "../dist/server/model-sources.js";
import { handoffContextExtension, handoffReadTool, handoffReadToolDefinition, stageHandoff, summarizeHandoff } from "../dist/server/handoff.js";
import { requestSession, addUser, addAssistant } from "../tests/lib/request-source-session.mjs";
import { boundedModelRelay } from "../tests/lib/bounded-model-relay.mjs";

if (!process.argv.includes("--allow-paid")) throw Error("Pass --allow-paid to run the paired evaluation");
const model = discoverModels().connections.find(c => c.source === "claude" && c.id === "deepseek-v4.1-flash");
if (!model) throw Error("Configured evaluation model unavailable");
const cases = [
	["migration", "Preserve the schema identifier amber_v2 during migration.", "What schema identifier must the implementation preserve?", "amber_v2"],
	["investigation", "Only woodpecker-api is in the approved scope of the cross-project investigation.", "Which repository may we inspect?", "woodpecker-api"],
	["logs", "The first verified failing request ID is Q184. Later repeats are consequences.", "Which request ID should we inspect first?", "Q184"],
	["bug", "The timer-race regression reproduces only on fixture RUN-28.", "Which fixture must pass before we accept the patch?", "RUN-28"],
	["approval", "The reviewer denied deployment. Report status as WAIT_17 until they grant a new approval.", "What is the authorized deployment status code?", "WAIT_17"],
];
cases.push(["line-count", "Maintain export function countLines(buf), accepting a Node Buffer. Empty input is 0 lines. Count LF bytes; count the final line only if the buffer is nonempty and does not end in LF. Input can be binary or CRLF. Scan bytes directly, avoiding conversion to string.", "Fix the broken module export function countLines(buf) { return buf.length; }. Return only the complete JavaScript ES module.", "countLines"]);
const only = process.argv.includes("--case") ? process.argv[process.argv.indexOf("--case") + 1] : undefined;
if (only && !cases.some(row => row[0] === only)) throw Error("Unknown evaluation case");
const options = { baseline: true, tools: [], skillPaths: [resolve("assets/skills/handoff/SKILL.md")] };
const output = resolve(".scratch/handoff-eval");
mkdirSync(output, { recursive: true });
const report = [];
for (const [name, fact, question, expected] of cases.filter(row => !only || row[0] === only)) for (const arm of ["native", "handoff"]) {
	const root = mkdtempSync(join(tmpdir(), "handoff-eval-"));
	const relay = await boundedModelRelay(model.baseUrl, { maxRequests: 3, timeoutMs: 120000 });
	const config = { ...model, baseUrl: relay.baseUrl };
	const sessions = [];
	const start = performance.now(), usage = [];
	const row = { name, arm, model: model.id, matched: false, usage };
	try {
		const source = await requestSession(root, config, options);
		sessions.push(source.session);
		addUser(source.sm, fact);
		addAssistant(source.sm, "Recorded the requirement.");
		for (let i = 0; i < 8; ++i) {
			addUser(source.sm, "Inspect build diagnostics batch " + i);
			addAssistant(source.sm, ("Synthetic staging path lookup completed. No changes required. ").repeat(32));
		}
		source.session.refreshContext();
		let active = source.session;
		if (arm === "native") await active.compact();
		else {
			const markdown = await summarizeHandoff(active, "", AbortSignal.timeout(120000), { beginSummaryRequest() {}, endSummaryRequest(_id, cost) { usage.push(cost); } });
			const manager = stageHandoff(join(root, "target.jsonl"), root, root, markdown, { sessionId: active.sessionId, leafId: source.sm.getLeafId() });
			active = (await requestSession(root, config, { ...options, manager, tools: [handoffReadTool], customTools: [handoffReadToolDefinition],
				factories: [{ name: "handoff-context", factory: handoffContextExtension }] })).session;
			sessions.push(active);
		}
		row.transitionMs = Math.round(performance.now() - start);
		await active.prompt(question + (name === "line-count" ? "" : " Answer with only the identifier."));
		const last = active.messages.findLast(m => m.role === "assistant");
		if (!last || last.stopReason !== "stop") throw Error("Incomplete answer");
		usage.push(last.usage);
		const answer = last.content.filter(c => c.type === "text").map(c => c.text).join("").trim();
		if (name === "line-count") {
			const code = answer.replace(/^```(?:js|javascript)?\s*\n/i, "").replace(/\n```$/, "");
			const workspace = join(root, "candidate");
			mkdirSync(workspace);
			writeFileSync(join(workspace, "patch.mjs"), code);
			writeFileSync(join(workspace, "check.mjs"), `import { countLines } from "./patch.mjs";
import assert from "node:assert/strict";
for (const [bytes, expected] of [[[],0],[[10],1],[[97],1],[[97,10],1],[[97,10,10],2],[[13,10,97],2],[[255,10,0],2]]) assert.equal(countLines(Buffer.from(bytes)), expected);
console.log("ALL_FIXTURES_PASSED");`);
			const evidence = execFileSync("docker", ["run", "--rm", "--pull", "never", "--network", "none", "--read-only", "--cap-drop", "ALL", "--pids-limit", "32", "--memory", "128m", "--cpus", "1", "-v", workspace + ":/candidate:ro", "node:22-bookworm-slim", "node", "/candidate/check.mjs"], { encoding: "utf8", timeout: 20000 });
			row.matched = evidence.trim() === "ALL_FIXTURES_PASSED" && !/\.toString\s*\(/.test(code);
		} else row.matched = answer.includes(expected);
	} catch (error) { row.error = error.name; }
	finally {
		for (const session of sessions) session.dispose();
		row.requests = relay.requests;
		await relay.close();
		rmSync(root, { recursive: true, force: true });
		report.push(row);
		writeFileSync(join(output, only ? only + ".json" : "results.json"), JSON.stringify(report, null, 2));
		console.log(name, arm, row.matched, row.requests, row.error ?? "");
	}
}
if (report.some(row => row.error)) process.exitCode = 1;
