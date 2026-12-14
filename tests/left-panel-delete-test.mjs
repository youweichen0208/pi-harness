// Delete active and inactive OMP histories. Forgetting a project only
// changes recents and cannot remove its transcript or workspace files.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedHistory } from "./lib/omp-history-fixture.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { connectWorkbench } from "./lib/omp-workbench.mjs";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "omp-project-list-")));
const clientId = "history-delete", cwd = join(root, "project"), other = join(root, "other");
mkdirSync(cwd);
mkdirSync(other);
const unrelated = join(cwd, "a.txt");
writeFileSync(unrelated, "keep me");
const { env, chats } = seedHistory(root, clientId, [cwd, cwd, other].map((dir, index) => ({
	cwd: dir, messages: [{ role: "user", content: "history-" + index, timestamp: Date.now() }],
})));
const [first, second, foreign] = chats.map(chat => chat.file);
let wire, server;
async function restart() {
	wire?.close();
	await server?.stop();
	server = await startIsolatedHarness({ env: { ...env, PI_WEB_CWD: cwd } });
	wire = await connectWorkbench(server.port, { clientId });
	await wire.ready("fixture");
}
async function response(msg, type, matches = () => true) {
	const after = wire.events.length;
	wire.send(msg);
	return wire.wait(() => wire.events.slice(after).find(e => e.type === type && matches(e)), type);
}
try {
	await restart();
	const sessions = await response({ type: "list_sessions" }, "sessions");
	assert.deepEqual(sessions.sessions.map(s => s.path).sort(), [first, second].sort());
	wire.send({ type: "switch_session", path: second });
	await wire.wait(() => wire.state.sessionFile === second && wire.state.omp.ready, "second history loaded");
	for (const path of [unrelated, foreign]) {
		const notice = await response({ type: "delete_session", path }, "notice", e => e.level === "error");
		assert.match(notice.text, /Unknown conversation/);
		assert(existsSync(path));
	}
	for (const path of [second, first]) {
		const remaining = await response({ type: "delete_session", path }, "sessions", e => !e.sessions.some(s => s.path === path));
		assert(!existsSync(path));
		assert.notEqual(wire.state.sessionFile, path);
		assert.deepEqual(remaining.sessions.map(s => s.path), path === second ? [first] : []);
	}
	const visible = e => e.projects.some(p => p.path === other);
	assert(visible(await response({ type: "list_projects" }, "projects")));
	await response({ type: "remove_project", path: other }, "projects", e => !visible(e));
	await restart();
	assert(!visible(await response({ type: "list_projects" }, "projects")));
	assert(existsSync(other) && existsSync(foreign) && existsSync(unrelated));
	console.log("PASS owner-scoped history deletion and persisted removal from recents");
} finally {
	wire?.close();
	await server?.stop();
	rmSync(root, { force: true, recursive: true, maxRetries: 5 });
}
