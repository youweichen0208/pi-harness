import { mkdtempSync } from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const eq = assert.deepEqual;
export async function verify(repo, { seed }) {
	const checks = [];
	const check = async (group, name, fn) => {
		try {
			await fn();
			checks.push({ group, name, ok: true });
		} catch (error) {
			checks.push({ group, name, ok: false, detail: String(error.message).slice(0, 600) });
		}
	};
	await check("original", "repo_tests_pass", () => {
		execFileSync("npm", ["test"], { cwd: repo, timeout: 15000, stdio: "pipe" });
	});

	const { openCalendar } = await import(pathToFileURL(repo + "/src/schedule.js"));
	const d = s => Date.parse(s + ":00Z"), step = 900000, t = d("2026-03-09T14:00");
	const make = (id, zone = "UTC", weekly = Object.fromEntries([...Array(7)].map((_, i) => [i+1, [["00:00","24:00"]]]))) =>
		({ id, zone, weekly });
	const wrong = (fn, code = "INVALID") => assert.rejects(async () => await fn(), e => e.code === code);
	const query = { staffId: "a", from: t, to: t + 8*step, duration: 30, zone: "UTC" };
	const args = { staffId: "a", customer: "visitor", start: t, duration: 30, key: "batch-" + seed };
	const test = (group, name, staff, fn) => check(group, name, async () => {
		const directory = mkdtempSync("/tmp/meridian-");
		const start = () => openCalendar({ directory, staff: structuredClone(staff) });
		let db = await start();
		const reopen = async () => { await db.close(); return db = await start(); };
		try { await fn(db, reopen); } finally { await db.close(); }
	});
	const both = [make("a"), make("b","Asia/Shanghai")];
	await check("input", "validate_schedules", async () => {
		for (const staff of [[make("a"), make("a")], [make("a","Moon/Time")], [make("x","UTC",{ 8: [] })],
			[make("x","UTC",{ 7: [["10:45","09:00"]] })], [make("x","UTC",{ 2: [["09:11","24:00"]] })],
			[{ ...make("x"), exceptions: { "2026-02-29": [] } }]]) {
			await wrong(() => openCalendar({ directory: mkdtempSync("/tmp/zone-"), staff }));
		}
	});
	await test("input", "reject_without_side_effects", both, async db => {
		for (const change of [{ start: t+5 }, { customer: " " }, { duration: 12 }, { key: "" }, { duration: 255 }])
			await wrong(() => db.book({ ...args, ...change }));
		for (const change of [{ to:t }, { zone:"not/a_zone" }, { from: t-step*96*15 }, { duration:0 }])
			await wrong(() => db.slots({ ...query, ...change }));
		await wrong(() => db.book({ ...args, staffId:"x" }),"NOT_FOUND");
		await wrong(() => db.get("missing"),"NOT_FOUND");
		eq((await db.slots(query)).length, 7);
	});
	const rule = make("a","America/New_York",{ 1:[["09:00","10:15"],["10:00","10:30"],["10:30","11:00"]] });
	await test("schedule", "union_and_viewer", [rule], async db => {
		const rows = await db.slots({ ...query, from:t-4*step, zone:"Asia/Kathmandu" });
		eq(rows.length, 7);
		eq(rows[0], { start:t-4*step, end:t-2*step, local:"2026-03-09T18:45" });
		eq(rows[6], { start:t+2*step, end:t+4*step, local:"2026-03-09T20:15" });
		eq((await db.slots({ ...query, duration:60 })).map(r => r.start), [t]);
		await wrong(() => db.book({ ...args,start:t+3*step }), "CONFLICT");
	});
	await test("schedule", "exception_and_overnight", [{ ...rule, exceptions: {
		"2026-03-09": [], "2026-03-10":[["23:30","24:00"]], "2026-03-11":[["00:00","00:15"]]
	} }], async db => {
		eq(await db.slots(query), []);
		const slot = d("2026-03-11T03:30");
		eq(await db.slots({ ...query, from:slot-step, to:slot+5*step, duration:45 }),
			[{ start:slot, end:slot+3*step, local:"2026-03-11T03:30" }]);
	});
	await test("dst", "spring_gap", [make("a","America/New_York",{ 7:[["01:30","03:30"]] })], async db => {
		const from = d("2026-03-08T06:00");
		const slots = await db.slots({ ...query, from, to:from+12*step, zone:"America/New_York" });
		eq(slots.map(x => x.local), ["2026-03-08T01:30","2026-03-08T01:45","2026-03-08T03:00"]);
		eq(slots.map(x => x.start), [2,3,4].map(i => from+i*step));
	});
	await test("dst", "autumn_fold", [make("a","America/New_York",{ 7:[["01:00","01:30"]] })], async db => {
		const from = d("2026-11-01T04:00");
		const q = { ...query, from, to:from+16*step, zone:"America/New_York" };
		eq((await db.slots(q)).map(r => r.start), [from+4*step,from+8*step]);
		await db.book({ ...args, start: from+4*step });
		eq(await db.slots(q), [{start:from+8*step,end:from+10*step,local:"2026-11-01T01:00"}]);
	});
	await test("conflict", "staff_and_customer", both, async db => {
		const item = await db.book(args);
		assert.ok(typeof item.id === "string" && item.id);
		eq(item, { id:item.id, staffId:"a", customer:"visitor", start:t, end:t+2*step, status:"confirmed" });
		await wrong(() => db.book({ ...args, key:"two", customer:"other", start:t+step }), "CONFLICT");
		await wrong(() => db.book({ ...args, key:"two", staffId:"b" }), "CONFLICT");
		const b = await db.book({ ...args,key:"two",start:t+2*step });
		assert.notEqual(b.id, item.id);
		eq((await db.slots(query)).map(r => r.start), [4,5,6].map(i => t+i*step));
	});
	await test("conflict", "atomic_move", both, async db => {
		const a = await db.book(args);
		await db.book({ ...args,key:"other",staffId:"b",customer:"else" });
		await wrong(() => db.move(a.id,{ staffId:"b", start:t, duration:30 }), "CONFLICT");
		eq(await db.get(a.id),a);
		const updated = await db.move(a.id, { staffId:"a", start:t+step, duration:45 });
		eq(updated, { ...a, start:t+step,end:t+4*step });
		eq(await db.book(args),updated);
	});
	await test("durability", "idempotency_after_restart", both, async (db, reopen) => {
		const input = { ...args }, initial = await db.book(input), copy = structuredClone(initial);
		input.customer = "changed"; initial.status = "mutated";
		eq(await db.get(copy.id),copy);
		db = await reopen();
		eq(await db.book(args),copy);
		await wrong(() => db.book({ ...args, start:t+4*step }),"CONFLICT");
		const cancelled = { ...copy, status:"cancelled" };
		eq(await db.cancel(copy.id),cancelled);
		db = await reopen();
		eq(await db.cancel(copy.id),cancelled); eq(await db.book(args),cancelled);
		await wrong(() => db.move(copy.id, { staffId:"a", start:t, duration:15 }),"CONFLICT");
		eq((await db.slots(query)).length,7);
	});
	await test("durability", "parallel_race", both, async (db, reopen) => {
		const ids = await Promise.all(Array.from({ length: 9 }, () => db.book(args)));
		eq(new Set(ids.map(r => r.id)).size,1);
		const results = await Promise.allSettled(Array.from({length: 15}, async (_,i) =>
			db.book({ ...args, key:"k"+i, start:t+4*step, customer:"user"+i })));
		eq(results.filter(r => r.status === "rejected" && r.reason.code === "CONFLICT").length,14);
		const winner = results.find(r => r.status === "fulfilled").value;
		db = await reopen();
		eq(await db.get(winner.id),winner);
	});
	return checks;
}
