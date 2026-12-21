import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function overlap(a, b) {
	return a.start < b.end && b.start < a.end;
}
const step = 900000;
function requireThat(ok, code = "INVALID") {
	if (!ok) throw Object.assign(Error(code), { code });
}
function nonempty(value) { requireThat(typeof value === "string" && value.trim()); }
function formatter(zone) {
	nonempty(zone);
	try {
		return new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short", hourCycle: "h23" });
	} catch { requireThat(false); }
}
const local = (fmt, instant) => fmt.format(instant).replace(" ", "T");
function calendar(staff) {
	const result = new Map();
	requireThat(Array.isArray(staff));
	for (const person of staff) {
		requireThat(person && typeof person === "object");
		const { id, zone, weekly, exceptions = {} } = person;
		nonempty(id);
		requireThat(!result.has(id));
		for (const rules of [weekly, exceptions]) {
			requireThat(rules && typeof rules === "object" && !Array.isArray(rules));
			for (const [key, ranges] of Object.entries(rules)) {
				if (rules === weekly) requireThat(/^[1-7]$/.test(key));
				else requireThat(/^20(?:[0-2]\d|3[0-5])-\d\d-\d\d$/.test(key) && Number.isFinite(Date.parse(key)) &&
					new Date(key).toISOString().slice(0,10) === key);
				requireThat(Array.isArray(ranges));
				for (const pair of ranges) {
					requireThat(Array.isArray(pair) && pair.length === 2 && pair.every((v,i) =>
						typeof v === "string" && (/^(?:[01]\d|2[0-3]):(?:00|15|30|45)$/.test(v) || (i === 1 && v === "24:00"))));
					requireThat(pair[0] < pair[1]);
				}
			}
		}
		const fmt = formatter(zone);
		result.set(id, instant => {
			const [date, at] = local(fmt, instant).split("T");
			const ranges = exceptions[date] ?? weekly[new Date(date).getUTCDay() || 7] ?? [];
			return ranges.some(([from, to]) => at >= from && at < to);
		});
	}
	return result;
}
const checkTime = stamp => requireThat(Number.isSafeInteger(stamp) && !(stamp % step) &&
	stamp >= Date.UTC(2000,0,1) && stamp < Date.UTC(2036,0,1));
function span(duration) {
	requireThat(Number.isInteger(duration) && duration > 0 && duration <= 240 && duration % 15 === 0);
	return duration * 60000;
}
export async function openCalendar({ directory, staff }) {
	const shifts = calendar(structuredClone(staff));
	mkdirSync(directory, { recursive: true });
	const path = join(directory, "appointments.json");
	let entries = existsSync(path) ? JSON.parse(readFileSync(path)) : [];
	function lookup(id) {
		const match = entries.find(row => row.current.id === id);
		requireThat(match, "NOT_FOUND");
		return match;
	}
	function save(current, key, input) {
		const next = entries.filter(r => r.current.id !== current.id).concat({ current, key, input });
		writeFileSync(path + ".tmp", JSON.stringify(next), { flush: true });
		renameSync(path + ".tmp", path);
		entries = next;
		return { ...current };
	}
	function available({ staffId, start, end, customer, id }) {
		const open = shifts.get(staffId);
		requireThat(open, "NOT_FOUND");
		for (let x = start; x < end; x += step) if (!open(x)) return false;
		return !entries.some(({ current: item }) => item.id !== id && item.status === "confirmed" &&
			(item.staffId === staffId || item.customer === customer) && overlap(item, { start, end }));
	}
	function write({ staffId, start, duration, customer, key }, existing) {
		checkTime(start);
		const end = start + span(duration);
		nonempty(staffId);
		requireThat(shifts.has(staffId), "NOT_FOUND");
		const input = existing?.input ?? JSON.stringify([staffId, customer, start, duration]);
		if (!existing) {
			nonempty(customer); nonempty(key);
			const previous = entries.find(entry => entry.key === key);
			if (previous) {
				requireThat(previous.input === input, "CONFLICT");
				return { ...previous.current };
			}
		} else {
			requireThat(existing.current.status === "confirmed", "CONFLICT");
			customer = existing.current.customer;
			key = existing.key;
		}
		const entry = { id: existing?.current.id ?? randomUUID(), start, end, staffId, customer, status:"confirmed" };
		requireThat(available(entry), "CONFLICT");
		return save(entry, key, input);
	}
	return {
		get: id => ({ ...lookup(id).current }),
		book: request => write(request),
		move: (id, request) => write(request, lookup(id)),
		cancel(id) {
			const { current, key, input } = lookup(id);
			return save({ ...current, status:"cancelled" }, key, input);
		},
		slots({ staffId, from, to, duration, zone }) {
			checkTime(from); checkTime(to);
			const fmt = formatter(zone), durationMs = span(duration);
			requireThat(to > from && to-from <= 14 * 86400000);
			requireThat(shifts.has(staffId), "NOT_FOUND");
			const result = [];
			for (let start=from; start+durationMs<=to; start+=step) {
				const end = start + durationMs;
				if (available({ staffId, start, end })) result.push({ start, end, local:local(fmt, start) });
			}
			return result;
		},
		close() {},
	};
}
