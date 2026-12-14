import { isRecord } from "./framing.js";

const prefix = "\x1b_tsp;";
const end = "\x1b\\";
const maxMessage = 16 * 1024 * 1024;
const maxPacket = 60_000;
const kinds = "col row card section rule spacer text md code diff ansi math image media web attachment kv table tree json badge kbd icon spinner shimmer elapsed progress rate list item tabs editor input button buttons menu doc status seg overlay toast rows picker prefs tool checklist agent chart meter effort shell el".split(" ");

export type Properties = Record<string, unknown>;
export type SurfaceNode = { id: string; kind: string; props: Properties; parent: string; children: string[] };
type Output = (data: string) => void;
let nextChunk = 0;

/** APC is a byte-bounded stream, independent of PTY read boundaries. */
export function encodeTsp(verb: "r" | "e", value: Properties): string {
	const json = JSON.stringify(value);
	if (Buffer.byteLength(json) <= maxPacket) return prefix + verb + ";" + json + end;
	const id = (++nextChunk).toString(36);
	const bytes = Buffer.from(json);
	if (bytes.length > maxMessage) throw Error("OMP input is too long");
	let output = "";
	for (let start = 0; start < bytes.length;) {
		let stop = Math.min(start + maxPacket, bytes.length);
		while (stop < bytes.length && stop > start && ((bytes[stop] & 0xc0) === 0x80 ||
			/^[A-Za-z0-9_]+=/.test(bytes.toString("utf8", stop, stop + 128)))) stop--;
		if (stop === start) throw Error("Cannot split OMP input");
		output += prefix + verb + ";c=" + id + ";" + (stop < bytes.length ? "m=1;" : "") + bytes.toString("utf8", start, stop) + end;
		start = stop;
	}
	return output;
}

export class TspReader {
	private buffer = "";
	private chunks = new Map<string, string>();
	private length = 0;
	constructor(private receive: (verb: string, value: Properties) => void) {}
	push(data: string) {
		this.buffer += data;
		for (;;) {
			const start = this.buffer.indexOf(prefix);
			if (start < 0) { this.buffer = this.buffer.slice(1 - prefix.length); return; }
			const stop = this.buffer.indexOf(end, start + prefix.length);
			if (stop < 0) {
				this.buffer = this.buffer.slice(start);
				if (this.buffer.length > maxMessage) throw Error("OMP surface packet exceeds limit");
				return;
			}
			const part = this.buffer.slice(start + prefix.length, stop);
			this.buffer = this.buffer.slice(stop + end.length);
			const verb = part[0];
			// No images, palettes or raw terminal output are forwarded to the browser.
			if (!"qofx".includes(verb) || part[1] !== ";") continue;
			let body = part.slice(2), id: string | undefined, more = false;
			for (;;) {
				const field = /^([A-Za-z0-9_]+)=([^;]*);/.exec(body);
				if (!field) break;
				if (field[1] === "c") id = field[2];
				if (field[1] === "m") more = field[2] === "1";
				body = body.slice(field[0].length);
			}
			if (id !== undefined) {
				const key = verb + ":" + id;
				this.length += body.length;
				if (this.chunks.size > 16 || this.length > maxMessage) throw Error("OMP surface message exceeds limit");
				body = (this.chunks.get(key) ?? "") + body;
				if (more) { this.chunks.set(key, body); continue; }
				this.chunks.delete(key);
				this.length -= body.length;
			}
			if (Buffer.byteLength(body) > maxMessage) throw Error("OMP surface message exceeds limit");
			const value: unknown = JSON.parse(body);
			if (!isRecord(value)) throw Error("Invalid OMP surface");
			this.receive(verb, value);
		}
	}
}

/** Retain the current semantic tree so an action can only target a live control. */
export class OmpSurface {
	readonly nodes = new Map<string, SurfaceNode>();
	sequence?: number;
	suspended = false;
	focus?: string;
	constructor(readonly id: string, readonly role: string) {
		this.nodes.set(id, { id, kind: "region", props: {}, parent: "", children: [] });
	}
	*walk(root: string, depth = 0): Generator<SurfaceNode> {
		const node = this.nodes.get(root);
		if (!node || depth > 80) return;
		yield node;
		for (const id of node.children) yield* this.walk(id, depth + 1);
	}
	private detach(node: SurfaceNode) {
		const siblings = this.nodes.get(node.parent)?.children;
		const at = siblings?.indexOf(node.id) ?? -1;
		if (at >= 0) siblings!.splice(at, 1);
	}
	private drop(node: SurfaceNode) {
		this.detach(node);
		for (const child of this.walk(node.id)) this.nodes.delete(child.id);
	}
	private place(node: SurfaceNode, parent: string, before: unknown) {
		let depth = 0;
		for (let ancestor = parent; ancestor; ancestor = this.nodes.get(ancestor)?.parent ?? "") {
			if (ancestor === node.id || ++depth > 80) throw Error("Invalid OMP surface hierarchy");
		}
		const siblings = this.nodes.get(parent)?.children;
		if (!siblings) throw Error("Missing OMP surface parent");
		node.parent = parent;
		const at = typeof before === "string" ? siblings.indexOf(before) : -1;
		siblings.splice(at < 0 ? siblings.length : at, 0, node.id);
	}
	private add(raw: unknown, parent: string, before: unknown, depth = 0) {
		if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.k !== "string" || !raw.id || raw.id === this.id || depth > 80 || this.nodes.size > 100000)
			throw Error("Invalid OMP surface node");
		const old = this.nodes.get(raw.id);
		if (old) this.drop(old);
		const node = { id: raw.id, kind: raw.k, props: isRecord(raw.p) ? raw.p : {}, parent, children: [] };
		this.nodes.set(raw.id, node);
		this.place(node, parent, before);
		if (Array.isArray(raw.c)) for (const child of raw.c) this.add(child, raw.id, null, depth + 1);
	}
	apply(s: number, ops: unknown[]) {
		if (!Number.isSafeInteger(s)) throw Error("Invalid OMP surface sequence");
		if (this.sequence !== undefined && s <= this.sequence) return;
		if (this.sequence !== undefined && s !== this.sequence + 1) throw Error("Missed OMP surface frame");
		this.sequence = s;
		for (const op of ops) {
			if (!Array.isArray(op)) throw Error("Invalid OMP surface operation");
			const [kind, id, a, b, c] = op;
			if (kind === "add") {
				if (!isRecord(c) || c.id !== id || typeof a !== "string") throw Error("Invalid OMP surface insertion");
				this.add(c, a, b);
				continue;
			}
			if (kind === "focus") this.focus = id ?? undefined;
			if (kind === "suspend" || kind === "resume") this.suspended = kind === "suspend";
			const node = this.nodes.get(id);
			if (!node || node.id === this.id) continue;
			switch (kind) {
				case "del": this.drop(node); break;
				case "move": this.detach(node); this.place(node, a, b); break;
				case "set": {
					if (!isRecord(a)) throw Error("Invalid OMP surface properties");
					const { itemsAdd, itemsDel, ...props } = a;
					node.props = { ...node.props, ...props };
					if (node.kind === "picker" && (Array.isArray(itemsAdd) || Array.isArray(itemsDel))) {
						const items = new Map<string, Properties>();
						const upsert = (entries: unknown) => {
							if (Array.isArray(entries)) for (const item of entries) {
								if (isRecord(item) && typeof item.id === "string") items.set(item.id, item);
							}
						};
						upsert(node.props.items);
						if (Array.isArray(itemsDel)) for (const key of itemsDel) items.delete(key);
						upsert(itemsAdd);
						node.props.items = [...items.values()];
					}
					break;
				}
				case "text": node.props.text = (a === "append" ? String(node.props.text ?? "") : "") + b; break;
				case "splice": {
					const text = String(node.props.text ?? "");
					if (!Number.isSafeInteger(a) || a < 0 || !Number.isSafeInteger(b) || b < 0 || a + b > text.length || typeof c !== "string")
						throw Error("Invalid OMP surface edit");
					node.props.text = text.slice(0, a) + c + text.slice(a + b);
					break;
				}
			}
		}
	}
}

export class TspHost {
	readonly surfaces = new Map<string,OmpSurface>();
	readonly reader = new TspReader((verb, value) => this.receive(verb, value));
	private sendable = false;
	constructor(private write: Output, private changed: () => void) {}
	private receive(verb: string, msg: Properties) {
		if (verb === "q") {
			if (msg.q === "hello") {
				if (!Array.isArray(msg.v) || !msg.v.includes(1) || !Array.isArray(msg.features) || !msg.features.includes("send"))
					throw Error("Incompatible OMP native interface");
				this.sendable = true;
				this.write(encodeTsp("r", { r: "hello", v: 1, term: "pi-harness", kinds, features: [], credits: 4, apc: maxPacket, cols: 132 }));
			} else if (msg.q === "blobs") this.write(encodeTsp("r", { r: "blobs", have: [] }));
			return;
		}
		if (verb === "o" && typeof msg.id === "string") {
			if (this.surfaces.size >= 16) throw Error("Too many OMP surfaces");
			this.surfaces.set(msg.id, new OmpSurface(msg.id, String(msg.role ?? "")));
		}
		if (verb === "x" && typeof msg.id === "string") this.surfaces.delete(msg.id);
		if (verb === "f" && typeof msg.sf === "string" && typeof msg.s === "number" && Array.isArray(msg.ops)) {
			const surface = this.surfaces.get(msg.sf);
			if (!surface) throw Error("Unknown OMP surface");
			surface.apply(msg.s, msg.ops);
			this.write(encodeTsp("e", { ev: "ack", sf: surface.id, s: msg.s }));
		}
		this.changed();
	}
	get current() { return [...this.surfaces.values()].findLast(s => !s.suspended); }
	get editor() {
		const surface = this.current;
		if (!this.sendable || surface?.role !== "omp.session") return;
		return [...surface.walk("dock")].find(n => n.kind === "editor" && n.props.sendable === true);
	}
	event(node: SurfaceNode, data: Properties) {
		const surface = this.current;
		if (surface?.nodes.get(node.id) !== node) throw Error("Stale OMP control");
		this.write(encodeTsp("e", { ...data, sf: surface.id, id: node.id }));
	}
	send(text: string) {
		const editor = this.editor;
		if (!editor || !text.trim()) throw Error("OMP is waiting for another action");
		this.event(editor, { ev: "send", text });
	}
}
