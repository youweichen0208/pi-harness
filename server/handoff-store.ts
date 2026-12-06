import { randomUUID, createHash } from "node:crypto";
import { existsSync, readdirSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PromptAttachment } from "./protocol.js";

interface Segment {
	source: string;
	target: string;
	leaf: string;
	tx: string;
}
interface SavedSegment extends Segment { digest: string }
interface QueuedInput {
	client: string;
	requestId: string;
	source: string;
	text: string;
	attachments?: PromptAttachment[];
	frozenExcerpts?: (string | null)[];
	queue: boolean;
	status: "queued" | "delivering";
}
interface Manifest {
	settings: { enabled: boolean; thresholdPercent: number };
	selected?: Record<string, string>;
	segments: SavedSegment[];
	inbox: QueuedInput[];
}
export class HandoffStore {
	readonly busy = new Set<string>();
	readonly listeners = new Set<() => void>();
	readonly peers = new Set<(source: string) => boolean>();
	readonly directory: string;
	private readonly file: string;
	private manifest: Manifest;
	private readonly next = new Map<string, SavedSegment>();
	private readonly previous = new Map<string, SavedSegment>();
	private readonly history = new Map<string, SavedSegment[]>();
	constructor(dataDir: string) {
		this.directory = join(dataDir, "handoffs");
		this.file = join(this.directory, "manifest.json");
		this.manifest = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : { settings: { enabled: true, thresholdPercent: 50 }, segments: [], inbox: [] };
		// Only transaction-owned UUID directories are eligible for orphan cleanup.
		for (const segment of this.manifest.segments) {
			if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(segment.tx) || segment.target !== join(this.directory, segment.tx, "session.jsonl") || !/^[a-f0-9]{64}$/.test(segment.digest)) throw Error("Invalid handoff manifest");
		}
		this.index(this.manifest.segments);
		const committed = new Set(this.manifest.segments.map(segment => segment.tx));
		if (existsSync(this.directory)) for (const name of readdirSync(this.directory)) {
			if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(name) && !committed.has(name)) rmSync(join(this.directory, name), { recursive: true, force: true });
		}
	}
	private index(segments: SavedSegment[]) {
		this.next.clear();
		this.previous.clear();
		this.history.clear();
		for (const segment of segments) {
			this.next.set(segment.source, segment);
			this.previous.set(segment.target, segment);
		}
	}
	private save(next: Manifest) {
		mkdirSync(this.directory, { recursive: true, mode: 0o700 });
		const temp = this.file + "." + randomUUID();
		try {
			writeFileSync(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
			renameSync(temp, this.file);
			if (next.segments !== this.manifest.segments) this.index(next.segments);
			this.manifest = next;
		} finally { rmSync(temp, { force: true }); }
	}
	get settings() { return this.manifest.settings; }
	configure(enabled: boolean, thresholdPercent: number) {
		if (typeof enabled !== "boolean" || !Number.isInteger(thresholdPercent) || thresholdPercent < 40 || thresholdPercent > 70) throw Error("Invalid handoff settings");
		this.save({ ...this.manifest, settings: { enabled, thresholdPercent } });
		for (const changed of this.listeners) changed();
	}
	active(path: string) {
		let current = resolve(path);
		const visited = new Set<string>();
		while (!visited.has(current)) {
			visited.add(current);
			const segment = this.next.get(current);
			if (!segment) return current;
			current = segment.target;
		}
		throw Error("Invalid handoff chain");
	}
	ancestors(path: string) {
		const cached = this.history.get(path);
		if (cached) return cached;
		const chain: SavedSegment[] = [];
		for (let link = this.previous.get(path); link; link = this.previous.get(link.source)) {
			if (chain.length >= this.previous.size) throw Error("Invalid handoff chain");
			chain.push(link);
		}
		chain.reverse();
		if (chain.length) this.history.set(path, chain);
		return chain;
	}
	markdown(segment: SavedSegment) {
		const directory = join(this.directory, segment.tx);
		const archive = join(directory, "archive.md");
		// Older committed transactions have only the original consumable file.
		const text = readFileSync(existsSync(archive) ? archive : join(directory, "handoff.md"), "utf8");
		if (createHash("sha256").update(text).digest("hex") !== segment.digest) throw Error("Handoff checksum mismatch");
		return text;
	}
	commit(segment: Segment, markdown: string, selectionKey?: string) {
		if (this.active(segment.source) !== segment.source) throw Error("Session already handed off");
		const directory = join(this.directory, segment.tx);
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		if (readFileSync(join(directory, "handoff.md"), "utf8") !== markdown || readFileSync(join(directory, "archive.md"), "utf8") !== markdown) throw Error("Staged handoff mismatch");
		const digest = createHash("sha256").update(markdown).digest("hex");
		const root = this.ancestors(segment.source)[0]?.source ?? segment.source;
		const selected = selectionKey ? { ...this.manifest.selected, [selectionKey]: root } : this.manifest.selected;
		this.save({ ...this.manifest, selected, segments: [...this.manifest.segments, { ...segment, digest }] });
	}
	selected(key: string) { return this.manifest.selected?.[key]; }
	remember(key: string, file?: string) {
		const root = file ? this.ancestors(file)[0]?.source : undefined;
		if (root === this.selected(key)) return;
		const selected = { ...this.manifest.selected };
		if (root) selected[key] = root;
		else delete selected[key];
		this.save({ ...this.manifest, selected });
	}
	hasPendingInput(path: string) {
		const active = this.active(path);
		return this.manifest.inbox.some(input => this.active(input.source) === active);
	}
	assertInboxEmpty(path: string) {
		if (this.hasPendingInput(path)) throw Error("请先处理交接队列中待发送或待核对的消息。");
	}
	removeChain(path: string) {
		this.assertInboxEmpty(path);
		const active = this.active(path), chain = this.ancestors(active);
		if (!chain.length) return;
		const selected = Object.fromEntries(Object.entries(this.manifest.selected ?? {}).filter(([, root]) => this.active(root) !== active));
		this.save({ ...this.manifest, selected, segments: this.manifest.segments.filter(segment => !chain.includes(segment)) });
		for (const segment of chain) rmSync(join(this.directory, segment.tx), { recursive: true, force: true });
	}
	enqueue(input: Omit<QueuedInput, "status">) {
		this.save({ ...this.manifest, inbox: [...this.manifest.inbox, { ...input, status: "queued" }] });
	}
	pending(client: string, path: string) {
		return this.manifest.inbox.filter(input => input.client === client && this.active(input.source) === path);
	}
	retry(input: QueuedInput) {
		this.save({ ...this.manifest, inbox: this.manifest.inbox.map(item => item === input ? { ...item, status: "queued" } : item) });
	}
	claim(input: QueuedInput) {
		this.save({ ...this.manifest, inbox: this.manifest.inbox.map(item => item === input ? { ...item, status: "delivering" } : item) });
	}
	finish(input: QueuedInput) {
		this.save({ ...this.manifest, inbox: this.manifest.inbox.filter(item => item.client !== input.client || item.requestId !== input.requestId) });
	}
}
const stores = new Map<string, HandoffStore>();
export function handoffStore(dataDir: string) {
	const key = resolve(dataDir);
	let store = stores.get(key);
	if (!store) { store = new HandoffStore(key); stores.set(key, store); }
	return store;
}
