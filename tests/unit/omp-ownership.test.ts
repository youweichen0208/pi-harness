import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { acquireSessionOwnership } from "../../server/omp/ownership.js";
import { OmpSessionRegistry } from "../../server/omp/registry.js";

function withRecord(pid: number, check: (open: () => ReturnType<typeof acquireSessionOwnership>) => void) {
	const dir = mkdtempSync(join(tmpdir(), "omp-owner-"));
	const id = randomUUID();
	try {
		mkdirSync(join(dir, "ownership"));
		writeFileSync(join(dir, "ownership", id + ".owner"), JSON.stringify({ pid }));
		check(() => acquireSessionOwnership(dir, id));
	} finally { rmSync(dir, { recursive: true, force: true }); }
}

it("does not take a session with a live owner or invalid ownership record", () => {
	withRecord(process.pid, open => expect(open).toThrow(/still running/));
	withRecord(0, open => expect(open).toThrow(/Invalid OMP ownership record/));
});

it.runIf(process.platform === "linux")("distinguishes a stopped owner from a terminated, unreaped owner", async () => {
	const dir = mkdtempSync(join(tmpdir(), "omp-quota-"));
	const registry = new OmpSessionRegistry(dir);
	const db = new DatabaseSync(join(dir, "sessions.sqlite"));
	const bind = () => registry.bind({
		id: randomUUID(), workspace: dir, owner: "test", entry: "chat", sessionDir: dir, profile: dir, version: "test",
	});
	const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
	const exit = once(child, "exit");
	const pid = child.pid!;
	// Keep this tick synchronous so libuv cannot reap the child before the check.
	const waitState = (state: string) => {
		const until = Date.now() + 2500;
		const signal = new Int32Array(new SharedArrayBuffer(4));
		do {
			if (readFileSync(`/proc/${pid}/status`, "utf8").match(/^State:\s+(\w)/m)?.[1] === state) return;
			Atomics.wait(signal, 0, 0, 5);
		} while (Date.now() < until);
		throw Error("Did not reach process state " + state);
	};
	try {
		child.kill("SIGSTOP");
		waitState("T");
		withRecord(pid, open => expect(open).toThrow(/still running/));
		for (let n = 0; n < 8; n++) bind();
		// Model the rows left by a crashed host that had eight sessions open.
		db.prepare("UPDATE sessions SET hostPid = ?, pid = ?, phase = 'rpc'").run(pid, pid);
		expect(bind).toThrow(/quota/);
		child.kill("SIGKILL");
		waitState("Z");
		expect(process.kill(pid, 0)).toBe(true);
		withRecord(pid, open => open().release());
		bind();
		expect(db.prepare("SELECT count(*) AS count FROM sessions WHERE phase = 'interrupted' AND pid IS NULL AND hostPid IS NULL").get()?.count).toBe(8);
	} finally {
		child.kill("SIGKILL");
		await exit;
		db.close();
		registry.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
