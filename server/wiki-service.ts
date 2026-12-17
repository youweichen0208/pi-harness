import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from "node:path";
import { decodeText, looksLikeText, previewKind } from "./text-sniff.js";
import { wikiMetadata, wikiReferences, resolveWikiLink, wikiLinkIndex, wikiFilePaths } from "./wiki-links.js";
import { inspectDeletion, removeBackedUpEntries, restoreDeletion, WikiHistoryError } from "./wiki-deletion.js";
import { wikiLineChanges } from "./wiki-history.js";
import { readWikiPdf } from "./wiki-pdf.js";
import type { WikiEntry, WikiState, WikiDocument, WikiRevision, WikiChange, WikiSearchResult, WikiSearchScope, WikiDirectory, WikiIndexStatus, WikiDocumentContent, WikiDocumentReferences } from "./protocol.js";

import { emptyNotebook, notebookPath, notebookSource, readNotebook } from "./notebook.js";
const fileLimit = (path: string) => notebookPath(path) ? 32 * 1024 * 1024 : MAX_FILE;
const MAX_FILE = 2 * 1024 * 1024;
const MAX_SNAPSHOT = 64 * 1024 * 1024;
const IGNORED = new Set([".git", "node_modules", ".pi-web", ".DS_Store"]);
// Generated dependencies and duplicate checkouts must not consume the main
// workspace's index or undo budget. Explicit directory/file requests stay usable.
const TRAVERSAL_IGNORED_DIRS = new Set([".venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"]);
function isKnowledgeManifest(contents: string | Buffer): boolean {
	try {
		const manifest = JSON.parse(contents.toString());
		return manifest?.kind === "pi-harness-knowledge" && manifest.version === 1 && manifest.evidenceDirectory === "evidence";
	} catch { return false; }
}
function skipTraversalDirectory(parent: string, name: string) {
	if (TRAVERSAL_IGNORED_DIRS.has(name) || (name === "worktrees" && basename(parent) === ".claude")) return true;
	if (name !== "evidence") return false;
	// Only the immutable evidence of a declared knowledge export is excluded.
	// Ordinary user folders named evidence remain searchable and undoable.
	try {
		const marker = join(parent, "manifest.json"), info = lstatSync(marker);
		if (!info.isFile() || info.size > 16 * 1024 * 1024) return false;
		return isKnowledgeManifest(readFileSync(marker));
	} catch { return false; }
}
const hash = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
type Snapshot = { files: Map<string, Buffer>; skipped: string[]; limited?: boolean };
export class WikiConflictError extends Error {}
type RevisionAttribution = Pick<WikiRevision, "conversationId" | "sessionId" | "requestId" | "assistantTimestamp">;
type StoredRevision = WikiRevision & {
	directories?: { path: string; mode: number }[];
	blobs: Record<string, { before: string | null; after: string | null; mode?: number }>;
};

/** Resolve real paths, including every existing parent of a new file. */
export function wikiPath(cwd: string, path: string): string {
	if (typeof path !== "string" || path.includes("\0") || path.length > 4096) throw new Error("Invalid path");
	const root = realpathSync(cwd), absolute = resolve(root, path);
	const inside = (p: string) => { const r = relative(root, p); return r !== ".." && !r.startsWith(`..${sep}`) && !/^[A-Za-z]:/.test(r) && !r.startsWith(sep); };
	if (!inside(absolute)) throw new Error("Path outside workspace");
	let p = absolute;
	while (p !== root) {
		if (existsSync(p)) { if (!inside(realpathSync(p))) throw new Error("Path outside workspace"); break; }
		// A dangling symlink must never be treated as an absent regular file.
		try { if (lstatSync(p).isSymbolicLink()) throw new Error("Invalid symbolic link"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
		p = dirname(p);
	}
	return absolute;
}
// wikiPath checks containment. For writes, also reject aliases through any linked parent.
function throughLink(cwd: string, absolute: string) {
	const root = realpathSync(cwd);
	for (let p = absolute; p !== root && p !== dirname(p); p = dirname(p)) {
		if (lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) return true;
	}
	return false;
}
function readOnlyReason(cwd: string, absolute: string, next?: Buffer | null): WikiDocumentContent["readOnlyReason"] {
	if (throughLink(cwd, absolute)) return "symlink";
	// An opened library can itself be inside an immutable evidence snapshot.
	for (let p = absolute; p !== dirname(p); p = dirname(p)) {
		if (basename(p).toLowerCase() === "evidence" && skipTraversalDirectory(dirname(p), "evidence")) return "evidence";
	}
	if (basename(absolute).toLowerCase() === "manifest.json" &&
		(skipTraversalDirectory(dirname(absolute), "evidence") || next && isKnowledgeManifest(next))) return "manifest";
}
function requireWritable(cwd: string, absolute: string, next?: Buffer | null) {
	switch (readOnlyReason(cwd, absolute, next)) {
		case "symlink": throw new Error("Symbolic links are read-only");
		case "evidence": throw new Error("Knowledge evidence snapshots are read-only");
		case "manifest": throw new Error("Knowledge ingestion manifests with versioned evidence are read-only");
	}
}
function kindOf(path: string, text: boolean): WikiEntry["kind"] {
	if (/\.(md|markdown|txt|ipynb)$/i.test(path)) return "document";
	if (/\.pdf$/i.test(path)) return "pdf";
	if (previewKind(path) === "image") return "image";
	return text || previewKind(path) === "text" ? "code" : "other";
}
type ParsedDocument = { tags: string[]; title?: string; references: ReturnType<typeof wikiReferences> };
type WikiIndex = { at: number; entries: WikiEntry[]; texts: Map<string, string>; limited: boolean; status: WikiIndexStatus; references: Map<string, ReturnType<typeof wikiReferences>>; backlinks: Map<string, WikiDocument["backlinks"]> };
export class WikiService {
	private active = new Set<string>();
	private cache = new Map<string, WikiIndex>();
	private scans = new Map<string, Promise<WikiIndex>>();
	private generations = new Map<string, number>();
	/** Markdown parse results by content hash. The index is rebuilt after every save and
	 *  Wiki request; only changed documents are parsed again. */
	private parsed = new Map<string, Map<string, ParsedDocument>>();
	constructor(private dataDir: string) { mkdirSync(dataDir, { recursive: true }); }
	private key(cwd: string) { return hash(realpathSync(cwd)); }
	private folder(cwd: string) { const dir = join(this.dataDir, this.key(cwd)); mkdirSync(join(dir, "blobs"), { recursive: true }); return dir; }
	busy(cwd: string) { return this.active.has(this.key(cwd)); }
	invalidate(cwd: string) { const key = this.key(cwd); this.cache.delete(key); this.generations.set(key, (this.generations.get(key) ?? 0) + 1); }
	private history(cwd: string): StoredRevision[] {
		const file = join(this.folder(cwd), "history.json");
		return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
	}
	private persist(cwd: string, records: StoredRevision[]) {
		const directory = this.folder(cwd), blobs = join(directory, "blobs");
		records = records.slice(-100);
		let total = 0;
		for (let i = records.length - 1; i >= 0; i--) {
			const bytes = Object.values(records[i].blobs).flatMap(b => [b.before, b.after]).reduce((sum, id) => sum + (id ? statSync(join(blobs, id)).size : 0), 0);
			if (i < records.length - 1 && total + bytes > 128 * 1024 * 1024) { records = records.slice(i + 1); break; }
			total += bytes;
		}
		const file = join(directory, "history.json"), temporary = file + "." + randomUUID();
		try {
			writeFileSync(temporary, JSON.stringify(records), { mode: 0o600, flag: "wx" });
			renameSync(temporary, file);
		} catch (error) {
			rmSync(temporary, { force: true });
			throw error;
		}
		// A successful rename commits the history. Maintenance failures must not
		// roll the document back after its history already reflects the new bytes.
		const retained = new Set(records.flatMap(r => Object.values(r.blobs).flatMap(b => [b.before, b.after]).filter(Boolean)));
		try {
			for (const entry of readdirSync(blobs, { withFileTypes: true })) {
				if (entry.isFile() && /^[a-f0-9]{64}$/.test(entry.name) && !retained.has(entry.name)) rmSync(join(blobs, entry.name), { force: true });
			}
		} catch { /* Retry cleanup on the next history update. */ }
	}
	async index(cwd: string, fresh = false): Promise<WikiIndex> {
		const key = this.key(cwd), cached = this.cache.get(key);
		if (!fresh && cached) {
			if (Date.now() - cached.at >= 30000) void this.scan(cwd).catch(() => {});
			return cached;
		}
		if (!fresh && this.scans.has(key)) {
			const result = await this.scans.get(key)!;
			return this.cache.has(key) ? result : this.scan(cwd);
		}
		// Forced snapshots must observe changes after any already running scan.
		if (fresh && this.scans.has(key)) await this.scans.get(key);
		return this.scan(cwd);
	}
	private scan(cwd: string): Promise<WikiIndex> {
		const key = this.key(cwd), pending = this.scans.get(key);
		if (pending) return pending;
		const generation = this.generations.get(key) ?? 0;
		const task = this.buildIndex(cwd).then(result => {
			if ((this.generations.get(key) ?? 0) === generation) {
				if (this.cache.size >= 8) this.cache.delete(this.cache.keys().next().value!);
				this.cache.set(key, result);
			}
			return result;
		}).finally(() => this.scans.delete(key));
		this.scans.set(key, task);
		return task;
	}
	private async buildIndex(cwd: string): Promise<WikiIndex> {
		const entries: WikiEntry[] = [], texts = new Map<string, string>();
		const previous = this.parsed.get(this.key(cwd)), parsed = new Map<string, ParsedDocument>(), documents = new Map<string, ParsedDocument>();
		const parse = (data: Buffer, text: string): ParsedDocument => {
			const id = hash(data), known = previous?.get(id) ?? parsed.get(id);
			if (known) { parsed.set(id, known); return known; }
			const metadata = wikiMetadata(text), result = { tags: metadata.tags, title: metadata.title, references: wikiReferences(text) };
			parsed.set(id, result);
			return result;
		};
		let limited = false, bytes = 0, visited = 0;
		const status: WikiIndexStatus = { indexed: 0, total: 0, totalIsLowerBound: false, issues: [] };
		const walk = async (path: string, depth: number) => {
			if (depth > 32) { limited = true; status.totalIsLowerBound = true; status.issues.push({ path, reason: "depth-limit", subtree: true }); return; }
			let children;
			try { children = await readdir(wikiPath(cwd, path), { withFileTypes: true }); } catch { limited = true; status.totalIsLowerBound = true; status.issues.push({ path, reason: "unreadable", subtree: true }); return; }
			children.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
			for (const child of children) {
				if (IGNORED.has(child.name) || child.isDirectory() && skipTraversalDirectory(wikiPath(cwd, path), child.name)) continue;
				if (visited >= 20000) { limited = true; status.totalIsLowerBound = true; status.issues.push({ path: path || ".", reason: "entry-limit", subtree: true }); break; }
				visited++;
				const p = path ? `${path}/${child.name}` : child.name;
				let size: number | undefined, counted = false;
				try {
					const abs = wikiPath(cwd, p);
					if (realpathSync(abs) === realpathSync(this.dataDir)) continue;
					const info = await stat(abs);
					if (info.isDirectory()) { entries.push({ path: p, name: child.name, kind: "directory", size: 0, modified: info.mtimeMs, tags: [], symlink: child.isSymbolicLink() }); if (!child.isSymbolicLink()) await walk(p, depth + 1); continue; }
					if (!info.isFile()) continue;
					status.total++; counted = true; size = info.size;
					let text: string | undefined, document: ParsedDocument | undefined;
					if (notebookPath(p) && info.size <= fileLimit(p)) {
						// Read cell sources lazily when the library is searched.
						status.indexed++;
					} else if (info.size <= MAX_FILE && bytes + info.size <= MAX_SNAPSHOT) {
						const data = await readFile(abs); bytes += data.length; status.indexed++;
						if (!/\.pdf$/i.test(p) && previewKind(p) !== "image" && looksLikeText(data)) {
							text = decodeText(data); texts.set(p, text);
							// Tags, titles and links only exist in documents; parsing source
							// files as Markdown made indexing a code project take minutes.
							if (kindOf(p, true) === "document") { document = parse(data, text); documents.set(p, document); }
						}
					} else { limited = true; status.issues.push({ path: p, size: info.size, reason: info.size > MAX_FILE ? "file-size" : "byte-budget" }); }
					entries.push({ path: p, name: child.name, kind: kindOf(p, text !== undefined), size: info.size, modified: info.mtimeMs, tags: document?.tags ?? [], title: document?.title, symlink: child.isSymbolicLink() });
				} catch { limited = true; if (!counted && !child.isDirectory()) status.total++; if (child.isDirectory()) status.totalIsLowerBound = true; status.issues.push({ path: p, size, reason: "unreadable", subtree: child.isDirectory() }); }
			}
		};
		await walk("", 0);
		const paths = wikiLinkIndex(wikiFilePaths(entries)), references = new Map<string, ReturnType<typeof wikiReferences>>(), backlinks = new Map<string, WikiDocument["backlinks"]>();
		this.parsed.delete(this.key(cwd)); this.parsed.set(this.key(cwd), parsed);
		if (this.parsed.size > 8) this.parsed.delete(this.parsed.keys().next().value!);
		for (const [source, { references: refs }] of documents) {
			references.set(source, refs);
			for (const ref of refs) {
				const target = resolveWikiLink(source, ref.target, paths);
				if (!target || target === source) continue;
				const links = backlinks.get(target) ?? [];
				links.push({ path: source, snippet: ref.snippet, line: ref.line }); backlinks.set(target, links);
			}
			// Let foreground document requests run between files.
			await new Promise<void>(resolve => setImmediate(resolve));
		}
		return { at: Date.now(), entries, texts, limited, status, references, backlinks };
	}
	async directory(cwd: string, path: string, offset = 0): Promise<WikiDirectory> {
		if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) throw new Error("Invalid directory offset");
		const children = (await readdir(wikiPath(cwd, path), { withFileTypes: true })).filter(e => !IGNORED.has(e.name));
		children.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
		const known = new Map(this.cache.get(this.key(cwd))?.entries.map(e => [e.path, e]));
		const entries: WikiEntry[] = [];
		for (const child of children.slice(offset, offset + 500)) {
			const p = path ? `${path}/${child.name}` : child.name;
			try {
				const absolute = wikiPath(cwd, p);
				if (realpathSync(absolute) === realpathSync(this.dataDir)) continue;
				const info = await stat(absolute);
				entries.push(known.get(p) ?? { path: p, name: child.name, kind: info.isDirectory() ? "directory" : kindOf(p, false), size: info.size, modified: info.mtimeMs, tags: [], symlink: child.isSymbolicLink() });
			} catch { /* Unreadable or outside-workspace symlinks are omitted. */ }
		}
		return { path, entries, ...(offset + 500 < children.length ? { nextOffset: offset + 500 } : {}) };
	}
	async state(cwd: string, fresh = false): Promise<WikiState> {
		const index = await this.index(cwd, fresh), counts = new Map<string, number>();
		for (const entry of index.entries) for (const tag of entry.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
		return { entries: index.entries, index: index.status, tags: [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)), revisions: this.history(cwd).reverse().map(({ blobs: _blobs, directories: _directories, ...r }) => r), running: this.busy(cwd), limited: index.limited };
	}
	async document(cwd: string, path: string): Promise<WikiDocument> {
		return { ...await this.documentContent(cwd, path), ...await this.documentReferences(cwd, path) };
	}
	async documentReferences(cwd: string, path: string): Promise<WikiDocumentReferences> {
		wikiPath(cwd, path);
		return { backlinks: (await this.index(cwd)).backlinks.get(path) ?? [] };
	}
	async documentContent(cwd: string, path: string): Promise<WikiDocumentContent> {
		const abs = wikiPath(cwd, path), info = statSync(abs), size = info.size;
		if (!info.isFile()) throw new Error("Not a file");
		if (notebookPath(path) && size > fileLimit(path)) throw new Error("Notebook exceeds 32 MiB");
		const data = size <= fileLimit(path) ? readFileSync(abs) : undefined;
		const text = data && !/\.pdf$/i.test(path) && previewKind(path) !== "image" && looksLikeText(data) ? decodeText(data) : undefined;
		const metadata = wikiMetadata(notebookPath(path) ? "" : text ?? "");
		const reason = readOnlyReason(cwd, abs), symlink = reason === "symlink";
		return {
			entry: { path, name: basename(path), size, modified: info.mtimeMs, kind: kindOf(path, text !== undefined), tags: metadata.tags, title: metadata.title, symlink },
			sourcePath: symlink ? relative(realpathSync(cwd), realpathSync(abs)).split(sep).join("/") : undefined,
			readOnlyReason: reason, text, version: data ? hash(data) : "",
			editable: !reason && text !== undefined && Buffer.from(text).equals(data!),
		};
	}
	async search(cwd: string, query: string, scope: WikiSearchScope = "all"): Promise<{ results: WikiSearchResult[]; limited: boolean }> {
		const index = await this.index(cwd), q = query.trim().toLocaleLowerCase().slice(0, 200);
		if (!q) return { results: [], limited: index.limited };
		const results: WikiSearchResult[] = []; let limited = index.limited, pdfs = 0, notebookBytes = 0;
		for (const entry of index.entries) {
			if (entry.kind === "directory") continue;
			if (results.length >= 100) { limited = true; break; }
			const nameMatch = entry.path.toLocaleLowerCase().includes(q);
			if (scope === "name") {
				if (nameMatch) results.push({ path: entry.path, kind: entry.kind, line: 1, snippet: entry.title || entry.name, nameMatch: true });
				continue;
			}
			let body = index.texts.get(entry.path);
			if (notebookPath(entry.path) && body === undefined) {
				try {
					const file = wikiPath(cwd, entry.path), size = (await stat(file)).size;
					if (size > fileLimit(entry.path) || notebookBytes + size > MAX_SNAPSHOT) limited = true;
					else {
						notebookBytes += size;
						body = notebookSource(await readFile(file, "utf8"));
						index.texts.set(entry.path, body);
					}
				} catch { limited = true; }
			}
			const lines = body?.split(/\r?\n/) ?? [];
			let matches = 0;
			for (let line = 0; line < lines.length; line++) {
				const at = lines[line].toLocaleLowerCase().indexOf(q); if (at < 0) continue;
				if (matches >= 3 || results.length === 100) { limited = true; break; }
				results.push({ path: entry.path, kind: entry.kind, line: line + 1, snippet: lines[line].slice(Math.max(0, at - 65), at + q.length + 100) }); matches++;
			}
			if (!matches && scope === "all" && nameMatch) { results.push({ path: entry.path, kind: entry.kind, nameMatch: true, line: 1, snippet: lines.find(l => l.trim())?.slice(0, 160) ?? entry.name }); matches++; }
			if (entry.kind === "pdf" && !matches) {
				if (++pdfs > 8 || entry.size > 20 * 1024 * 1024) { limited = true; continue; }
				try {
					const pages = await readWikiPdf(wikiPath(cwd, entry.path));
					for (let i = 0; i < pages.length; i++) { const at = pages[i].toLocaleLowerCase().indexOf(q); if (at >= 0) { results.push({ path: entry.path, kind: "pdf", line: 1, page: i + 1, snippet: pages[i].slice(Math.max(0, at - 65), at + q.length + 100) }); break; } }
				} catch { limited = true; }
			}
		}
		return { results: results.slice(0, 100), limited };
	}
	private async snapshot(cwd: string): Promise<Snapshot> {
		// Undo needs fresh bytes, not Markdown metadata, backlinks or a cached index.
		// Walk independently so an in-flight search/index cannot hold up sending.
		const files = new Map<string, Buffer>(), skipped: string[] = [];
		const dataRoot = realpathSync(this.dataDir);
		let size = 0, visited = 0, limited = false;
		const skip = (path: string) => { skipped.push(path || "."); limited = true; };
		const walk = async (path: string, depth: number): Promise<void> => {
			if (depth > 32) { skip(path); return; }
			let children;
			try { children = await readdir(wikiPath(cwd, path), { withFileTypes: true }); }
			catch { skip(path); return; }
			children.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
			for (const child of children) {
				if (IGNORED.has(child.name) || child.isDirectory() && skipTraversalDirectory(wikiPath(cwd, path), child.name)) continue;
				if (visited++ >= 20000) { skip(path); break; }
				const p = path ? `${path}/${child.name}` : child.name;
				try {
					if (child.isSymbolicLink()) { skipped.push(p); continue; }
					const absolute = wikiPath(cwd, p);
					if (realpathSync(absolute) === dataRoot) continue;
					const info = lstatSync(absolute);
					if (info.isSymbolicLink()) { skipped.push(p); continue; }
					if (info.isDirectory()) { await walk(p, depth + 1); continue; }
					if (!info.isFile()) continue;
					if (info.size > MAX_FILE || size + info.size > MAX_SNAPSHOT) { skip(p); continue; }
					const data = await readFile(absolute);
					if (data.length > MAX_FILE || size + data.length > MAX_SNAPSHOT) { skip(p); continue; }
					files.set(p, data); size += data.length;
				} catch { skip(p); }
			}
		};
		await walk("", 0);
		return { files, skipped, limited };
	}
	private putBlob(cwd: string, data: Buffer) {
		const id = hash(data), file = join(this.folder(cwd), "blobs", id);
		if (existsSync(file) && readFileSync(file).equals(data)) return id;
		const temporary = file + "." + randomUUID();
		try { writeFileSync(temporary, data, { mode: 0o600, flag: "wx" }); renameSync(temporary, file); }
		finally { rmSync(temporary, { force: true }); }
		return id;
	}
	private record(cwd: string, before: Snapshot, after: Snapshot, author: WikiRevision["author"], title: string, attribution: RevisionAttribution = {}) {
		const blobs: StoredRevision["blobs"] = Object.create(null), changes: WikiChange[] = [], skipped = [...new Set([...before.skipped, ...after.skipped])];
		const put = (data: Buffer | undefined) => data ? this.putBlob(cwd, data) : null;
		for (const path of new Set([...before.files.keys(), ...after.files.keys()])) {
			if (skipped.includes(path)) continue;
			const a = before.files.get(path), b = after.files.get(path);
			if ((!a && before.limited) || (!b && existsSync(wikiPath(cwd, path)))) { skipped.push(path); continue; }
			if (a?.equals(b ?? Buffer.alloc(0)) && b !== undefined) continue;
			const binary = /\.pdf$/i.test(path) || previewKind(path) === "image" || !!((a && !looksLikeText(a)) || (b && !looksLikeText(b)));
			const old = !binary && a ? decodeText(a) : null, next = !binary && b ? decodeText(b) : null;
			changes.push({ path, before: binary ? null : old?.slice(0, 4000) ?? null, after: binary ? null : next?.slice(0, 4000) ?? null, truncated: (old?.length ?? 0) > 4000 || (next?.length ?? 0) > 4000, binary, undone: false, ...wikiLineChanges(old, next) });
			blobs[path] = { before: put(a), after: put(b) };
		}
		if (changes.length || skipped.length) this.persist(cwd, [...this.history(cwd), { id: randomUUID(), at: Date.now(), author, ...attribution, title: title.slice(0, 300), changes, blobs, skipped }]);
		this.invalidate(cwd);
	}
	async begin(cwd: string): Promise<Snapshot> {
		const key = this.key(cwd); if (this.busy(cwd)) throw new Error("Wait for the current Wiki request to finish");
		this.active.add(key);
		try { return await this.snapshot(cwd); } catch (e) { this.active.delete(key); throw e; }
	}
	async finish(cwd: string, before: Snapshot, title: string, attribution: RevisionAttribution = {}) {
		try { this.record(cwd, before, await this.snapshot(cwd), "pi", title, attribution); } finally { this.active.delete(this.key(cwd)); }
	}
	cancel(cwd: string) { this.active.delete(this.key(cwd)); }
	private newPath(cwd: string, path: string) {
		path = path.replaceAll("\\", "/");
		if (!path || path.split("/").some(part => !part || part === "." || part === ".." || /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error("Invalid file name");
		const absolute = wikiPath(cwd, path);
		requireWritable(cwd, absolute);
		return { path, absolute };
	}
	createFile(cwd: string, path: string) {
		if (this.busy(cwd)) throw new Error("Wait for the current Wiki request to finish");
		// Accept portable relative paths; parent directories must already exist.
		const target = this.newPath(cwd, path);
		// Exclusive creation also rejects existing files and symlinks without truncating them.
		const content = notebookPath(path) ? emptyNotebook() : "";
		writeFileSync(target.absolute, content, { flag: "wx" });
		path = target.path;
		this.record(cwd, { files: new Map(), skipped: [] }, { files: new Map([[path, Buffer.from(content)]]), skipped: [] }, "user", path);
		return { path };
	}
	createDirectory(cwd: string, path: string) {
		if (this.busy(cwd)) throw new Error("Wait for the current Wiki request to finish");
		const target = this.newPath(cwd, path);
		mkdirSync(target.absolute);
		this.invalidate(cwd);
		return { path: target.path };
	}
	private deletionPath(cwd: string) {
		const data = realpathSync(this.dataDir);
		return (path: string, content?: Buffer) => {
			const target = this.newPath(cwd, path);
			if (target.path !== path || path.split("/").some(part => IGNORED.has(part) || TRAVERSAL_IGNORED_DIRS.has(part))
				|| target.absolute === data || target.absolute.startsWith(data + sep) || data.startsWith(target.absolute + sep)) {
				throw new WikiHistoryError("deletion_protected", "This folder contains files Wiki cannot delete");
			}
			if (content) requireWritable(cwd, target.absolute, content);
			return target.absolute;
		};
	}
	deletionPreview(cwd: string, path: string, kind: "file" | "directory") {
		return inspectDeletion(path, kind, this.deletionPath(cwd), MAX_SNAPSHOT).preview;
	}
	deleteEntry(cwd: string, path: string, kind: "file" | "directory", expectedVersion?: string) {
		if (this.busy(cwd)) throw new Error("Wait for the current Wiki request to finish");
		const writable = this.deletionPath(cwd);
		const { entries, preview: { version, ...deletion } } = inspectDeletion(path, kind, writable, MAX_SNAPSHOT);
		if (expectedVersion !== undefined && version !== expectedVersion) throw new WikiHistoryError("deletion_changed", "Deletion selection changed");
		const revision: StoredRevision = {
			id: randomUUID(), at: Date.now(), author: "user", title: path, deletion,
			changes: [], skipped: [], blobs: Object.create(null), directories: [],
		};
		for (const entry of entries) {
			if (entry.data) revision.blobs[entry.path] = { before: this.putBlob(cwd, entry.data), after: null, mode: entry.mode };
			else revision.directories!.push({ path: entry.path, mode: entry.mode });
		}
		// A complete, durable recovery record must exist before the first unlink.
		this.persist(cwd, [...this.history(cwd), revision]);
		try { removeBackedUpEntries(entries, writable); }
		finally { this.invalidate(cwd); }
		return { path };
	}
	write(cwd: string, path: string, text: string, version: string, agent?: RevisionAttribution) {
		if (this.busy(cwd)) throw new Error("Wait for the current Wiki request to finish");
		const abs = wikiPath(cwd, path), next = Buffer.from(text);
		requireWritable(cwd, abs, next);
		const data = readFileSync(abs);
		if (data.length > fileLimit(path) || next.length > fileLimit(path) || !looksLikeText(data) || !Buffer.from(decodeText(data)).equals(data)) throw new Error("File is read-only");
		if (hash(data) !== version) throw new WikiConflictError("File changed on disk; reload before saving");
		if (notebookPath(path)) readNotebook(text);
		const mode = statSync(abs).mode;
		const replace = (value: Buffer) => {
			const temporary = join(dirname(abs), ".omp-wiki-" + randomUUID());
			try { writeFileSync(temporary, value, { flag: "wx", mode }); renameSync(temporary, abs); }
			finally { rmSync(temporary, { force: true }); }
		};
		replace(next);
		try { this.record(cwd, { files: new Map([[path, data]]), skipped: [] }, { files: new Map([[path, next]]), skipped: [] }, agent ? "omp" : "user", path, agent); }
		catch (error) { if (readFileSync(abs).equals(next)) replace(data); this.invalidate(cwd); throw error; }
	}
	/** Inspect the same portable Markdown target both before approval and at commit. */
	knowledgeDocument(cwd: string, path: string, skillFiles: readonly string[] = []) {
		if (!/\.(?:md|markdown)$/i.test(path)) throw new Error("Knowledge entries must be Markdown files");
		const target = this.newPath(cwd, path);
		if (!statSync(dirname(target.absolute)).isDirectory() || realpathSync(dirname(target.absolute)) !== dirname(target.absolute)) throw new Error("Knowledge entries require a real parent directory");
		if (/(?:^|[\\/])(?:\.pi|\.claude|\.agents)[\\/]skills(?:[\\/]|$)/i.test(target.absolute) || basename(target.absolute).toLowerCase() === "skill.md") throw new Error("This knowledge target is read-only");
		for (const skill of skillFiles) {
			const directorySkill = basename(skill).toLowerCase() === "skill.md";
			const fromSkill = relative(directorySkill ? dirname(skill) : skill, target.absolute);
			if (!fromSkill || directorySkill && !isAbsolute(fromSkill) && fromSkill !== ".." && !fromSkill.startsWith(".." + sep)) throw new Error("Skill resources are read-only");
		}
		// A library can itself point inside a Skill directory or immutable evidence export.
		for (let directory = dirname(target.absolute); ; directory = dirname(directory)) {
			if (existsSync(join(directory, "SKILL.md")) || basename(directory) === "evidence" && skipTraversalDirectory(dirname(directory), "evidence")) throw new Error("This knowledge target is read-only");
			if (directory === dirname(directory)) break;
		}
		const stat = lstatSync(target.absolute, { throwIfNoEntry: false });
		if (!stat) return { ...target, current: null };
		if (!stat.isFile() || stat.size > MAX_FILE) throw new Error("File is read-only");
		const current = readFileSync(target.absolute);
		if (current.length > MAX_FILE || !looksLikeText(current) || !Buffer.from(decodeText(current)).equals(current)) throw new Error("File is read-only");
		return { ...target, current };
	}
	writeKnowledgeDocument(cwd: string, path: string, text: string, expectedVersion: string | null, attribution: RevisionAttribution = {}, skillFiles: readonly string[] = []): { status: "created" | "updated" | "unchanged"; version: string; diskWritten: boolean; warnings: string[] } {
		if (this.busy(cwd)) throw new Error("Wait for the current Wiki request to finish");
		const { absolute, path: normalizedPath, current } = this.knowledgeDocument(cwd, path, skillFiles);
		path = normalizedPath;
		const next = Buffer.from(text, "utf8");
		if (next.length > MAX_FILE || !looksLikeText(next) || !Buffer.from(decodeText(next)).equals(next)) throw new Error("Knowledge entries must be complete UTF-8 text");
		if ((current ? hash(current) : null) !== expectedVersion) throw new WikiConflictError("File changed on disk; reload before saving");
		if (current?.equals(next)) return { status: "unchanged", version: hash(next), diskWritten: false, warnings: [] };
		if (expectedVersion === null) {
			if (!statSync(dirname(absolute)).isDirectory()) throw new Error("Parent directory must already exist");
			writeFileSync(absolute, next, { flag: "wx" });
		} else {
			const temporary = `${absolute}.${process.pid}.${randomUUID()}.tmp`;
			try {
				writeFileSync(temporary, next, { mode: statSync(absolute).mode });
				const latest = readFileSync(absolute);
				if (hash(latest) !== expectedVersion || lstatSync(absolute).isSymbolicLink()) throw new WikiConflictError("File changed during approval; save was not written");
				renameSync(temporary, absolute);
			} finally { rmSync(temporary, { force: true }); }
		}
		const warnings: string[] = [];
		try {
			this.record(cwd, { files: new Map(current ? [[path, current]] : []), skipped: [] }, { files: new Map([[path, next]]), skipped: [] }, "pi", `Learn: ${path}`, attribution);
		} catch (error) { warnings.push(`Knowledge was written, but its Wiki history could not be updated: ${(error as Error).message}`); }
		try { this.invalidate(cwd); } catch (error) { warnings.push(`Knowledge was written, but its index could not be invalidated: ${(error as Error).message}`); }
		return { status: expectedVersion === null ? "created" : "updated", version: hash(next), diskWritten: true, warnings };
	}
	change(cwd: string, id: string, path: string): WikiChange {
		const revision = this.history(cwd).find(r => r.id === id), change = revision?.changes.find(c => c.path === path);
		if (!revision || !change) throw new Error("Change record not found");
		const blobs = revision.blobs[path];
		return { ...change, before: !change.binary && blobs.before ? decodeText(readFileSync(join(this.folder(cwd), "blobs", blobs.before))) : null, after: !change.binary && blobs.after ? decodeText(readFileSync(join(this.folder(cwd), "blobs", blobs.after))) : null, truncated: false };
	}
	restore(cwd: string, id: string, undo: boolean, path?: string, asCopy = false) {
		if (this.busy(cwd)) throw new Error("Wait for the current Wiki request to finish");
		const records = this.history(cwd), revision = records.find(r => r.id === id);
		if (!revision) throw new Error("Change record not found");
		if (revision.deletion) {
			const deletion = revision.deletion;
			if (!undo || deletion.restoredPath || (path && path !== deletion.path)) throw new Error("Restore a deletion once, as a single unit");
			const directory = join(this.folder(cwd), "blobs");
			try {
				restoreDeletion(deletion, { blobs: revision.blobs, directories: revision.directories ?? [] }, asCopy, this.deletionPath(cwd),
					id => readFileSync(join(directory, id)), target => {
						deletion.restoredPath = target;
						this.persist(cwd, records);
					});
			} finally { this.invalidate(cwd); }
			return;
		}
		const changes = revision.changes.filter(c => (!path || c.path === path) && c.undone !== undo);
		const writes = changes.map(c => {
			const abs = wikiPath(cwd, c.path), blob = revision.blobs[c.path];
			const current = existsSync(abs) ? readFileSync(abs) : null;
			if ((current ? hash(current) : null) !== (undo ? blob.after : blob.before)) throw new Error(`File changed since this request: ${c.path}`);
			const target = undo ? blob.before : blob.after;
			const next = target ? readFileSync(join(this.folder(cwd), "blobs", target)) : null;
			requireWritable(cwd, abs, next);
			return { abs, current, next, c };
		});
		const done: typeof writes = [];
		try {
			for (const w of writes) { if (w.next === null) rmSync(w.abs); else { mkdirSync(dirname(w.abs), { recursive: true }); writeFileSync(w.abs, w.next); } done.push(w); }
			for (const w of writes) w.c.undone = undo;
			this.persist(cwd, records);
		} catch (error) {
			for (const w of done.reverse()) { if (w.current === null) rmSync(w.abs, { force: true }); else writeFileSync(w.abs, w.current); }
			throw error;
		} finally { this.invalidate(cwd); }
	}
}
