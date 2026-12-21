import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";

export const overlap = (x, y) => Math.max(x.start, y.start) < Math.min(x.end, y.end);
function fail(code = "INVALID") { throw Object.assign(new Error(code), { code }); }
const string = x => typeof x === "string" && x.trim().length > 0;
const tick = 15 * 60000;
function view(timeZone) {
	if (!string(timeZone)) fail();
	let intl;
	try {
		intl = new Intl.DateTimeFormat("en-US", { timeZone, year:"numeric", month:"2-digit", day:"2-digit",
			hour:"2-digit", minute:"2-digit", hourCycle:"h23" });
	} catch { fail(); }
	return utc => {
		const values = Object.fromEntries(intl.formatToParts(utc).map(p => [p.type,p.value]));
		return values.year+"-"+values.month+"-"+values.day+"T"+values.hour+":"+values.minute;
	};
}
function clock(value) {
	if (typeof value !== "string" || !/^[0-2][0-9]:(00|15|30|45)$/.test(value)) fail();
	const n = Number(value.slice(0,2))*4 + Number(value.slice(3))/15;
	if (n > 96) fail();
	return n;
}
function compile(staff) {
	const rules = new Map();
	if (!Array.isArray(staff)) fail();
	for (const agent of staff) {
		if (!agent || !string(agent.id) || rules.has(agent.id)) fail();
		const wall = view(agent.zone), byDate = new Map();
		for (const name of ["weekly","exceptions"]) {
			const spec = agent[name];
			if (name === "exceptions" && spec === undefined) continue;
			if (!spec || typeof spec !== "object" || Array.isArray(spec)) fail();
			for (const key of Object.keys(spec)) {
				if (name === "weekly") {
					if (!"1234567".split("").includes(key)) fail();
				} else {
					const date = new Date(key);
					if (!(date.getUTCFullYear() >= 2000 && date.getUTCFullYear() <= 2035 && date.toISOString().startsWith(key+"T"))) fail();
				}
				const mask = new Uint8Array(96);
				if (!Array.isArray(spec[key])) fail();
				for (const range of spec[key]) {
					if (!Array.isArray(range) || range.length !== 2) fail();
					const [l,r] = range.map(clock);
					if (r <= l) fail();
					mask.fill(1,l,r);
				}
				byDate.set(key,mask);
			}
		}
		// Cache only staff rules. Conflict checks still query the live database.
		const availability = new Map();
		rules.set(agent.id, utc => {
			if (availability.has(utc)) return availability.get(utc);
			const [calendar,hm] = wall(utc).split("T");
			const day = String(1+(new Date(calendar).getUTCDay()+6)%7);
			const available = !!(byDate.get(calendar) ?? byDate.get(day))?.[clock(hm)];
			if (availability.size >= 2*14*96) availability.delete(availability.keys().next().value);
			availability.set(utc, available);
			return available;
		});
	}
	return rules;
}
function instant(t) {
	if (!Number.isSafeInteger(t) || t % tick || t < 946684800000 || t >= 2082758400000) fail();
}
function minutes(length) {
	if (!Number.isInteger(length) || length < 15 || length > 240 || length % 15) fail();
	return length * 60000;
}
export function openCalendar({ directory, staff }) {
	const hours = compile(staff);
	mkdirSync(directory, { recursive: true });
	const sql = new DatabaseSync(resolve(directory,"meetings.db"));
	sql.exec("CREATE TABLE IF NOT EXISTS meetings (id TEXT PRIMARY KEY, token TEXT UNIQUE, spec TEXT, staffId TEXT, customer TEXT, start INT, end INT, status TEXT)");
	const select = "SELECT id,staffId,customer,start,end,status FROM meetings WHERE id=?";
	function get(id) {
		const row = sql.prepare(select).get(id);
		if (!row) fail("NOT_FOUND");
		return { ...row };
	}
	const conflicts = sql.prepare("SELECT 1 FROM meetings WHERE status='confirmed' AND (staffId=? OR customer=?) AND id<>? AND start<? AND end>? LIMIT 1");
	function rule(id) {
		if (!string(id)) fail();
		if (!hours.has(id)) fail("NOT_FOUND");
		return hours.get(id);
	}
	function reserve(id, agent, start, end, customer) {
		const accepts = rule(agent);
		for (let at=start; at<end; at+=tick) if (!accepts(at)) fail("CONFLICT");
		if (conflicts.get(agent,customer,id,end,start)) fail("CONFLICT");
	}
	return {
		get,
		book({ staffId,customer,start,duration,key }) {
			instant(start);
			if (!string(customer) || !string(key)) fail();
			const end = start+minutes(duration);
			const prior = sql.prepare("SELECT id,spec FROM meetings WHERE token=?").get(key);
			const spec = JSON.stringify({ staffId, customer, start, duration });
			if (prior) {
				if (prior.spec !== spec) fail("CONFLICT");
				return get(prior.id);
			}
			const id = randomUUID();
			reserve(id,staffId,start,end,customer);
			sql.prepare("INSERT INTO meetings VALUES (?,?,?,?,?,?,?,'confirmed')").run(id,key,spec,staffId,customer,start,end);
			return get(id);
		},
		move(id,{ staffId, start, duration }) {
			const old = get(id);
			instant(start);
			const end = start+minutes(duration);
			if (old.status !== "confirmed") fail("CONFLICT");
			reserve(id,staffId,start,end,old.customer);
			sql.prepare("UPDATE meetings SET start=?,end=?,staffId=? WHERE id=?").run(start,end,staffId,id);
			return get(id);
		},
		cancel(id) {
			get(id);
			sql.prepare("UPDATE meetings SET status='cancelled' WHERE id=?").run(id);
			return get(id);
		},
		slots({ staffId, from, to, duration, zone }) {
			instant(from); instant(to);
			if (to <= from || to-from > 1344*tick) fail();
			const format = view(zone), available = rule(staffId), length = minutes(duration);
			const result = [];
			let consecutive = 0;
			for (let at=from; at<to; at+=tick) {
				const end = at+tick;
				consecutive = available(at) && !conflicts.get(staffId,null,"",end,at) ? consecutive+tick : 0;
				if (consecutive >= length) result.push({ start:end-length, end, local:format(end-length) });
			}
			return result;
		},
		close: () => sql.close(),
	};
}
