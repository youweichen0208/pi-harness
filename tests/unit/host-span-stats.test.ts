import { expect, it } from "vitest";
import { HostSpanStats } from "../../server/host-span-stats.js";
it("retains exact union beyond 2048 nested and overlapping spans with bounded samples", () => {
	const stats = new HostSpanStats();
	for (let i = 0; i < 5000; i++) {
		const at = i * 10;
		const a = stats.begin("onEvent", at);
		const b = stats.begin("snapshot_build", at + 1);
		stats.end(a, at + 3);
		stats.end(b, at + 5);
	}
	const report = stats.report();
	expect(report.unionMs).toBe(25000);
	expect(report.byKind.onEvent).toMatchObject({ count: 5000, totalMs: 15000, maxMs: 3, p99Ms: 4 });
	expect(report.byKind.onEvent.slowest).toHaveLength(10);
	expect(report.byKind.snapshot_build.slowest).toHaveLength(10);
});
it("does not report exact values for missing, duplicate or unordered events", () => {
	for (const mode of ["missing", "duplicate", "unordered"]) {
		const stats = new HostSpanStats();
		const a = stats.begin("onEvent", 5);
		if (mode === "duplicate") { stats.end(a, 6); stats.end(a, 7); }
		if (mode === "unordered") stats.end(a, 4);
		expect(stats.report().unionMs).toBeNull();
		expect(stats.report().status).toBe("unmeasured");
	}
});
it("matches an offline interval baseline for deterministic nested workloads", () => {
	const stats = new HostSpanStats();
	let seed = 42;
	const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
	const intervals = Array.from({ length: 10000 }, () => { const start = Math.floor(random() * 100000); return { start, end: start + 1 + Math.floor(random() * 100) }; });
	const ids = new Map<number, number>();
	const events = intervals.flatMap((span, index) => [{ at: span.start, index, begin: true }, { at: span.end, index, begin: false }]).sort((a, b) => a.at - b.at);
	for (const event of events) {
		if (event.begin) ids.set(event.index, stats.begin("onEvent", event.at));
		else stats.end(ids.get(event.index)!, event.at);
	}
	let total = 0, right = -Infinity;
	for (const span of intervals.sort((a, b) => a.start - b.start)) {
		total += Math.max(0, span.end - Math.max(span.start, right));
		right = Math.max(right, span.end);
	}
	expect(stats.report().unionMs).toBe(total);
	expect(stats.report().byKind.onEvent.count).toBe(10000);
});
it("accumulates intersections and combined coverage without retaining intervals", () => {
	const stats = new HostSpanStats();
	stats.scope("model", "request", true, 0);
	const a = stats.begin("onEvent", 2);
	stats.scope("tool", "tool", true, 3);
	stats.scope("model", "request", false, 4);
	stats.scope("tool", "tool", false, 6);
	stats.end(a, 8);
	expect(stats.report()).toMatchObject({ unionMs: 6, insideModelMs: 2, insideToolMs: 3, outsideModelToolMs: 2, combinedMs: 8, overlapComplete: true });
});
