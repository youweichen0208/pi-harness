// Use the installed versions in order, with only a temporary profile and a
// loopback provider. Each invocation may run after replacing the application.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { packagedEnv } from "./lib/packaged-env.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";
import { scriptedProvider } from "./lib/pi-contract-provider.mjs";
import { connectWorkbench, textOf } from "./lib/pi-workbench.mjs";

const args = process.argv.slice(2);
const phase = ["seed", "verify", "rollback", "resume"].includes(args[0]) ? args.shift() : null;
assert.equal(args.length, phase ? 3 : 4, "Expected phase, executable, app root and temp folder, or two executable/root pairs");
const paths = args.map(p => resolve(p));
const temp = realpathSync.native(phase ? paths[2] : mkdtempSync(join(tmpdir(), "pi-upgrade-")));
const inside = (base, file) => {
	const path = relative(base, file);
	return path && !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
};
assert(inside(realpathSync.native(tmpdir()), temp), "Use an isolated directory below the system temp folder");
const home = join(temp, "home"), data = join(temp, "data"), cwd = join(temp, "workspace");
const agent = join(home, ".pi", "agent");
const legacy = [join(home, ".omp"), join(data, "omp")];
const before = join(temp, "legacy.json"), current = join(temp, "current.json");
const json = file => JSON.parse(readFileSync(file, "utf8"));
const write = (file, value) => {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, value, { flag: "wx" });
};
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const inventory = () => legacy.map(base => readdirSync(base, { recursive: true }).sort().map(name => {
	const file = join(base, name), stat = statSync(file, { bigint: true });
	return [name, String(stat.mtimeNs), stat.isFile() ? hash(file) : null];
}));

function clientStore(mode, executable, root) {
	// Load the previous or current *packaged* store in its own Electron
	// process. A version-specific schema change must survive the return trip.
	const url = pathToFileURL(join(root, "dist/server/client-state.js")).href;
	execFileSync(executable, ["--input-type=module", "--eval", `
		import assert from "node:assert/strict";
		import { join } from "node:path";
		const { ClientStateStore } = await import(${JSON.stringify(url)});
		const { PI_WEB_CWD, PI_WEB_DATA_DIR } = process.env;
		const store = new ClientStateStore(join(PI_WEB_DATA_DIR, "client-state.json"));
		const phase = ${JSON.stringify(mode)};
		if (phase === "seed") {
			store.remember("upgrade", PI_WEB_CWD);
			store.saveSettings("upgrade", { thinkingWrap: false, toolsWrap: true });
		} else {
			assert.equal(store.get("upgrade").lastCwd, PI_WEB_CWD);
			assert.equal(store.getSettings("upgrade").toolsWrap, true);
			assert.equal(store.getSettings("upgrade").thinkingWrap, phase === "rollback");
			if (phase !== "resume") store.saveSettings("upgrade", { thinkingWrap: phase === "verify" });
		}
	`], { cwd, timeout: 60000, stdio: "inherit", env: packagedEnv(temp, root, executable, {
		HOME: home, USERPROFILE: home, PI_WEB_DATA_DIR: data, PI_WEB_CWD: cwd, PI_CODING_AGENT_DIR: agent,
	}) });
}

async function openPi(mode, launcher, root) {
	const { desktopServerExecutable } = await import(pathToFileURL(join(root, "electron/agent-runtime-env.mjs")).href);
	const executable = desktopServerExecutable(launcher);
	const fixture = await scriptedProvider();
	let server, wire;
	try {
		const env = packagedEnv(temp, root, executable, { ...profileEnv(data, { home, models: fixture.models }), PI_WEB_CWD: cwd });
		const start = options => startIsolatedHarness({
			executable, args: [join(root, "dist/server/index.js")], env: options, timeoutMs: 60000,
		});
		if (mode === "verify") {
			await assert.rejects(async () => {
				const unsafe = await start({ ...env, PI_WEB_DATA_DIR: join(legacy[0], "data") });
				await unsafe.stop();
			}, /legacy data directory/);
			assert.deepEqual(inventory(), json(before));
		}
		server = await start(env);
		wire = await connectWorkbench(server.port, { clientId: "upgrade", timeout: 45000 });
		await wire.ready("fixture-chat");
		assert.equal(Boolean(wire.state.runtime.legacyData), mode === "verify");
		if (mode === "verify") {
			assert.equal(wire.messages.length, 0);
			assert(!wire.state.sessionFile);
			await wire.turn("An independent Pi conversation.");
			assert.equal(fixture.requests.length, 1);
			const file = realpathSync(wire.state.sessionFile);
			assert(inside(realpathSync(agent), file));
			write(current, JSON.stringify({ file, id: wire.id, hash: hash(file) }));
		} else {
			assert.equal(wire.id, json(current).id);
			assert.equal(realpathSync(wire.state.sessionFile), json(current).file);
			assert.equal(fixture.requests.length, 0);
		}
		assert.equal(textOf(wire.messages.at(-1)), "ok");
	} finally {
		wire?.close();
		try { await server?.stop(); }
		finally { await fixture.close(); }
	}
}

async function run(mode, executable, root) {
	if (mode === "seed") {
		assert.deepEqual(readdirSync(temp), []);
		mkdirSync(cwd);
		for (const base of [join(legacy[0], "agent"), legacy[1]]) {
			write(join(base, "settings.json"), JSON.stringify({ reviewPreference: "preserved" }));
			write(join(base, "auth.json"), JSON.stringify({ fixture: { type: "api_key", key: "fake-upgrade-fixture" } }));
			write(join(base, "sessions", "old.jsonl"), '{"type":"session","id":"legacy-upgrade-marker"}\n');
		}
		write(join(data, "uploads", "upgrade", "attachment.txt"), "upgrade-attachment-marker");
		write(join(data, "desktop-client-id"), "upgrade");
		write(before, JSON.stringify(inventory()));
		assert(!existsSync(agent));
	}
	assert.deepEqual(inventory(), json(before));
	clientStore(mode, executable, root);
	if (mode === "verify" || mode === "resume") await openPi(mode, executable, root);
	assert.equal(readFileSync(join(data, "desktop-client-id"), "utf8"), "upgrade");
	assert.equal(readFileSync(join(data, "uploads", "upgrade", "attachment.txt"), "utf8"), "upgrade-attachment-marker");
	assert.deepEqual(inventory(), json(before), "The legacy profile and workbench session files must remain byte-identical");
	if (mode === "rollback") {
		const pi = json(current);
		assert(inside(realpathSync(agent), pi.file));
		assert.equal(hash(pi.file), pi.hash, "Opening the previous app must leave the Pi session intact");
	}
	console.log("PASS packaged", mode, json(join(root, "package.json")).version);
}

try {
	if (phase) await run(phase, paths[0], paths[1]);
	else {
		await run("seed", paths[0], paths[1]);
		await run("verify", paths[2], paths[3]);
		await run("rollback", paths[0], paths[1]);
		await run("resume", paths[2], paths[3]);
	}
} finally {
	if (!phase) rmSync(temp, { recursive: true, force: true, maxRetries: 8 });
}
