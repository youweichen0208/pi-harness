import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { ensureOmp, ompVersion } from "#omp-runtime";
import { boundedModelRelay } from "./bounded-model-relay.mjs";
import { startIsolatedHarness } from "./isolated-server.mjs";
import { removeOmpFixture } from "./remove-omp-fixture.mjs";
import { connectWorkbench, toolName } from "./omp-workbench.mjs";
import { localModel } from "./omp-model-fixture.mjs";
import { fixtureDataDir, writeProfile } from "./omp-profile.mjs";
import { scenarios } from "./omp-scenarios.mjs";
import { liveBrowserCases } from "./omp-options.mjs";

const cache = process.env.HARNESS_TEST_OMP_CACHE ?? join(tmpdir(), "pi-harness-test-omp");

// Match a complete path component in JSON, including escaped Windows
// separators. A checkout at /work must not match OMP's </workstation> tag.
export function includesWorkspace(serialized, cwd) {
	if (!cwd) throw Error("Missing workspace directory");
	for (const path of new Set([cwd, cwd.replaceAll("\\", "/")])) {
		const needle = JSON.stringify(path).slice(1, -1);
		for (let i = serialized.indexOf(needle); i >= 0; i = serialized.indexOf(needle, i + 1)) {
			if (!/[a-z0-9_-]/i.test(serialized[i + needle.length] ?? "")) return true;
		}
	}
	return false;
}

function refusalReason({ status, category, retryAfterSeconds }) {
	return `Upstream HTTP ${status} (${category})` + (retryAfterSeconds === undefined ? "" : `, retry after ${retryAfterSeconds}s`);
}

async function runCase(c, relay, model, executable) {
	const root = await realpath(await mkdtemp(join(tmpdir(), "omp-case-")));
	const home = join(root, "home"), cwd = join(root, "project"), data = join(root, "data");
	const profile = join(home, ".omp", "agent");
	const env = { HOME: home, USERPROFILE: home, PI_WEB_OMP_HOME: home, PI_WEB_CWD: cwd, PI_WEB_DATA_DIR: data, PI_WEB_OMP_CACHE_DIR: cache };
	const homes = [home], clients = new Set();
	const clientId = randomUUID();
	// Allow time for spaced requests without extending the relay's hard deadline.
	const pacing = relay.minIntervalMs * 6;
	const timeLimit = { soak: 45 * 60000, bash: 200000, "background-ui": 200000, "subagents-ui": 240000,
		long: 420000, "auto-compact": 420000, million: 900000, parallel: 240000 }[c.name] ?? 150000;
	const end = Math.min(relay.deadline, Date.now() + timeLimit + pacing);
	const provider = c.provider ?? "probe";
	const config = {
		dev: { autoqa: false }, tools: { commands: false }, mcp: { startupTimeoutMs: 5000 },
		...(c.provider && { modelRoles: { default: provider + "/" + model } }),
	};
	const target = { id: model, name: model, reasoning: c.reasoning, input: ["text"], contextWindow: 131072, maxTokens: 4096 };
	if (["million", "auto-compact", "auto-compact-off"].includes(c.name)) target.contextWindow = 1_000_000;
	if (c.name === "handoff" && c.maxTokens) target.maxTokens = Math.min(c.maxTokens, 8192);
	const models = { providers: { [provider]: { api: "anthropic-messages", baseUrl: relay.baseUrl, apiKey: relay.token, models: [target] } } };
	const check = () => {
		if (c.failure) throw c.failure;
		if (c.finished) throw Error("Scenario finished");
		if (relay.refusal) throw Error(refusalReason(relay.refusal));
		if (relay.exhausted) throw Error("Global request or time budget exhausted");
		if (Date.now() >= end) throw Error("Scenario time limit exceeded");
	};
	const observe = msg => {
		const messages = msg.data?.agent?.messages ?? msg.state?.messages ?? msg.appended ?? msg.messages ?? [];
		for (const m of messages) {
			if (m.role === "toolResult" && m.toolCallId) c.tools.set(m.toolCallId, toolName(m.toolName) + (m.isError ? " (error)" : ""));
		}
	};
	const options = { clientId, check, observe, timeout: c.live ? (c.name === "million" ? 720000 : c.name === "auto-compact" ? 180000 : 90000) + pacing : 20000 };
	let harness, browser, initialized = false;
	async function stop() {
		for (const client of clients) client.close();
		clients.clear();
		try { await browser?.close(); }
		finally { await harness?.stop(); }
	}
	async function connect(extra = {}) {
		const wire = await connectWorkbench(harness.port, { ...options, ...extra });
		clients.add(wire);
		return wire;
	}
	async function start({ entry = "chat", settings = {}, lang = "en", vision = false, cycleModels = false, persistent = false, port } = {}) {
		if (!harness) {
			if (!initialized) {
				if (cycleModels && !c.live) {
					Object.assign(target, { reasoning: true, maxTokens: 16384, thinking: { mode: "anthropic-adaptive", minLevel: "low", maxLevel: "high" } });
					models.providers[provider].models.push({ ...target, id: model + "-second", name: "Alternate fixture" });
					if (persistent) {
						const thinking = { mode: "effort", efforts: ["low", "medium", "high", "persistent"] };
						// OMP only exposes this opt-in setting for its Codex transport. This
						// offline profile uses the local relay and never sends a prompt.
						assert(c.noRequests && settings.models?.offline);
						models.providers["openai-codex"] = {
							...models.providers[provider], api: "openai-codex-responses",
							models: [{ ...target, id: "persistent-fixture", name: "Persistent fixture", input: ["text", "audio"], thinking }],
						};
						config.modelRoles = { default: provider + "/" + model };
					}
				}
				if (vision) {
					assert(!c.live || c.vision, "No declared image support");
					target.input.push("image");
				}
				if (c.peer) models.providers[provider].models.push({ ...target, id: c.peer.model, name: c.peer.model, reasoning: c.peer.reasoning });
				if (entry !== "chat") homes.push(join(data, "omp", "profiles", entry));
				for (const dir of homes) writeProfile(dir, models, { ...config, ...settings });
				initialized = true;
			}
			harness = await startIsolatedHarness({ env, ...(port && { nextPort: () => port }) });
		}
		c.url = "http://127.0.0.1:" + harness.port;
		if (c.withBrowser) {
			const { openBrowser } = await import("./omp-browser.mjs");
			c.browser = browser = await openBrowser(c.url, options, lang);
			c.wire = browser.wire;
		} else c.wire = await connect(entry === "wiki" ? { wikiCwd: cwd } : {});
		await c.wire.ready(model);
		if (c.provider) {
			assert(c.wire.state.model.provider === provider, "OMP selected an unexpected provider");
			if (!c.evidence.includes("OMP provider and selected model matched")) c.evidence.push("OMP provider and selected model matched");
		}
		return c.wire;
	}
	Object.assign(c, { cwd, data, home, profile, clientId, start, connect, check, async restart(whileOffline) {
		const port = harness.port;
		await stop(); harness = undefined;
		if (whileOffline) await whileOffline();
		return start({ port: whileOffline ? port : undefined });
	} });
	try {
		fixtureDataDir(data);
		await Promise.all([cwd, profile].map(dir => mkdir(dir, { recursive: true, mode: 0o700 })));
		await c.run(c);
		check();
		if (c.noRequests) assert.equal(c.requests.length, 0, "Unexpected model request");
		else assert(c.requests.length > 0, "No model request observed");
	} catch (error) {
		if (c.wire && (relay.refusal || relay.exhausted)) {
			// The relay can reject the last request before the preceding tool
			// results reach the UI. Collect only in-flight frames. Do not prompt
			// again, extend the global deadline or turn a partial run into a pass.
			const until = Math.min(Date.now() + 2000, relay.deadline);
			while (Date.now() < until && !(c.wire.state?.errorMessage && !c.wire.state.isStreaming)) await delay(25);
			try { await c.verifyTools?.(); } catch { /* Keep only evidence proven before the first incomplete step. */ }
		}
		if (!c.live) {
			const state = c.wire?.state;
			console.error(error.stack, { calls: c.requests.length, error: state?.errorMessage, tools: state?.tools,
				goal: state?.omp?.activity?.goal, todos: state?.omp?.activity?.todos, notices: c.wire?.events.filter(e => e.type === "notice").slice(-3),
				messages: state?.messages.slice(-6).map(m => [m.role, m.toolName, JSON.stringify(m.content).slice(0,400)]),
				events: state?.omp?.activity?.events?.slice(-14).map(e => e.name), logs: harness?.logs.slice(-600) });
		}
		throw error;
	} finally {
		c.finished = true;
		try { await stop(); } finally { await removeOmpFixture(root, homes, executable); }
	}
}

// Standalone regressions use the same lifecycle but can never receive credentials.
export async function offlineCase(name, run, { browser = false, noRequests = false } = {}) {
	return execute({ names: [name], maxRequests: 16, browser, noRequests }, { [name]: run });
}

export async function runSuite(options, credentials) {
	return execute(options, scenarios, credentials);
}

async function execute({ names, maxRequests, minIntervalMs, browser, report, noRequests, fixtureModel, targetInput }, cases, credentials) {
	// Reserve the output path before spending anything. Never overwrite an
	// existing file (in particular the source settings or another run's report).
	if (report) await writeFile(report, "", { mode: 0o600, flag: "wx" });
	const executable = await ensureOmp(cache);
	const live = !!credentials;
	let current;
	// Match the target ID for provider/model-specific behavior while still serving
	// every offline byte from our own HTTP fixture.
	const local = live ? undefined : await localModel(() => current, cases === scenarios ? fixtureModel ?? "deepseek-v4.1-flash" : undefined);
	const { baseUrl, apiKey, model, provider, reasoning = false } = credentials ?? local;
	const pair = names.includes("switch") || names.includes("fallback");
	const peer = pair ? (live ? credentials.peer : {
		model: model === "qwen4-max" ? "deepseek-v4.1-flash" : "qwen4-max", reasoning: true,
	}) : undefined;
	if (live && pair && (!peer || names.length !== 1)) throw Error("Missing isolated switch target");
	const results = [];
	const started = Date.now();
	const relay = await boundedModelRelay(baseUrl, {
		maxRequests, model, peerModel: peer?.model, apiKey, timeoutMs: (names.includes("soak") ? 45 : 20) * 60000, minIntervalMs, stopOnRefusal: live,
		injectOverload() {
			if (!current || current.finished || current.overloaded) return false;
			if (current.name !== "reconnect" && !(current.name === "fallback" && current.requests.length === 1)) return false;
			current.overloaded = true;
			return true;
		},
		observe(body) {
			// No client profiles or project files may accompany the synthetic case.
			if (!current || current.finished) throw Error("Outside the active scenario");
			const text = JSON.stringify(body);
			const forbidden = [relay.token, ...(live ? [apiKey] : []), ...(current.name === "ssh" ? ["secret123"] : [])];
			if (includesWorkspace(text, process.cwd()) || forbidden.some(value => text.includes(JSON.stringify(value).slice(1, -1)))) {
				current.failure = Error("Non-fixture path or credential in provider request");
				throw current.failure;
			}
			try { current.beforeForward?.(body); }
			catch (error) { current.failure = error; throw error; }
			current.requests.push(body);
			if (live) console.log("Relay", relay.requests + 1, "of", maxRequests, current.name);
		},
	});
	try {
		for (const name of names) {
			relay.rotate();
			const start = Date.now(), before = relay.requests;
			const active = current = { name, live, model, provider, reasoning, vision: credentials?.vision, maxTokens: credentials?.maxTokens,
				peer: name === "switch" || name === "fallback" ? peer : undefined, targetInput, run: cases[name], noRequests, requests: [], tools: new Map(), evidence: [],
				withBrowser: browser && (cases !== scenarios || ["task", "task-control", "extension", ...liveBrowserCases].includes(name)) };
			let status = "passed", reason;
			if (relay.refusal) {
				status = "unverified"; reason = "Stopped after " + refusalReason(relay.refusal);
			} else if (before === maxRequests || relay.exhausted) {
				status = "unverified"; reason = "Global request or time budget exhausted";
			} else {
				try { await runCase(active, relay, model, executable); }
				catch (error) {
					status = relay.exhausted ? "unverified" : "failed";
					// Only export test diagnostics. Never serialize model payloads,
					// tool arguments, raw provider errors, settings or HTTP headers.
					reason = relay.refusal ? refusalReason(relay.refusal)
						: (error.message || "Unexpected scenario error").split("\n")[0].replaceAll(apiKey, "[REDACTED]").replaceAll(relay.token, "[REDACTED]").slice(0, 180);
				}
			}
			const row = { name, model, ...(active.peer && { peer: active.peer.model }), live, status, requests: relay.requests - before, upstream: relay.statuses.slice(before), durationMs: Date.now() - start,
				tools: [...active.tools.values()], evidence: active.evidence, reason };
			results.push(row); console.log(JSON.stringify(row));
			if (report) await writeFile(report, JSON.stringify({ ompVersion, live, maxRequests, requests: relay.requests, results }, null, "\t") + "\n", { mode: 0o600 });
			current = undefined;
		}
	} finally {
		try { await relay.close(); }
		finally { await local?.close(); }
	}
	console.log(`${live ? "Live" : "Offline"} OMP ${ompVersion}: ${results.filter(r => r.status === "passed").length}/${names.length} passed, ${relay.requests}/${maxRequests} requests in ${Date.now() - started}ms`);
	if (results.some(r => r.status !== "passed")) process.exitCode = 1;
}
