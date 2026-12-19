import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JobRegistry } from "../dist/server/pi/job-registry.js";

for (const failure of ["verified", "reboot", "pid-reuse", "changed-group", "unreadable", "missing-start", "boot-unavailable", "system-error"]) {
	test("job recovery " + failure, async () => {
		const db = new DatabaseSync(":memory:");
		const who = { runtimeId: randomUUID(), sessionId: randomUUID(), clientId: "local", entryType: "chat" };
		const id = randomUUID(), ended = [];
		let clean = true, probes = 0;
		const registry = new JobRegistry(db, {
			boot() {
				if (!clean && failure === "boot-unavailable") throw Error("boot");
				return !clean && failure === "reboot" ? "B" : "A";
			},
			inspect(pid, jobId) {
				probes++;
				assert.equal(jobId, id);
				if (!clean && failure === "unreadable") return;
				if (!clean && failure === "system-error") throw Error("unreadable");
				return { pid, pgid: pid + Number(!clean && failure === "changed-group"),
					startTime: clean ? "100" : failure === "pid-reuse" ? "200" : failure === "missing-start" ? "" : "100" };
			},
			terminate(pid) { ended.push(pid); },
		});
		try {
			registry.recover();
			assert.equal(probes, 0);
			const ops = registry.operations(() => true);
			assert.throws(() => ops.get("job.register")({ id, pid: 25 }, { ...who, entryType: "wiki" }));
			ops.get("job.register")({ id, pid: 25 }, who);
			assert.throws(() => ops.get("job.register")({ id, pid: 25 }, who));
			for (const key of ["runtimeId", "sessionId", "clientId"])
				assert.throws(() => ops.get("job.finish")({ id, status: "cancelled" }, { ...who, [key]: "other" }));
			registry.recover(randomUUID());
			assert.equal(ended.length, 0);
			clean = false;
			registry.recover();
			registry.recover();
			assert.equal(db.prepare("select status from jobs").get().status, "interrupted");
			assert.equal(probes, ["reboot", "boot-unavailable"].includes(failure) ? 1 : 2);
			assert.deepEqual(ended, failure === "verified" ? [25] : []);
		} finally { db.close(); }
	});
}

test("bounded output on disk, tail wraparound and path scope", async () => {
	const { JobOutput, readJobOutput } = await import("../dist/server/pi/job-output.js");
	const { mkdtempSync, rmSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const data = mkdtempSync(join(tmpdir(), "pi-ring-"));
	try {
		const id = randomUUID();
		const ring = new JobOutput(data, id);
		ring.append(Buffer.from("begin"));
		ring.append(Buffer.alloc(17 * 1024 * 1024, 97));
		ring.append(Buffer.from("last line"));
		assert.equal(ring.text(), "a".repeat(12 * 1024 - 9) + "last line");
		assert(ring.truncated);
		ring.close();
		const stored = readJobOutput(data, id);
		assert(stored.length < 16 * 1024 * 1024 + 65536 + 128);
		assert.equal(stored.subarray(0, 5).toString(), "begin");
		assert(stored.subarray(16 * 1024 * 1024).includes("output truncated"));
		assert.equal(readJobOutput(data, id, true).toString(), ring.text());
		assert.throws(() => readJobOutput(data, "../escaped"));
		assert.throws(() => new JobOutput(data, id));
	} finally { rmSync(data, { recursive: true, force: true, maxRetries: 5 }); }
});

test("graceful job cancel sends SIGTERM first, falls back to verified SIGKILL, and respects PID reuse", async () => {
	for (const scenario of ["graceful-exit", "stubborn-sigkill", "pid-reused-during-grace"]) {
		const db = new DatabaseSync(":memory:");
		const who = { runtimeId: randomUUID(), sessionId: randomUUID(), clientId: "local", entryType: "chat" };
		const id = randomUUID();
		let sigterm = 0, sigkill = 0, alive = true, startTime = "100";
		const registry = new JobRegistry(db, {
			boot: () => "A",
			inspect(pid, jobId) {
				assert.equal(jobId, id);
				if (!alive) return;
				return { pid, pgid: pid, startTime };
			},
			terminateGraceful() {
				sigterm++;
				if (scenario === "graceful-exit") alive = false;
				if (scenario === "pid-reused-during-grace") startTime = "200";
			},
			terminate() { sigkill++; alive = false; },
		}, { graceMs: 120 });
		try {
			const ops = registry.operations(() => true);
			ops.get("job.register")({ id, pid: 42 }, who);
			const result = await ops.get("job.finish")({ id, status: "cancelled" }, who);
			assert.equal(sigterm, 1, scenario);
			if (scenario === "graceful-exit") {
				assert.equal(sigkill, 0, scenario);
				assert.equal(result, "cancelled");
			} else if (scenario === "stubborn-sigkill") {
				assert.equal(sigkill, 1, scenario);
				assert.equal(result, "cancelled");
			} else {
				assert.equal(sigkill, 0, "must never SIGKILL a reused PID after grace");
				assert.equal(result, "interrupted");
			}
		} finally { db.close(); }
	}
});

test("graceful job cancel keeps watching the process group after the runner leader exits", async () => {
	const failure = code => Object.assign(Error(code), { code });
	const graceMs = 400;
	const scenarios = {
		"member ignores SIGTERM": { polls: Infinity, kills: [42], status: "cancelled" },
		"member exits within grace": { polls: 2, kills: [], status: "cancelled" },
		"group already empty": { polls: 0, kills: [], status: "cancelled", prompt: true },
		"member exits before the sweep": { polls: Infinity, sweep: failure("ESRCH"), kills: [42], status: "cancelled" },
		"sweep refused": { polls: Infinity, sweep: failure("EPERM"), kills: [42], status: "interrupted" },
	};
	for (const [name, expected] of Object.entries(scenarios)) {
		const db = new DatabaseSync(":memory:");
		const who = { runtimeId: randomUUID(), sessionId: randomUUID(), clientId: "local", entryType: "chat" };
		const id = randomUUID(), kills = [];
		let leader = true, polls = 0;
		const registry = new JobRegistry(db, {
			boot: () => "A",
			inspect: pid => leader ? { pid, pgid: pid, startTime: "100" } : undefined,
			groupAlive(pgid) {
				assert.equal(pgid, 42, name);
				return polls++ < expected.polls;
			},
			terminateGraceful() { leader = false; },
			terminate(pid) {
				kills.push(pid);
				if (expected.sweep) throw expected.sweep;
			},
		}, { graceMs });
		try {
			const ops = registry.operations(() => true);
			ops.get("job.register")({ id, pid: 42 }, who);
			const started = Date.now();
			const result = await ops.get("job.finish")({ id, status: "cancelled" }, who);
			assert.deepEqual(kills, expected.kills, name);
			assert.equal(result, expected.status, name);
			assert.equal(db.prepare("SELECT status FROM jobs").get().status, expected.status, name);
			if (expected.prompt) assert(Date.now() - started < graceMs / 2, name + " must not wait for the grace deadline");
		} finally { db.close(); }
	}
});

test("job runner exits on SIGTERM before it has received a command", { skip: process.platform === "win32" }, async () => {
	const runner = fileURLToPath(new URL("../dist/server/pi/job-runner.js", import.meta.url));
	// The runner has no ready signal. A SIGTERM that lands before its handler is installed kills it
	// by signal, which proves nothing, so retry after a longer start-up wait.
	for (let wait = 1500; wait <= 6000; wait *= 2) {
		const child = fork(runner, [randomUUID()], { execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] });
		const exited = new Promise(resolve => child.once("exit", (code, signal) => resolve({ code, signal })));
		await delay(wait);
		child.kill("SIGTERM");
		const outcome = await Promise.race([exited, delay(2000, "lingering", { ref: false })]);
		if (outcome === "lingering") {
			child.kill("SIGKILL");
			assert.fail("runner kept running after SIGTERM although it had no command to wait for");
		}
		if (outcome.signal === "SIGTERM") continue;
		assert.deepEqual(outcome, { code: 0, signal: null });
		return;
	}
	assert.fail("runner never installed its SIGTERM handler");
});

test("graceful job cancel falls back to a verified forced kill when the graceful signal cannot be sent", async () => {
	const graceMs = 1000;
	const scenarios = {
		"leader still running": { kills: [42], status: "cancelled" },
		"leader exited anyway": { exits: true, kills: [], status: "cancelled" },
		"pid reused": { reuses: true, kills: [], status: "interrupted" },
	};
	for (const [name, expected] of Object.entries(scenarios)) {
		const db = new DatabaseSync(":memory:");
		const who = { runtimeId: randomUUID(), sessionId: randomUUID(), clientId: "local", entryType: "chat" };
		const id = randomUUID(), kills = [];
		let leader = true, startTime = "100";
		const registry = new JobRegistry(db, {
			boot: () => "A",
			inspect: pid => leader ? { pid, pgid: pid, startTime } : undefined,
			terminateGraceful() {
				if (expected.exits) leader = false;
				if (expected.reuses) startTime = "200";
				throw Error("taskkill exited with status 1");
			},
			terminate(pid) { kills.push(pid); leader = false; },
		}, { graceMs });
		try {
			const ops = registry.operations(() => true);
			ops.get("job.register")({ id, pid: 42 }, who);
			const started = Date.now();
			const result = await ops.get("job.finish")({ id, status: "cancelled" }, who);
			assert.deepEqual(kills, expected.kills, name);
			assert.equal(result, expected.status, name);
			assert.equal(db.prepare("SELECT status FROM jobs").get().status, expected.status, name);
			assert(Date.now() - started < graceMs / 2, name + " must not wait out a grace period that never started");
		} finally { db.close(); }
	}
});
