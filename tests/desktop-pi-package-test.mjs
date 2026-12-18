import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { testEnv } from "./lib/test-env.mjs";

const read = file => readFileSync(file, "utf8");
const manifest = JSON.parse(read("package.json"));
const builder = parse(read("electron-builder.yml"));
const workflow = parse(read(".github/workflows/release-desktop.yml"));

test("npm and desktop use the locked production Pi packages", () => {
	const lock = JSON.parse(read("package-lock.json"));
	assert.equal(lock.version, manifest.version);
	assert.equal(lock.packages[""].version, manifest.version);
	for (const name of ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai"]) {
		assert.equal(manifest.dependencies[name], "1.10.0");
		assert.equal(lock.packages["node_modules/" + name].version, manifest.dependencies[name]);
	}
	assert.equal(builder.asar, false);
	const sdk = "node_modules/@earendil-works/pi-coding-agent";
	const resources = builder.extraResources?.find(item => item.from === sdk);
	assert.equal(resources?.to, "app/" + sdk);
	for (const file of ["README.md", "docs/**/*", "examples/**/*"]) assert(resources.filter.includes(file), file);
	assert(!builder.files.includes("**/*"), "Only include application assets in the installer");
});

test("the CLI and service templates keep Pi credentials separate from workbench data", t => {
	const home = mkdtempSync(join(tmpdir(), "pi service "));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const agent = join(home, "Pi profile 100%");
	const data = join(home, "workbench");
	const env = testEnv({ HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: agent, PI_WEB_DATA_DIR: data });
	const command = (...args) => execFileSync(process.execPath, [resolve("bin/pi-harness.mjs"), ...args], {
		cwd: home, encoding: "utf8", env, timeout: 15000,
	});
	const help = command("--help");
	assert.match(help, /--data-dir[^\n]+~\/\.pi-web/);
	assert.doesNotMatch(help, /<cwd>\/\.pi-web/);
	assert.match(help, /PI_CODING_AGENT_DIR[^\n]+~\/\.pi\/agent/);
	const output = command("server", "install", "--print");
	assert(output.includes("PI_CODING_AGENT_DIR") && output.includes("PI_WEB_DATA_DIR"));
	if (process.platform === "linux") {
		assert(output.includes('Environment="PI_CODING_AGENT_DIR=' + agent.replaceAll("%", "%%") + '"'));
	} else {
		assert(output.includes(agent));
	}
	assert(output.includes(data));
	for (const path of ["pi-harness-task.xml", "com.youweichen.pi-harness.plist", "pi-harness.service"]) {
		const template = read("deploy/" + path);
		assert.match(template, /@youweichen\/pi-harness/, path);
		assert.match(template, /PI_CODING_AGENT_DIR/, path);
		assert.match(template, /PI_WEB_DATA_DIR/, path);
		if (path.endsWith(".xml")) {
			assert.match(template, /^<\?xml [^>]*encoding="UTF-8"/);
			for (const [, text] of template.matchAll(/<!--([\s\S]*?)-->/g)) assert(!text.includes("--"), "Invalid XML comment");
		}
	}
});

test("Compose preserves both profiles on the same volume and exposes only loopback", () => {
	const compose = parse(read("docker-compose.yml")).services["pi-harness"];
	assert.deepEqual(compose.ports, ["127.0.0.1:8787:8787"]);
	assert(compose.volumes.includes("pi-harness-data:/data"));
	assert.equal(compose.environment.PI_WEB_ALLOW_HOSTS, "localhost,127.0.0.1");
	assert.equal(compose.environment.PI_CODING_AGENT_DIR, "/data/pi/agent");
	assert.equal(compose.environment.PI_WEB_DATA_DIR, "/data/pi-harness");
	const image = read("Dockerfile");
	for (const key of ["PI_CODING_AGENT_DIR", "PI_WEB_DATA_DIR"]) assert(image.includes(key + "=" + compose.environment[key]));
	assert.match(image, /USER node\s+CMD/);
	assert(read(".dockerignore").includes(".pi-web-desktop/"));
});

test("a manual build cannot update release assets and every platform must verify rollback", () => {
	const jobs = workflow.jobs;
	const publish = jobs["publish-release"];
	assert.deepEqual(new Set(publish.needs), new Set(["build-mac", "build-win", "build-linux", "compare-rendering"]));
	assert.match(publish.if, /github.event_name == 'push'/);
	for (const [name, job] of Object.entries(jobs)) {
		for (const step of job.steps) {
			if (/gh release (create|upload|edit)\b/.test(step.run)) {
				assert.match(step.if ?? job.if ?? "", /github.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\)/, name);
			}
		}
		if (!name.startsWith("build-")) continue;
		const commands = job.steps.map(step => step.run).join("\n");
		for (const phase of ["seed", "verify", "rollback"]) assert(commands.includes("packaged-upgrade-test.mjs " + phase), name + " " + phase);
		assert(commands.includes("packaged-server-start-test.mjs"));
	}
});

test("Windows runs the desktop server and its CLI under a console-capable Electron host", async () => {
	const { desktopServerExecutable } = await import("../electron/agent-runtime-env.mjs");
	const exe = join("Pi 测试", "pi.exe");
	assert.equal(desktopServerExecutable(exe, "win32"), join("Pi 测试", "pi-console.exe"));
	for (const platform of ["linux", "darwin"]) assert.equal(desktopServerExecutable(exe, platform), exe);
	assert.match(read("build/afterPack.cjs"), /\/SUBSYSTEM:CONSOLE/i);
	assert.match(read("electron/main.mjs"), /execPath: serverExecutable/);
});

test("a restart handoff job builds the web entry point before starting the replacement", () => {
	const jobs = parse(read(".github/workflows/ci.yml")).jobs;
	const steps = jobs["node-workbench"].steps.map(step => step.run?.trim());
	const restart = steps.indexOf("node tests/restart-handoff-test.mjs");
	assert(restart > 0 && steps.slice(0, restart).includes("npm run build"), "restart requires the packaged Web UI");
});

test("a failed native browser test stops a Windows matrix step before the next command", () => {
	const job = parse(read(".github/workflows/ci.yml")).jobs["desktop-rendering"];
	assert(job.strategy.matrix.os.some(os => os.startsWith("windows")));
	for (const step of job.steps) {
		if (!step.if && step.run?.trim().includes("\n")) {
			assert.equal(step.shell ?? job.defaults?.run?.shell, "bash", step.name);
			assert(!step["continue-on-error"], step.name);
		}
	}
});

test("Windows release verification cannot skip the terminal or restart handoff", () => {
	const windows = workflow.jobs["build-win"];
	assert(!windows["continue-on-error"]);
	for (const name of ["terminal-smoke", "restart-handoff"]) {
		const step = windows.steps.find(s => s.run?.trim() === "node tests/" + name + "-test.mjs");
		assert(step && !step.if && !step["continue-on-error"], name);
	}
});
