import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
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
