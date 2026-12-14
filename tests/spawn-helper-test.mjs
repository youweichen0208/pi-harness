// Exercise the macOS npm-tarball mode loss in a disposable installation.
// Never chmod the dependency used by another checkout, test or running terminal.
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/omp-profile.mjs";
import { connectWorkbench } from "./lib/omp-workbench.mjs";

test("macOS terminal repairs its own copied spawn-helper and starts a working PTY", { skip: process.platform !== "darwin" }, async () => {
	const root = mkdtempSync(join(tmpdir(), "pty-helper-"));
	let server, wire;
	try {
		const app = join(root, "app"), cwd = join(root, "project");
		const pty = join(app, "node_modules", "node-pty");
		mkdirSync(cwd);
		cpSync("dist/server", join(app, "dist", "server"), { recursive: true });
		cpSync("package.json", join(app, "package.json"));
		symlinkSync(resolve("runtime"), join(app, "runtime"), "dir");
		// Resolve all other imports through the original dependency tree.
		symlinkSync(resolve("node_modules"), join(root, "node_modules"), "dir");
		cpSync("node_modules/node-pty", pty, { recursive: true, dereference: true });
		const helpers = ["build/Release", "prebuilds/darwin-" + process.arch]
			.map(dir => join(pty, dir, "spawn-helper")).filter(existsSync);
		assert(helpers.length > 0);
		for (const helper of helpers) {
			chmodSync(helper, 0o644);
			assert.equal(statSync(helper).mode & 0o111, 0);
		}
		server = await startIsolatedHarness({ args: [join(app, "dist/server/index.js")],
			env: { ...profileEnv(join(root, "data")), PI_WEB_CWD: cwd } });
		wire = await connectWorkbench(server.port);
		await wire.ready("unused");
		const workspaceId = wire.state.workspaceId, terminalId = "repair-pty";
		wire.send({ type: "terminal_create", workspaceId, terminalId, cwd, cols: 80, rows: 20 });
		await wire.wait(() => wire.events.some(e => e.type === "terminal_list" && e.terminals.some(t => t.id === terminalId)), "terminal list");
		wire.send({ type: "terminal_input", workspaceId, terminalId, data: "printf 'REPAIRED_%s\\n' OK\r" });
		await wire.wait(() => wire.events.filter(e => e.type === "terminal_output" && e.terminalId === terminalId)
			.map(e => e.data).join("").includes("REPAIRED_OK"), "command output");
		for (const helper of helpers) assert(statSync(helper).mode & 0o111);
	} finally {
		wire?.close();
		await server?.stop();
		rmSync(root, { recursive: true, force: true, maxRetries: 10 });
	}
});
