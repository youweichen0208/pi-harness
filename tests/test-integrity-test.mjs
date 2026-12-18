import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { checkTestIntegrity } from "../scripts/check-test-integrity.mjs";
import { testEnv } from "./lib/test-env.mjs";
import manifest from "../package.json" with { type: "json" };

function fixture(t, entries) {
	const root = mkdtempSync(join(tmpdir(), "harness-integrity-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const [file, body] of Object.entries({
		"tests/run-smoke.mjs": 'const ALL = ["example-test"]',
		"tests/example-test.mjs": "",
		"package.json": '{"scripts":{"test":"node tests/example-test.mjs"}}',
		".github/workflows/job.yml": "jobs: {}",
		...entries,
	})) {
		mkdirSync(dirname(join(root, file)), { recursive: true });
		writeFileSync(join(root, file), body);
	}
	return checkTestIntegrity(root).errors.join("\n");
}

function reviewFixture(t) {
	const cwd = mkdtempSync(join(tmpdir(), "harness-report-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
	const archive = join(cwd, "docs/review-data"), output = join(cwd, "tests/scratch/review-data");
	mkdirSync(archive, { recursive: true });
	for (const file of ["package-size.json", "cleanup-audit.json"]) writeFileSync(join(archive, file), "historical record");
	const run = (script, ...args) => spawnSync(process.execPath, [resolve("tests", script), ...args], {
		cwd, encoding: "utf8", timeout: 20000,
		env: testEnv({ npm_config_offline: "true", npm_config_cache: join(cwd, "npm-cache") }),
	});
	return { cwd, archive, output, run };
}

test("package measurement reads the locked Pi version and preserves the archived review", { skip: process.platform === "win32" }, t => {
	const { cwd, archive, output, run } = reviewFixture(t);
	writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "offline-measurement", version: "1.0.0", files: ["index.js"] }));
	writeFileSync(join(cwd, "index.js"), "export {};");
	const result = run("measure-package-size.mjs");
	assert.equal(result.status, 0, result.stderr);
	assert.equal(readFileSync(join(archive, "package-size.json"), "utf8"), "historical record");
	const report = JSON.parse(readFileSync(join(output, "package-size.json"), "utf8"));
	assert.equal(report.piVersion, manifest.dependencies["@earendil-works/pi-coding-agent"]);
	assert(!Object.hasOwn(report, "sdk"));
	assert.equal(report.npm.fileCount, 2);
});

test("cleanup cannot pass without PID samples or overwrite historical measurements", t => {
	const { archive, output, run } = reviewFixture(t);
	const empty = run("verify-resource-cleanup.mjs");
	assert.equal(empty.status, 1);
	assert.match(empty.stderr, /no process samples/i);
	assert(!existsSync(join(output, "cleanup-audit.json")));
	assert.equal(readFileSync(join(archive, "cleanup-audit.json"), "utf8"), "historical record");
	if (process.platform === "win32") return;
	const dir = join(archive, "pi/round-1");
	mkdirSync(dir, { recursive: true });
	const sample = join(dir, "samples.jsonl");
	for (const invalid of [{ time: 1, pid: "1" }, { pid: process.pid }]) {
		writeFileSync(sample, JSON.stringify(invalid));
		const result = run("verify-resource-cleanup.mjs", archive);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /invalid sample/i);
		assert(!existsSync(join(output, "cleanup-audit.json")));
	}
	writeFileSync(sample, JSON.stringify({ time: Date.now(), processes: [{ pid: process.pid }] }));
	assert.equal(run("verify-resource-cleanup.mjs", archive).status, 1, "the test process is still alive");
	const audit = () => JSON.parse(readFileSync(join(output, "cleanup-audit.json"), "utf8"));
	assert.deepEqual(audit().remaining.map(item => item.pid), [process.pid]);
	writeFileSync(sample, JSON.stringify({ time: 1, pid: process.pid }));
	assert.equal(run("verify-resource-cleanup.mjs", archive).status, 0, "a newer process reused the sampled PID");
	assert.deepEqual(audit().reused.map(item => item.pid), [process.pid]);
	assert.equal(readFileSync(join(archive, "cleanup-audit.json"), "utf8"), "historical record");
});

test("resolves server output to its source before build, even with stale dist files", t => {
	const result = fixture(t, {
		"server/ok.ts": "export const ok = true",
		"dist/server/removed.js": "",
		"tests/lib/helper.mjs": 'import "../../dist/server/ok.js"; await import("../../dist/server/removed.js");',
		"tests/unit/example.test.ts": 'export * from "./missing.js";',
	});
	assert.match(result, /helper.mjs.*removed\.js/);
	assert.match(result, /example.test.ts.*missing\.js/);
	assert.doesNotMatch(result, /ok\.js/);
});

test("reports missing npm, smoke and CI entries and rejects live smoke defaults", t => {
	const result = fixture(t, {
		"tests/run-smoke.mjs": 'const ALL = ["missing-smoke", "pi-live-workbench-test"]',
		"tests/pi-live-workbench-test.mjs": "",
		"package.json": '{"scripts":{"test:foo":"node --import tsx tests/no-package.mjs"}}',
		".github/workflows/job.yml": "jobs:\n  ci:\n    steps:\n      - run: node tests/gone.mjs\n      - run: npm run test:missing",
	});
	for (const name of ["missing-smoke", "pi-live-workbench-test", "no-package", "gone.mjs", "test:missing"]) assert(result.includes(name), result);
});

test("checks actual interface usage without matching comments, historical content or malformed inputs", t => {
	assert.equal(fixture(t, {
		"tests/example-test.mjs": '// import "./missing.js"\nconst history = { text: "trace_get", file: "models.json" }; const invalid = { set_handoff: {} };',
	}), "");
	const result = fixture(t, {
		"tests/example-test.mjs": 'send({ type: "trace_get" }); if (m.type === "trace_result") log(m); import "@mariozechner/pi-coding-agent";',
	});
	for (const name of ["trace_get", "trace_result", "pi-coding-agent"]) assert(result.includes(name), result);
});

test("headless tests let Playwright choose its shell if there is no Chrome override", t => {
	assert.equal(fixture(t, {
		"tests/example-test.mjs": 'await chromium.launch({ executablePath: CHROME_PATH });',
	}), "");
	for (const op of ["||", "??"]) {
		const result = fixture(t, {
			"tests/example-test.mjs": `await chromium.launch({ executablePath: CHROME_PATH ${op} chromium.executablePath() });`,
		});
		assert.match(result, /headless shell/);
	}
});

test("project terminals use workspace ownership and node terminals retain their request scope", t => {
	assert.equal(fixture(t, {
		"tests/example-test.mjs": 'send({ type: "terminal_list", workspaceId }); send({ type: "node_request", action: "terminal_input", conversationId });',
	}), "");
	const result = fixture(t, {
		"tests/example-test.mjs": 'send({ type: "terminal_output", conversationId: active }); send({ type: "terminal_create", conversationId });',
	});
	for (const name of ["terminal_output", "terminal_create"]) assert(result.includes(name), result);
});

test("flags removed REST and DOM contracts, obsolete snapshot fields and SDK setup writes", t => {
	const result = fixture(t, {
		"tests/example-test.mjs": [
			'fetch(base + "/api/extensions"); route("**/api/system-prompt");',
			'page.locator(".setup-modal .modal-close"); document.querySelector(".view-switch button");',
			'page.waitForSelector("button.plugin-tab"); page.waitForSelector(".dd-update");',
			'page.locator(".workspace-group-manager input"); page.click(".workspace-group-actions button");',
			'page.locator(".workspace-outside button"); page.click(".wiki-chat-toggle");',
			'page.locator(".fp-modal"); page.waitForSelector(".fp-save-state.saved");',
			'page.locator(".thinking-segments"); page.click(".tree-hidden-toggle");',
			'page.click(".project-chevron"); page.locator(".fp-rich-toolbar button");',
			'page.click(".scratch-head .primary");',
			'const state = { taskProgress: {}, piConfigured: true };',
			'writeFileSync(join(agent, "models.json"), "{}");',
		].join("\n"),
	});
	for (const name of ["api/extensions", "api/system-prompt", "modal-close", "view-switch", "plugin-tab", "dd-update", "workspace-group-manager", "workspace-group-actions", "workspace-outside",
		"wiki-chat-toggle", "fp-modal", "fp-save-state", "thinking-segments", "tree-hidden-toggle",
		"project-chevron", "fp-rich-toolbar", "scratch-head .primary", "taskProgress", "piConfigured", "models.json"]) {
		assert(result.includes(name), name + " missing from " + result);
	}
});

test("rejects direct and aliased live invocations in CI", t => {
	const result = fixture(t, {
		"package.json": '{"scripts":{"test:manual":"npm run test:pi-live","test:pi-live":"node tests/pi-live-workbench-test.mjs"}}',
		"tests/pi-live-workbench-test.mjs": "",
		".github/workflows/job.yml": "jobs:\n  ci:\n    steps:\n      - run: npm run test:manual\n      - run: node tests/pi-live-workbench-test.mjs\n      - run: node tests/example-test.mjs --live-model=default",
	});
	assert.equal(result.match(/live model invocation in CI/g)?.length, 3);
});

test("checks the default offline scripts and their pre/post hooks outside CI too", t => {
	const result = fixture(t, {
		"package.json": JSON.stringify({ scripts: {
			"test": "npm run unit",
			unit: "node tests/example-test.mjs",
			postunit: "npm run test:pi-live",
			"test:smoke": "npm run start-check",
			"test:context-eval": "node tests/example-test.mjs --live-model=default",
			"start-check": "node tests/example-test.mjs --claude-settings",
			"test:pi-live": "node tests/pi-live-workbench-test.mjs",
		} }),
		"tests/pi-live-workbench-test.mjs": "",
		".github/workflows/job.yml": "jobs:\n  ci:\n    steps:\n      - run: npm run check:missing",
	});
	assert.match(result, /package\.json#test: .*live/);
	assert.match(result, /package\.json#test:smoke: .*live/);
	assert.match(result, /package\.json#test:context-eval: .*live/);
	assert.match(result, /missing npm script check:missing/);
});

test("keeps physical microphone access out of CI and offline scripts including nested hooks", t => {
	const scripts = {
		"test:pi-contract": "npm run test:pi-browser",
		"test:pi-browser": "node tests/example-test.mjs",
		"test:manual": "node tests/example-test.mjs --desktop --microphone",
	};
	const setup = entries => ({
		"package.json": JSON.stringify({ scripts: entries }),
		".github/workflows/job.yml": "jobs:\n  ci:\n    steps:\n      - run: npm run test:pi-contract",
	});
	assert.equal(fixture(t, setup(scripts)), "");
	const result = fixture(t, setup({ ...scripts, "posttest:pi-browser": "npm run test:manual" }));
	assert.match(result, /job.yml: .*microphone/);
	assert.match(result, /package.json#test:pi-browser: .*microphone/);
	assert.match(result, /package.json#test:pi-contract: .*microphone/);
});

test("checks retired operations in switch dispatch and interpolated HTTP paths", t => {
	const result = fixture(t, {
		"tests/example-test.mjs": [
			'switch (frame.type) { case "trace_result": break; }',
			// Assemble the retired path only in the failing miniature project.
			'fetch(`/api/' + 'extensions/${id}`);',
			'switch (legacy.text) { case "trace_get": break; }',
		].join("\n"),
	});
	assert.match(result, /retired message trace_result/);
	assert.match(result, /retired HTTP endpoint .*extensions/);
	assert.doesNotMatch(result, /trace_get/);
});

test("resolves public Pi imports with ESM exports, retaining the CJS and private path boundaries", t => {
	const sdk = {};
	for (const pkg of ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", "@mariozechner/pi-ai"]) {
		sdk["node_modules/" + pkg + "/package.json"] = JSON.stringify({ type: "module", exports: {
			".": { import: "./index.mjs" }, "./dist/index.js": "./dist/index.js",
		} });
		sdk["node_modules/" + pkg + "/index.mjs"] = "export {}";
		sdk["node_modules/" + pkg + "/dist/index.js"] = "export {}";
	}
	assert.equal(fixture(t, {
		...sdk,
		"tests/example-test.mjs": 'import "@earendil-works/pi-ai"; await import("@earendil-works/pi-coding-agent");',
	}), "");
	const rejected = fixture(t, {
		...sdk,
		"tests/example-test.mjs": [
			'import "@mariozechner/pi-ai";',
			'import "@earendil-works/pi-ai/dist/index.js";',
			'await import("../node_modules/@earendil-works/pi-ai/index.mjs");',
			'require("@earendil-works/pi-coding-agent");',
			'import "@earendil-works/pi-missing";',
		].join("\n"),
	});
	assert.equal(rejected.match(/unresolved or retired import/g)?.length, 5, rejected);
});

test("only the isolated profile writer can update Pi models.json", t => {
	const writer = 'writeFileSync(join(agentDir, "models.json"), JSON.stringify(models));';
	const guarded = "function writeProfile(agentDir, models) { isolatedDirectory(agentDir); " + writer + " }";
	assert.equal(fixture(t, { "tests/lib/pi-profile.mjs": guarded }), "");
	assert.match(fixture(t, { "tests/lib/pi-profile.mjs": writer }), /models\.json/);
	for (const path of ["tests/lib/other.mjs", "tests/example-test.mjs"]) {
		assert.match(fixture(t, { [path]: writer }), /models\.json/);
	}
	assert.match(fixture(t, {
		"tests/lib/pi-profile.mjs": 'writeFileSync(join(homedir(), ".pi", "agent", "models.json"), "{}");',
	}), /models\.json/);
});

test("rejects retired kernel imports even when matching files, aliases and packages exist", t => {
	const entries = {
		"package.json": JSON.stringify({ type: "module", imports: { "#omp-runtime": "./runtime/ensure-omp.mjs" }, scripts: {} }),
		"runtime/ensure-omp.mjs": "export {};",
		"node_modules/@oh-my-pi/pi-coding-agent/package.json": JSON.stringify({ exports: "./index.js" }),
		"node_modules/@oh-my-pi/pi-coding-agent/index.js": "export {};",
		"server/omp/session.ts": "export {};",
		"tests/lib/omp-suite.mjs": "export {};",
		"tests/example-test.mjs": [
			'import "#omp-runtime";',
			'export * from "../runtime/ensure-omp.mjs";',
			'await import("../dist/server/omp/session.js");',
			'require("@oh-my-pi/pi-coding-agent");',
			'import "./lib/omp-suite.mjs";',
		].join("\n"),
		"dev/experiment.mjs": 'await import("#omp-runtime");',
		"server/pi/live.ts": 'import "../omp/session.js";',
		"tests/retired-test.mjs": 'send({ type: "omp_activity" }); const current = state.omp;',
	};
	const result = fixture(t, entries);
	for (const name of ["#omp-runtime", "ensure-omp.mjs", "server/omp/session.js", "@oh-my-pi/pi-coding-agent",
		"lib/omp-suite.mjs", "dev/experiment.mjs", "server/pi/live.ts", "retired message omp_activity", "retired snapshot field omp"]) {
		assert(result.includes(name), name + " missing from " + result);
	}
});

test("a renamed wire operation cannot bring back retired controls", t => {
	const operations = ["recall_queue", "pi_goal", "pi_prediction_result", "pi_stream_settings", "pi_audio", "pi_btw_history", "pi_session_preview"];
	const result = fixture(t, {
		"tests/example-test.mjs": operations.map(type => `send({ type: "${type}" });`).join("\n"),
	});
	for (const type of operations) assert(result.includes("retired message " + type), type + " missing from " + result);
});

test("deployment scripts, Windows launch tests and CI cannot require retired artifacts", t => {
	const result = fixture(t, {
		"tests/portable-test.ps1": "$module = Join-Path $appDir 'resources/app/runtime/omp-runtime.lock.json'",
		".github/workflows/build.yml": "jobs:\n  build:\n    steps:\n    - run: node runtime/ensure-omp.mjs",
		"Dockerfile": "ENV PI_WEB_OMP_HOME=/data",
		"build/afterPack.cjs": "module.exports = async () => bundleOmp();",
	});
	for (const file of ["tests/portable-test.ps1", "build.yml", "Dockerfile", "build/afterPack.cjs"]) {
		assert(result.includes(file + ": retired runtime dependency"), file + " missing from " + result);
	}
});
