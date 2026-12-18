/** Bind test listeners directly; never release a probe and assume the port stays free. */
import { randomInt } from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { testEnv } from "./test-env.mjs";

// Windows reserves the default dynamic port range from 49152 upward; a random
// candidate there can fail with EACCES rather than EADDRINUSE on CI runners.
const nextTestPort = () => randomInt(20000, 48000);
function checkedPort(port) {
	if (!Number.isInteger(port) || port < 8900 || port > 65535) throw Error("Test ports must be integers from 8900 to 65535");
	return port;
}

/** Wait for the child to release its Pi profile before removing a test root. */
export async function stopFixtureServer(child) {
	if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
	const exited = new Promise(resolve => child.once("exit", resolve));
	child.kill("SIGTERM");
	const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
	try { await exited; } finally { clearTimeout(timer); }
}

/** A fixture model keeps the actual bound socket throughout the test. */
export async function listenIsolated(server, { nextPort = nextTestPort, attempts = 8 } = {}) {
	for (let attempt = 0; attempt < attempts; attempt++) {
		const port = checkedPort(nextPort());
		try {
			await new Promise((resolve, reject) => {
				const failed = error => { server.off("listening", ready); reject(error); };
				const ready = () => { server.off("error", failed); resolve(); };
				server.once("error", failed); server.once("listening", ready);
				server.listen(port, "127.0.0.1");
			});
			return port;
		} catch (error) {
			if (error.code !== "EADDRINUSE") throw error;
		}
	}
	throw Error(`No isolated test port available after ${attempts} bind attempts`);
}

/** Start the real harness on a high port. Only bind collisions are retried;
 * other startup failures remain failures. Ready requires this child's bind log
 * and PID, so an unrelated HTTP server is never mistaken for the fixture. */
export async function startIsolatedHarness({ env = {}, cwd, ipc = false, desktopClientId, embeddedBrowser = false, nextPort = nextTestPort, attempts = 8, timeoutMs = 20000, onOutput = () => {}, executable = process.execPath, args = ["dist/server/index.js"] } = {}) {
	for (let attempt = 0; attempt < attempts; attempt++) {
		const port = checkedPort(nextPort());
		const child = spawn(executable, args, {
			cwd,
			env: testEnv({ ...env, PORT: String(port), PI_WEB_HOST: "127.0.0.1",
				...(desktopClientId && { PI_WEB_DESKTOP_CLIENT_ID: desktopClientId, PI_EMBEDDED_BROWSER: embeddedBrowser ? "1" : "0" }) }),
			stdio: desktopClientId || ipc ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
		});
		let logs = "", closed = false, spawnError;
		const output = chunk => { logs = (logs + chunk).slice(-16000); onOutput(String(chunk)); };
		child.stdout.on("data", output); child.stderr.on("data", output);
		child.once("error", error => { spawnError = error; });
		const completion = new Promise(resolve => child.once("close", () => { closed = true; resolve(); }));
		const stop = async () => {
			if (closed) return;
			if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
			// The server's own shutdown escalates at 35 / 38 seconds. Allow the
			// host to dispose workers and reap its background process groups.
			const force = setTimeout(() => { if (!closed && child.pid) child.kill("SIGKILL"); }, 45000);
			try { await completion; } finally { clearTimeout(force); }
		};
		try {
			const deadline = Date.now() + timeoutMs;
			while (Date.now() < deadline) {
				if (spawnError) throw spawnError;
				if (closed) {
					if (/\bEADDRINUSE\b/.test(logs)) break;
					throw Error(`Test server exited (${child.exitCode ?? child.signalCode}):\n${logs}`);
				}
				if (logs.includes(`http://localhost:${port}`)) {
					try {
						const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
						const health = await response.json();
						if (health.pid !== child.pid) throw Error("Test server health belongs to a different process");
						if (!response.ok || health.ok !== true) throw Error("Test server is unhealthy");
						if (child.exitCode === null && child.signalCode === null) {
							return { child, port, stop, get logs() { return logs; } };
						}
					} catch (error) {
						if (error.message.startsWith("Test server ")) throw error;
					}
				}
				await sleep(25);
			}
			if (!closed || !/\bEADDRINUSE\b/.test(logs)) throw Error(`Test server readiness timed out:\n${logs}`);
		} catch (error) {
			await stop(); throw error;
		}
		await stop();
	}
	throw Error(`No isolated harness port available after ${attempts} bind attempts`);
}
