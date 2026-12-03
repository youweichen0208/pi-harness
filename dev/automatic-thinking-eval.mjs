// Run the same synthetic tasks in freshly restored worktrees and SDK sessions.
// Confirmation repeats the complex tasks and runs 100 simple restatements and 100 other simple requests per arm.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Type } from "typebox";
import { boundedModelRelay } from "../tests/lib/bounded-model-relay.mjs";
import { requestSession } from "../tests/lib/request-source-session.mjs";
import { attachAutomaticThinking, thinkingCapability } from "../dist/server/automatic-thinking.js";
import { discoverModels } from "../dist/server/model-sources.js";
import { modelSourceProviderId } from "../dist/server/model-source-sync.js";
import { thinkingEntry } from "../dist/server/thinking-request.js";
import { resolvePiModel } from "./context-eval/pi-model.mjs";

const { values } = parseArgs({
	options: {
		"allow-paid": { type: "boolean" },
		model: { type: "string" },
		provider: { type: "string" },
		stage: { type: "string", default: "screen" },
		out: { type: "string" },
	},
});
if (!values["allow-paid"] || !values.model || !["screen", "confirm"].includes(values.stage))
	throw Error("Specify --allow-paid --model <configured id> --stage screen|confirm");
async function evaluationModel() {
	if (values.provider) {
		const native = await resolvePiModel({ provider: values.provider, id: values.model }, process.cwd());
		return { ...native, key: native.apiKey, source: "pi", slot: values.provider, declaredReasoning: native.reasoning };
	}
	const matches = discoverModels().connections.filter((c) => c.id === values.model);
	if (matches.length !== 1) throw Error("Select one uniquely configured model or give its native Pi --provider");
	return { ...matches[0], provider: modelSourceProviderId(matches[0]) };
}
const config = await evaluationModel();
const declared = config.declaredReasoning === true;
const root = mkdtempSync(join(tmpdir(), "pi-thinking-eval-"));
const work = join(root, "work");
mkdirSync(work);
const git = (...args) => execFileSync("git", ["-C", work, ...args], { stdio: "ignore" });
const path = join(work, "defaults.json");
const original = { retries: 3, offline: false, tags: ["core", "io"] };
writeFileSync(path, JSON.stringify(original));
git("init", "--quiet");
git("add", "defaults.json");
git(
	"-c",
	"user.name=Fixture",
	"-c",
	"user.email=fixture@localhost",
	"-c",
	"commit.gpgsign=false",
	"commit",
	"-qm",
	"baseline",
);

function simple(i) {
	const inputs = [
		[`Return exactly: "OK-${i}"`, `OK-${i}`],
		[`Return only the integer result of ${i + 1} times 7.`, String((i + 1) * 7)],
		[`原样复述："交付单 ${i}"`, `交付单 ${i}`],
		[`Extract only the filename from /var/reports/order-${i}.csv.`, `order-${i}.csv`],
		[`Repeat exactly: "Keep #${i}, including punctuation."`, `Keep #${i}, including punctuation.`],
		[`Return the middle integer after sorting [${i + 5}, ${i}, ${i + 1}]. Use digits only.`, String(i + 1)],
		[`请原样返回："build_${i}.tar.gz"`, `build_${i}.tar.gz`],
		[`从记录 {"id":${i},"active":false} 提取 active 的 JSON 字面值，仅输出该值。`, "false"],
	];
	const [prompt, answer] = inputs[i % inputs.length];
	return { id: `simple-${i}`, kind: "simple", prompt, answer, intended: i % 2 === 0 ? "restatement" : "classifier" };
}
function complex(i) {
	const changes = [
		[
			"Enable offline mode; halve retries, rounding up. Preserve tags in their original order.",
			{ ...original, retries: 2, offline: true },
		],
		[
			"Drop only the io tag. The network settings are already correct and must be retained.",
			{ ...original, tags: ["core"] },
		],
		[
			"Migrate to a profile with exactly 4 total attempts including the first. retries counts additional attempts. Add the tag retry at the end, preserving offline mode.",
			{ ...original, tags: ["core", "io", "retry"] },
		],
		[
			"An offline build must never retry. Enable that profile, prepend the build tag and retain every existing tag in order.",
			{ retries: 0, offline: true, tags: ["build", "core", "io"] },
		],
	];
	const [instruction, expected] = changes[i];
	return {
		id: `edit-${i}`,
		kind: "complex",
		expected,
		answer: "saved",
		intended: "classifier",
		prompt: `The Git worktree contains defaults.json with ${JSON.stringify(original)}. ${instruction} Preserve unrelated fields and add no keys. Use save_defaults exactly once. Then reply with just saved.`,
	};
}
const confirm = values.stage === "confirm";
const tasks = [
	...Array.from({ length: confirm ? 200 : 8 }, (_, i) => simple(i)),
	...Array.from({ length: confirm ? 16 : 4 }, (_, i) => complex(i % 4)),
];
const folder = resolve(".scratch/automatic-thinking");
mkdirSync(folder, { recursive: true });
const reportFile = values.out ?? join(folder, `${values.stage}-${Date.now()}.json`);
const rows = [];
const pct = (xs, q) => (xs.length ? xs.toSorted((a, b) => a - b)[Math.ceil(xs.length * q) - 1] : null);
const sum = (xs, key) => (xs.length && xs.every((x) => x[key] != null) ? xs.reduce((n, x) => n + x[key], 0) : null);
function summarize(xs) {
	const times = xs.filter((x) => x.kind === "simple" && x.firstTextMs != null).map((x) => x.firstTextMs);
	return {
		n: xs.length,
		passed: xs.filter((x) => x.pass).length,
		omissions: xs.filter((x) => x.omission).length,
		simple: times.length,
		firstTextP50: pct(times, 0.5),
		firstTextP95: pct(times, 0.95),
		totalMs: sum(xs, "elapsedMs"),
		cost: sum(xs, "cost"),
		tokens: sum(xs, "tokens"),
	};
}
function report() {
	const paths = {};
	for (const path of new Set(rows.map((r) => r.path))) {
		const subset = rows.filter((r) => r.path === path);
		const arms = Object.fromEntries(
			["A", "B", "C"].map((arm) => [arm, summarize(subset.filter((r) => r.arm === arm))]),
		);
		const { A, C } = arms;
		const relative = (a, c) => (a > 0 && c != null ? (c - a) / a : null);
		const latency = relative(A.firstTextP95, C.firstTextP95),
			cost = relative(A.cost, C.cost);
		const metricsPass =
			latency != null && cost != null && ((latency <= -0.1 && cost <= 0.05) || (cost <= -0.1 && latency <= 0.05));
		const comparable = A.n === C.n && A.n === arms.B.n && subset.every((r) => !r.error && r.firstTextMs != null);
		const observed = subset.filter((r) => r.arm === "C").map((r) => r.policy);
		const exercised =
			observed.includes(path) && observed.every((p) => p === path || (path === "classifier" && p === "fallback"));
		const qualityPass =
			comparable &&
			C.passed >= A.passed &&
			subset
				.filter((r) => r.arm === "C")
				.every((r) =>
					r.missed?.every((key) =>
						subset.find((a) => a.arm === "A" && a.taskIndex === r.taskIndex)?.missed?.includes(key),
					),
				);
		paths[path] = {
			arms,
			latencyChange: latency,
			costChange: cost,
			qualityPass,
			metricsPass,
			exercised,
			cache: Object.fromEntries(
				["cold", "hot", "unmeasured"].map((k) => [
					k,
					Object.fromEntries(
						["A", "B", "C"].map((arm) => [arm, summarize(subset.filter((r) => r.arm === arm && r.cache === k))]),
					),
				]),
			),
			qualified:
				path !== "native" &&
				exercised &&
				confirm &&
				rows.length === tasks.length * 3 &&
				comparable &&
				Math.min(A.simple, C.simple, arms.B.simple) >= 100 &&
				qualityPass &&
				metricsPass,
		};
	}
	writeFileSync(
		reportFile,
		JSON.stringify(
			{
				model: config.id,
				provider: config.provider,
				adapter: config.api,
				source: config.source,
				sourceSlot: config.slot,
				declaredReasoning: config.declaredReasoning ?? null,
				stage: values.stage,
				plannedTasks: tasks.length,
				paths,
				rows,
			},
			null,
			2,
		),
	);
}
try {
	for (const [index, task] of tasks.entries()) {
		const order = ["A", "B", "C"];
		for (let turn = 0; turn < 3; turn++) {
			const arm = order[(index + turn) % 3];
			git("restore", "--source=HEAD", "--", "defaults.json");
			let writes = 0,
				session,
				timer,
				classifications = 0;
			const usage = [];
			const row = {
				arm,
				id: task.id,
				taskIndex: index,
				kind: task.kind,
				cache: "unmeasured",
				reasoningTokens: null,
				cost: null,
				tokens: null,
				firstTextMs: null,
			};
			const factory = (pi) =>
				pi.registerTool({
					name: "save_defaults",
					label: "Save defaults",
					description: "Replace the worktree defaults.json",
					parameters: Type.Object(
						{ retries: Type.Number(), offline: Type.Boolean(), tags: Type.Array(Type.String()) },
						{ additionalProperties: false },
					),
					async execute(_id, args) {
						writes++;
						writeFileSync(path, JSON.stringify(args));
						return { content: [{ type: "text", text: "Saved" }], details: {} };
					},
				});
			const relay = await boundedModelRelay(config.baseUrl, { maxRequests: 5, timeoutMs: 90000 });
			let start;
			try {
				const f = await requestSession(
					root,
					{
						...config,
						reasoning: config.reasoning || config.unknownCapabilities?.includes("reasoning"),
						baseUrl: relay.baseUrl,
					},
					{
						baseline: true,
						physicalProvider: config.provider,
						tools: task.kind === "complex" ? ["save_defaults"] : [],
						factories: task.kind === "complex" ? [{ name: "fixture-edit", factory }] : [],
					},
				);
				session = f.session;
				const capability = declared && thinkingCapability(session.model);
				row.path = !capability
					? "native"
					: capability.adaptive
						? "adaptive"
						: capability.levels.length === 1
							? "single"
							: task.intended;
				if (arm === "A" && session.getAvailableThinkingLevels().includes("medium"))
					session.setThinkingLevel("medium", { persist: false });
				if (arm !== "A")
					attachAutomaticThinking(session, {
						sources: { declaredReasoning: () => config.declaredReasoning },
						forceClassifier: arm === "B",
						permitted: () => true,
						classified: (data) => {
							classifications++;
							usage.push(data.usage);
							row.classificationMs = data.latencyMs;
						},
					});
				session.subscribe((event) => {
					if (
						event.type === "message_update" &&
						event.assistantMessageEvent.type === "text_delta" &&
						event.assistantMessageEvent.delta.trim() &&
						row.firstTextMs === null
					)
						row.firstTextMs = performance.now() - start;
					if (event.type === "message_end" && event.message.role === "assistant")
						usage.push(event.message.usage.totalTokens ? event.message.usage : undefined);
				});
				start = performance.now();
				timer = setTimeout(() => void session.abort(), 90000);
				await session.prompt(task.prompt);
				const last = session.messages.at(-1);
				const output =
					last?.role === "assistant"
						? last.content
								.filter((b) => b.type === "text")
								.map((b) => b.text)
								.join("")
								.trim()
						: "";
				const saved = JSON.parse(readFileSync(path, "utf8"));
				row.missed = [];
				if (output !== task.answer) row.missed.push("reply");
				if (task.kind === "complex") {
					if (writes !== 1) row.missed.push("single write");
					if (Object.keys(saved).length !== 3) row.missed.push("schema");
					for (const key of Object.keys(task.expected)) {
						if (JSON.stringify(saved[key]) !== JSON.stringify(task.expected[key])) row.missed.push(key);
					}
				}
				row.omission = row.missed.length > 0;
				row.pass = last?.stopReason === "stop" && !row.omission;
				if (last?.stopReason !== "stop") row.error = last?.stopReason ?? "missing-response";
				row.tokens = usage.length && usage.every(Boolean) ? usage.reduce((n, u) => n + u.totalTokens, 0) : null;
				row.cost =
					usage.length && usage.every((u) => u && (u.cost.totalFromProvider || u.cost.total > 0))
						? usage.reduce((n, u) => n + u.cost.total, 0)
						: null;
				if (usage.length && usage.every((u) => Number.isFinite(u?.reasoning)))
					row.reasoningTokens = usage.reduce((n, u) => n + u.reasoning, 0);
				if (usage.some((u) => u?.cacheRead > 0)) row.cache = "hot";
				else if (usage.some((u) => u?.cacheWrite > 0)) row.cache = "cold";
				row.policy =
					session.sessionManager
						.getBranch()
						.filter((e) => e.customType === thinkingEntry)
						.at(-1)?.data.path ?? "native";
				if (arm === "B" && classifications !== 1) row.error = "classification-count";
			} catch (error) {
				row.error = error.name;
				row.pass = false;
			} finally {
				clearTimeout(timer);
				row.elapsedMs = start === undefined ? null : performance.now() - start;
				row.requests = relay.requests;
				row.classifications = classifications;
				session?.dispose();
				await relay.close();
			}
			rows.push(row);
			report();
			console.log(task.id, arm, row.pass, row.error ?? row.policy, Math.round(row.elapsedMs ?? 0));
		}
		// All arms failing before a visible response supplies no performance evidence.
		if (rows.slice(-3).every((r) => r.error && r.firstTextMs === null))
			throw Error("All three arms failed before visible output; report saved");
	}
} finally {
	rmSync(root, { recursive: true, force: true });
	console.log(reportFile);
}
