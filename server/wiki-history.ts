import type { WikiChange } from "./protocol.js";

type Counts = Pick<WikiChange, "additions" | "deletions" | "approximate">;
const MAX_LINES = 100_000;
function lines(text: string) {
	const values: string[] = [];
	let count = 0;
	for (let i = 0; i < text.length;) {
		const newline = text.indexOf("\n", i);
		const end = newline < 0 ? text.length : newline + 1;
		if (++count <= MAX_LINES) values.push(text.slice(i, end));
		i = end;
	}
	return { values, count };
}

type Hunk = { from: number; to: number; removed: number; added: number };
type Lines = ReturnType<typeof lines>;
const goesDown = (k: number, d: number, row: Int32Array, i: number) =>
	k === -d || (k !== d && row[i - 1] < row[i + 1]);

/** Walk the chosen path backwards, merging consecutive edits between matching lines. */
function recoverHunks(trace: Int32Array[], offset: number, start: number, x: number, y: number, hunks: Hunk[]) {
	for (let d = trace.length; d > 0; d--) {
		const row = trace[d - 1], k = x - y;
		const down = goesDown(k, d, row, k + offset);
		const previous = down ? k + 1 : k - 1;
		x = row[previous + offset];
		y = x - previous;
		const from = x + start, to = y + start, removed = down ? 0 : 1, added = down ? 1 : 0;
		const last = hunks.at(-1);
		if (last && last.from === from + removed && last.to === to + added) {
			last.from = from; last.to = to; last.removed += removed; last.added += added;
		} else hunks.push({ from, to, removed, added });
	}
	hunks.reverse();
}

/** Bounded Myers edit distance. Only the comparison UI needs the path, not history counts. */
function measure(a: Lines, b: Lines, hunks?: Hunk[]): Counts {
	let left = a.count, right = b.count, start = 0;
	if (Math.max(left, right) > MAX_LINES) return { additions: right, deletions: left, approximate: true };
	while (start < left && start < right && a.values[start] === b.values[start]) start++;
	while (left > start && right > start && a.values[left - 1] === b.values[right - 1]) { left--; right--; }
	left -= start; right -= start;
	if (!left || !right) {
		if (left || right) hunks?.push({ from: start, to: start, removed: left, added: right });
		return { additions: right, deletions: left };
	}
	const trace: Int32Array[] = [];
	const limit = Math.min(left + right, 512), offset = limit + 1;
	const frontier = new Int32Array(limit * 2 + 3);
	let budget = 500_000;
	for (let distance = 0; distance <= limit && budget > 0; distance++) {
		if (hunks && distance > 0) trace.push(frontier.slice());
		for (let k = -distance; k <= distance; k += 2) {
			const i = k + offset;
			let x = goesDown(k, distance, frontier, i) ? frontier[i + 1] : frontier[i - 1] + 1;
			let y = x - k;
			while (x < left && y < right && a.values[start + x] === b.values[start + y]) { x++; y++; budget--; }
			frontier[i] = x;
			if (x >= left && y >= right) {
				if (hunks) recoverHunks(trace, offset, start, x, y, hunks);
				return { additions: (distance + right - left) / 2, deletions: (distance + left - right) / 2 };
			}
		}
	}
	return { additions: right, deletions: left, approximate: true };
}

export function wikiLineChanges(before: string | null, after: string | null): Counts {
	const a = lines(before ?? ""), b = lines(after ?? "");
	if (!a.count || !b.count) return { additions: b.count, deletions: a.count };
	return measure(a, b);
}

type Part = { before: string; after: string; change?: number };

/** Return intact source strings split only at change boundaries. */
export function wikiComparison(before: string, after: string) {
	const parts: Part[] = [];
	if (before === after) return { parts: [{ before, after }] as Part[], count: 0, approximate: false };
	const a = lines(before), b = lines(after);
	const hunks: Hunk[] = [];
	if (measure(a, b, hunks).approximate) {
		// Even beyond the diff budget both full versions remain selectable.
		let i = 0;
		while (i < before.length && before[i] === after[i]) i++;
		const start = i ? before.lastIndexOf("\n", i - 1) + 1 : 0;
		const end = (text: string) => {
			const newline = text.indexOf("\n", i);
			return newline < 0 ? text.length : newline + 1;
		};
		const left = end(before), right = end(after);
		parts.push({ before: before.slice(0, start), after: after.slice(0, start) });
		parts.push({ before: before.slice(start, left), after: after.slice(start, right), change: 1 });
		parts.push({ before: before.slice(left), after: after.slice(right) });
		return { parts, count: 1, approximate: true };
	}
	let left = 0, right = 0;
	for (const [index, { from, to, removed, added }] of hunks.entries()) {
		if (from > left) parts.push({ before: a.values.slice(left, from).join(""), after: b.values.slice(right, to).join("") });
		left = from + removed; right = to + added;
		parts.push({ before: a.values.slice(from, left).join(""), after: b.values.slice(to, right).join(""), change: index + 1 });
	}
	if (left < a.count) parts.push({ before: a.values.slice(left).join(""), after: b.values.slice(right).join("") });
	return { parts, count: hunks.length, approximate: false };
}
