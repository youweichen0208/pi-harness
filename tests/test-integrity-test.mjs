import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { checkTestIntegrity } from "../scripts/check-test-integrity.mjs";
import { testEnv } from "./lib/test-env.mjs";
import lock from "../runtime/omp-runtime.lock.json" with { type: "json" };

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

test("package measurement reads the locked OMP version and preserves the archived review", { skip: process.platform === "win32" }, t => {
	const { cwd, archive, output, run } = reviewFixture(t);
	writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "offline-measurement", version: "1.0.0", files: ["index.js"] }));
	writeFileSync(join(cwd, "index.js"), "export {};");
	const result = run("measure-package-size.mjs");
	assert.equal(result.status, 0, result.stderr);
	assert.equal(readFileSync(join(archive, "package-size.json"), "utf8"), "historical record");
	const report = JSON.parse(readFileSync(join(output, "package-size.json"), "utf8"));
	assert.equal(report.ompVersion, lock.version);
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
	const dir = join(archive, "omp/round-1");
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
		"tests/run-smoke.mjs": 'const ALL = ["missing-smoke", "omp-live-workbench-test"]',
		"tests/omp-live-workbench-test.mjs": "",
		"package.json": '{"scripts":{"test:foo":"node --import tsx tests/no-package.mjs"}}',
		".github/workflows/job.yml": "jobs:\n  ci:\n    steps:\n      - run: node tests/gone.mjs\n      - run: npm run test:missing",
	});
	for (const name of ["missing-smoke", "omp-live-workbench-test", "no-package", "gone.mjs", "test:missing"]) assert(result.includes(name), result);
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
		"package.json": '{"scripts":{"test:manual":"npm run test:omp-live","test:omp-live":"node tests/omp-live-workbench-test.mjs"}}',
		"tests/omp-live-workbench-test.mjs": "",
		".github/workflows/job.yml": "jobs:\n  ci:\n    steps:\n      - run: npm run test:manual\n      - run: node tests/omp-live-workbench-test.mjs\n      - run: node tests/example-test.mjs --omp-model=default",
	});
	assert.equal(result.match(/live model invocation in CI/g)?.length, 3);
});

test("checks the default offline scripts and their pre/post hooks outside CI too", t => {
	const result = fixture(t, {
		"package.json": JSON.stringify({ scripts: {
			"test": "npm run unit",
			unit: "node tests/example-test.mjs",
			postunit: "npm run test:omp-live",
			"test:smoke": "npm run start-check",
			"test:omp-stability": "node tests/example-test.mjs --omp-model=default",
			"start-check": "node tests/example-test.mjs --claude-settings",
			"test:omp-live": "node tests/omp-live-workbench-test.mjs",
		} }),
		"tests/omp-live-workbench-test.mjs": "",
		".github/workflows/job.yml": "jobs:\n  ci:\n    steps:\n      - run: npm run check:missing",
	});
	assert.match(result, /package\.json#test: .*live/);
	assert.match(result, /package\.json#test:smoke: .*live/);
	assert.match(result, /package\.json#test:omp-stability: .*live/);
	assert.match(result, /missing npm script check:missing/);
});

test("keeps physical microphone access out of CI and offline scripts including nested hooks", t => {
	const scripts = {
		"test:omp-native": "npm run test:omp-audio",
		"test:omp-audio": "node tests/example-test.mjs",
		"test:manual": "node tests/example-test.mjs --desktop --microphone",
	};
	const setup = entries => ({
		"package.json": JSON.stringify({ scripts: entries }),
		".github/workflows/job.yml": "jobs:\n  ci:\n    steps:\n      - run: npm run test:omp-native",
	});
	assert.equal(fixture(t, setup(scripts)), "");
	const result = fixture(t, setup({ ...scripts, "posttest:omp-audio": "npm run test:manual" }));
	assert.match(result, /job.yml: .*microphone/);
	assert.match(result, /package.json#test:omp-audio: .*microphone/);
	assert.match(result, /package.json#test:omp-native: .*microphone/);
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
