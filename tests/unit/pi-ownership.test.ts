import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { acquireSessionOwnership } from "../../server/pi/ownership.js";

function withRecord(pid: number, check: (open: () => ReturnType<typeof acquireSessionOwnership>) => void) {
	const dir = mkdtempSync(join(tmpdir(), "pi-owner-"));
	const id = randomUUID();
	try {
		mkdirSync(join(dir, "ownership"));
		writeFileSync(join(dir, "ownership", createHash("sha256").update(id).digest("hex") + ".owner"), JSON.stringify({ pid }));
		check(() => acquireSessionOwnership(dir, id));
	} finally { rmSync(dir, { recursive: true, force: true }); }
}

it("does not take a session with a live owner or invalid ownership record", () => {
	withRecord(process.pid, open => expect(open).toThrow(/still running/));
	withRecord(0, open => expect(open).toThrow(/Invalid Pi ownership record/));
});

it.runIf(process.platform === "linux")("distinguishes a stopped owner from a terminated, unreaped owner", async () => {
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
		child.kill("SIGKILL");
		waitState("Z");
		expect(process.kill(pid, 0)).toBe(true);
		withRecord(pid, open => open().release());
	} finally {
		child.kill("SIGKILL");
		await exit;
	}
});
