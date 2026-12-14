// A disconnected client's runtime can be released. Its workspace and current
// conversation must survive, and a second tab must remain connected throughout.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { connectWorkbench } from "./lib/omp-workbench.mjs";
import { profileEnv } from "./lib/omp-profile.mjs";
import { cachedOmp, removeOmpFixture } from "./lib/remove-omp-fixture.mjs";

const root = await mkdtemp(join(tmpdir(), "pi-evict-"));
const data = join(root, "data"), cwd = join(root, "ws"), other = join(root, "other");
const home = join(root, "home");
const closing = join(root, "closing"), released = join(root, "release");
const clients = new Set();
let harness;

async function status() {
	const path = process.platform === "win32" ? "\\\\.\\pipe\\pi-harness-" + harness.port : join(data, "pi-harness.sock");
	const socket = createConnection(path);
	socket.setTimeout(3000, () => socket.destroy(Error("Control request timed out")));
	try {
		socket.write('{"cmd":"status"}\n');
		let text = "";
		for await (const chunk of socket) {
			text += chunk;
			if (text.includes("\n")) {
				const value = JSON.parse(text);
				assert.equal(value.pid, harness.child.pid);
				return value;
			}
		}
		throw Error("Control channel closed before status");
	} finally { socket.destroy(); }
}

async function connect(clientId, beforeReady) {
	const wire = await connectWorkbench(harness.port, { clientId, check() {
		if (wire.state?.errorMessage) throw Error("Rebinding OMP: " + wire.state.errorMessage);
	} });
	clients.add(wire);
	await beforeReady?.(wire);
	await wire.ready("unused");
	assert.equal(wire.state.clientId, clientId);
	return wire;
}

try {
	await Promise.all([mkdir(cwd), mkdir(other)]);
	const profile = profileEnv(data, { home });
	// Pause the old RPC inside OMP's shutdown hook so removal from the
	// client map cannot accidentally be mistaken for release of ownership.
	const extensions = join(home, ".omp", "agent", "extensions");
	await mkdir(extensions);
	await writeFile(join(extensions, "hold.ts"), `import { existsSync, writeFileSync, realpathSync } from "node:fs";
		export default function(pi) {
			if (realpathSync(".") !== realpathSync(${JSON.stringify(other)})) return;
			pi.on("session_shutdown", async () => {
				if (existsSync(${JSON.stringify(released)})) return;
				writeFileSync(${JSON.stringify(closing)}, "draining");
				const deadline = Date.now() + 8000;
				while (Date.now() < deadline && !existsSync(${JSON.stringify(released)})) await new Promise(r => setTimeout(r, 25));
				writeFileSync(${JSON.stringify(closing)}, existsSync(${JSON.stringify(released)}) ? "released" : "expired");
			});
		}`);
	harness = await startIsolatedHarness({ env: {
		...profile, PI_WEB_CWD: cwd, PI_WEB_CLIENT_IDLE_MINUTES: "0.03",
	} });
	const leaveId = randomUUID();
	const [stay, leave] = await Promise.all([connect(randomUUID()), connect(leaveId)]);
	assert.equal((await status()).clientSessions, 2);
	// Start the idle clock after binding. An opening OMP session is busy.
	assert.equal(await leave.selectWorkspace(other), other);
	assert.equal((await status()).activeConversations, 0);
	const conversationId = leave.id;
	leave.close();
	const deadline = Date.now() + 12000;
	while (Date.now() < deadline && (await status()).clientSessions !== 1) await delay(100);
	const after = await status();
	assert.equal(after.clientSessions, 1, "only the disconnected client should be evicted");
	assert.equal(after.connectedClients, 1);
	assert.equal(stay.state.cwd, cwd);
	while (Date.now() < deadline && !(await readFile(closing, "utf8").catch(() => ""))) await delay(25);
	assert.equal(await readFile(closing, "utf8"), "draining");
	const back = await connect(leaveId, async wire => {
		try {
			// A workspace listing does not require an OMP binding. The reply
			// proves the server already received this socket's hello.
			await wire.request({ type: "list_project_workspaces" }, e => e.type === "project_workspaces");
			const during = await status();
			assert.equal(during.connectedClients, 2);
			assert.equal(during.clientSessions, 1, "must wait for the old OMP process to release ownership");
			assert(!wire.events.some(e => e.type === "ready"));
		} finally { await writeFile(released, "release"); }
	});
	assert.equal(await readFile(closing, "utf8"), "released");
	assert.equal((await status()).clientSessions, 2);
	assert.equal(back.state.cwd, other);
	assert.equal(back.id, conversationId);
	assert.equal(back.state.sessionId, leave.state.sessionId);
	console.log("PASS detached idle client released, attached tab retained, workspace and conversation restored across a delayed shutdown");
} finally {
	for (const wire of clients) wire.close();
	await harness?.stop();
	await removeOmpFixture(root, [home], cachedOmp(process.env.HARNESS_TEST_OMP_CACHE ?? join(tmpdir(), "pi-harness-test-omp")));
}
