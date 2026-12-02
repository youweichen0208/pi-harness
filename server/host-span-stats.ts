import type { HostSpan } from "./execution-trace.js";

/** Fixed logarithmic histogram: nearest bucket upper bound, not exact quantiles. */
class DurationHistogram {
	private buckets = new Uint32Array(65);
	private count = 0;
	add(ms: number) {
		const index = ms <= 0 ? 0 : Math.min(64, Math.max(1, Math.ceil(Math.log2(ms * 1024)) + 1));
		this.buckets[index]++;
		this.count++;
	}
	quantile(q: number): number | null {
		if (!this.count) return null;
		let seen = 0;
		for (let i = 0; i < this.buckets.length; i++) {
			seen += this.buckets[i];
			if (seen >= Math.ceil(q * this.count)) return i === 0 ? 0 : 2 ** (i - 1) / 1024;
		}
		return null;
	}
}

/** Online union measured from begin/end events. Memory depends on concurrency,
 * not span count. Missing, duplicate or out-of-order events invalidate exactness. */
export class HostSpanStats {
	private active = new Map<number, { kind: HostSpan["kind"]; startMs: number }>();
	private nextId = 0;
	private lastAt = -Infinity;
	private union = 0;
	private model = new Set<string>();
	private tool = new Set<string>();
	private insideModel = 0;
	private insideTool = 0;
	private outside = 0;
	private combined = 0;
	private valid = true;
	private kinds = new Map<HostSpan["kind"], { count: number; totalMs: number; maxMs: number; histogram: DurationHistogram; slowest: HostSpan[] }>();
	private advance(at: number) {
		if (!Number.isFinite(at) || at < this.lastAt) { this.valid = false; return; }
		const delta = this.lastAt === -Infinity ? 0 : at - this.lastAt;
		if (this.active.size) {
			this.union += delta;
			if (this.model.size) this.insideModel += delta;
			if (this.tool.size) this.insideTool += delta;
			if (!this.model.size && !this.tool.size) this.outside += delta;
		}
		if (this.active.size || this.model.size || this.tool.size) this.combined += delta;
		this.lastAt = at;
	}
	scope(kind: "model" | "tool", id: string, active: boolean, at: number): void {
		this.advance(at);
		const set = this[kind];
		if (active) { if (set.has(id)) this.valid = false; set.add(id); }
		else if (!set.delete(id)) this.valid = false;
	}

	begin(kind: HostSpan["kind"], at: number): number {
		this.advance(at);
		const id = ++this.nextId;
		this.active.set(id, { kind, startMs: at });
		return id;
	}
	end(id: number, at: number): void {
		this.advance(at);
		const span = this.active.get(id);
		if (!span) { this.valid = false; return; }
		this.active.delete(id);
		const duration = at - span.startMs;
		if (!Number.isFinite(duration) || duration < 0) { this.valid = false; return; }
		let kind = this.kinds.get(span.kind);
		if (!kind) { kind = { count: 0, totalMs: 0, maxMs: 0, histogram: new DurationHistogram(), slowest: [] }; this.kinds.set(span.kind, kind); }
		kind.count++;
		kind.totalMs += duration;
		kind.maxMs = Math.max(kind.maxMs, duration);
		kind.histogram.add(duration);
		kind.slowest.push({ ...span, endMs: at });
		kind.slowest.sort((a, b) => (b.endMs - b.startMs) - (a.endMs - a.startMs));
		kind.slowest.length = Math.min(10, kind.slowest.length);
	}
	report() {
		return {
			unionMs: this.valid && !this.active.size ? this.union : null,
			status: this.valid && !this.active.size ? "measured" as const : "unmeasured" as const,
			observedMs: this.union,
			overlapComplete: this.valid && !this.active.size && !this.model.size && !this.tool.size,
			insideModelMs: this.insideModel,
			insideToolMs: this.insideTool,
			outsideModelToolMs: this.outside,
			combinedMs: this.combined,
			quantileMethod: "log2 histogram upper bound; 1/1024 ms minimum positive bucket" as const,
			byKind: Object.fromEntries([...this.kinds].map(([kind, stats]) => [kind, { count: stats.count, totalMs: stats.totalMs, maxMs: stats.maxMs, p50Ms: stats.histogram.quantile(0.5), p95Ms: stats.histogram.quantile(0.95), p99Ms: stats.histogram.quantile(0.99), slowest: stats.slowest.map(span => ({ ...span })) }])),
		};
	}
}
