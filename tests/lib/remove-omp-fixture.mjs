// Only called with homes owned by a single disposable test. The OMP daemon
// keeps its cwd open on Windows and can outlive the last RPC/TUI process.
import { execFileSync } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { join, relative, isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { ompTarget } from "../../runtime/ensure-omp.mjs";
import lock from "../../runtime/omp-runtime.lock.json" with { type: "json" };

export function cachedOmp(cache) {
	return join(cache, lock.tag, ompTarget(), process.platform === "win32" ? "omp.exe" : "omp");
}

async function stopFixtureDaemon(dir, executable) {
	let token;
	try { token = (await readFile(join(dir, "token"), "utf8")).trim(); }
	catch (error) { if (error.code === "ENOENT") return; throw error; }
	// v19.5.1 crates/natives/src/ipc/endpoint.rs uses xxh64(seed=0) for the
	// named pipe. Use the locked executable's Bun runtime for the same hash.
	const hash = execFileSync(executable, ["-e", "console.log(Bun.hash.xxHash64(process.argv[1]).toString(16).padStart(16,'0'))", dir.toLowerCase()], {
		env: { SystemRoot: process.env.SystemRoot, BUN_BE_BUN: "1" }, encoding: "utf8", timeout: 5000,
	}).trim();
	if (!/^[0-9a-f]{16}$/.test(hash)) throw Error("Cannot resolve fixture daemon pipe");
	const socket = createConnection("\\\\.\\pipe\\omp-daemon-" + hash);
	socket.setTimeout(5000, () => socket.destroy(Error("Fixture daemon did not close")));
	const lines = createInterface({ input: socket });
	try {
		socket.once("connect", () => socket.write(JSON.stringify({ v: 1, token, client: { pid: process.pid, build: lock.version, exe: [] } }) + "\n"));
		for await (const line of lines) {
			const reply = JSON.parse(line);
			if (reply.v === 1 && Number.isInteger(reply.daemon?.pid)) {
				socket.write('{"id":"cleanup","op":"shutdown"}\n');
			} else if (reply.id === "cleanup" && reply.ok) {
				return;
			} else if (["Daemon is restarting", "Daemon is shutting down"].includes(reply.error)) {
				return;
			} else {
				throw Error("Fixture daemon rejected the cleanup request");
			}
		}
	} catch (error) {
		if (!["ENOENT", "ECONNREFUSED", "ECONNRESET"].includes(error.code)) throw error;
	} finally { lines.close(); socket.destroy(); }
}

export async function removeOmpFixture(root, homes, executable) {
	const daemons = process.platform === "win32" ? homes : [];
	for (const home of daemons) {
		const rel = relative(root, home);
		if (rel.startsWith("..") || isAbsolute(rel)) throw Error("OMP home is outside the test fixture");
	}
	// fs.rm's built-in recursive retries apply at each directory level. Retry
	// the whole tree with one deadline while the acknowledged daemon exits.
	const deadline = Date.now() + 15000;
	while (true) {
		// A daemon can publish its token after the harness has closed and
		// the first probe has missed it. Recheck on every busy-directory retry.
		for (const home of daemons) await stopFixtureDaemon(join(home, ".omp", "run", "daemon"), executable);
		try { await rm(root, { recursive: true, force: true }); return; }
		catch (error) {
			if (!["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code) || Date.now() >= deadline) throw error;
			await sleep(250);
		}
	}
}
