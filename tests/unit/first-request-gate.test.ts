import { expect, test } from "vitest";
import { FirstRequestGate } from "../../server/pi/first-request-gate.js";

test("an armed check runs before the first request only", async () => {
	const gate = new FirstRequestGate();
	let runs = 0;
	await gate.pass();
	gate.arm(async () => { runs++; });
	await gate.pass();
	await gate.pass();
	expect(runs).toBe(1);
});

test("a failed check aborts one request and is never retried with its stale handoff", async () => {
	const gate = new FirstRequestGate();
	let runs = 0;
	gate.arm(async () => { runs++; throw Error("Invalid Pi plan handoff"); });
	await expect(gate.pass()).rejects.toThrow("Invalid Pi plan handoff");
	await gate.pass();
	expect(runs).toBe(1);
});

test("disarming drops a check that never saw a request", async () => {
	const gate = new FirstRequestGate();
	let runs = 0;
	gate.arm(async () => { runs++; });
	gate.disarm();
	await gate.pass();
	expect(runs).toBe(0);
});
