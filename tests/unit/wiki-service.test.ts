import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WikiService, WikiConflictError, wikiPath } from "../../server/wiki-service.js";
import { wikiMetadata, resolveWikiLink, explicitWikiFilePath, wikiReferences, wikiLinkIndex } from "../../server/wiki-links.js";
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
	const root = mkdtempSync(join(tmpdir(), "pi-wiki-unit-")); roots.push(root);
	const cwd = join(root, "workspace"); mkdirSync(cwd);
	const service = new WikiService(join(root, "history"));
	writeFileSync(join(cwd, "index.md"), "---\ntags: [knowledge, 中文]\n---\n# Welcome\n\nSee [[notes]] and [code](main.ts).\n");
	writeFileSync(join(cwd, "notes.md"), "# Notes\n\n#knowledge searchable text\n");
	writeFileSync(join(cwd, "main.ts"), "const limit = 2;\n");
	return { root, cwd, service };
}
describe("Wiki workspace", () => {
	it.each([
		["a\na\n", "a\na\na\n", 1, 0],
		["a\nb\na\n", "b\na\na\n", 1, 1],
		["a\nb\n", "b\na\n", 1, 1],
		["x\n", "x", 1, 1],
		["", "\n", 1, 0],
		["x\n".repeat(2000), "y\n".repeat(2000), 2000, 2000],
	])("counts line changes with order, multiplicity and final newlines (%#)", async (before, after, additions, deletions) => {
		const { cwd, service } = fixture();
		writeFileSync(join(cwd, "index.md"), before);
		service.write(cwd, "index.md", after, (await service.documentContent(cwd, "index.md")).version);
		const revision = (await service.state(cwd)).revisions[0];
		expect(revision.changes[0]).toMatchObject({ additions, deletions });
		if (before.length >= 4000) expect(revision.changes[0].approximate).toBe(true);
		service.restore(cwd, revision.id, true);
		expect(readFileSync(join(cwd, "index.md"), "utf8")).toBe(before);
	});
	it("restores a deleted subtree from history after restart, including empty folders and binary files", async () => {
		const { root, cwd, service } = fixture();
		mkdirSync(join(cwd, "notes/nested/empty"), { recursive: true });
		writeFileSync(join(cwd, "notes/nested/text.md"), "段落\r\n\r\n");
		writeFileSync(join(cwd, "notes/picture.png"), Buffer.from([0,1,2,255]));
		writeFileSync(join(cwd, "notes/empty.md"), "");
		const preview = service.deletionPreview(cwd, "notes", "directory");
		expect(preview).toMatchObject({ files: 3, folders: 3, bytes: 14 });
		service.deleteEntry(cwd, "notes", "directory", preview.version);
		expect(existsSync(join(cwd, "notes"))).toBe(false);
		const reloaded = new WikiService(join(root, "history"));
		const revision = (await reloaded.state(cwd)).revisions[0];
		expect(revision.deletion).toMatchObject({ path: "notes", files: 3, folders: 3 });
		expect(revision).not.toHaveProperty("blobs");
		expect(revision).not.toHaveProperty("directories");
		expect(() => reloaded.restore(cwd, revision.id, true, "notes/nested/text.md")).toThrow();
		reloaded.restore(cwd, revision.id, true);
		expect(existsSync(join(cwd, "notes/nested/empty"))).toBe(true);
		expect(readFileSync(join(cwd, "notes/nested/text.md"), "utf8")).toBe("段落\r\n\r\n");
		expect(readFileSync(join(cwd, "notes/picture.png"))).toEqual(Buffer.from([0,1,2,255]));
		expect(readFileSync(join(cwd, "notes/empty.md")).length).toBe(0);
		expect((await reloaded.state(cwd)).revisions[0].deletion?.restoredPath).toBe("notes");
		writeFileSync(join(cwd, "notes/new.txt"), "keep");
		expect(() => reloaded.restore(cwd, revision.id, false)).toThrow();
		expect(readFileSync(join(cwd, "notes/new.txt"), "utf8")).toBe("keep");
	});
	it("keeps a committed restoration when stale blob cleanup is obstructed", async () => {
		const { root, cwd, service } = fixture();
		service.deleteEntry(cwd, "notes.md", "file");
		const { id } = (await service.state(cwd)).revisions[0];
		const history = join(root, "history");
		const unrelated = join(history, readdirSync(history)[0], "blobs", "other-data");
		mkdirSync(unrelated);
		service.restore(cwd, id, true);
		expect(readFileSync(join(cwd, "notes.md"), "utf8")).toContain("searchable text");
		expect((await service.state(cwd)).revisions[0].deletion?.restoredPath).toBe("notes.md");
		expect(existsSync(unrelated)).toBe(true);
	});
	it("does not replace a reused name and only restores a sibling copy on explicit request", async () => {
		const { cwd, service } = fixture();
		service.deleteEntry(cwd, "notes.md", "file");
		const { id } = (await service.state(cwd)).revisions[0];
		writeFileSync(join(cwd, "notes.md"), "new");
		writeFileSync(join(cwd, "notes (1).md"), "older");
		expect(() => service.restore(cwd, id, true)).toThrow(/already exists/);
		service.restore(cwd, id, true, undefined, true);
		expect(readFileSync(join(cwd, "notes.md"), "utf8")).toBe("new");
		expect(readFileSync(join(cwd, "notes (1).md"), "utf8")).toBe("older");
		expect(readFileSync(join(cwd, "notes (2).md"), "utf8")).toBe("# Notes\n\n#knowledge searchable text\n");
		mkdirSync(join(cwd, "empty"));
		service.deleteEntry(cwd, "empty", "directory");
		const empty = (await service.state(cwd)).revisions[0];
		mkdirSync(join(cwd, "empty"));
		expect(() => service.restore(cwd, empty.id, true)).toThrow(/already exists/);
		service.restore(cwd, empty.id, true, undefined, true);
		expect(existsSync(join(cwd, "empty (1)"))).toBe(true);
	});
	it("refuses changed and unbacked deletes, and revalidates restored parents", async () => {
		const { root, cwd, service } = fixture();
		mkdirSync(join(cwd, "group"));
		writeFileSync(join(cwd, "group/doc.md"), "before");
		const preview = service.deletionPreview(cwd, "group", "directory");
		writeFileSync(join(cwd, "group/doc.md"), "during");
		expect(() => service.deleteEntry(cwd, "group", "directory", preview.version)).toThrow(/changed/);
		expect(readFileSync(join(cwd, "group/doc.md"), "utf8")).toBe("during");
		service.deleteEntry(cwd, "group/doc.md", "file");
		const {id} = (await service.state(cwd)).revisions[0];
		rmSync(join(cwd, "group"), { recursive: true });
		mkdirSync(join(cwd, "destination"));
		symlinkSync(join(cwd, "destination"), join(cwd, "group"), "junction");
		expect(() => service.restore(cwd, id, true)).toThrow(/read-only/);
		expect(existsSync(join(cwd, "destination/doc.md"))).toBe(false);
		rmSync(join(root, "history"), { recursive: true });
		writeFileSync(join(root, "history"), "blocked");
		expect(() => service.deleteEntry(cwd, "notes.md", "file")).toThrow();
		expect(existsSync(join(cwd, "notes.md"))).toBe(true);
	});
	it("opens library symlinks as previews and never replaces or writes through them, including during undo", async () => {
		const { cwd, service } = fixture();
		mkdirSync(join(cwd, "real"));
		writeFileSync(join(cwd, "real/page.md"), "original");
		symlinkSync("real/page.md", join(cwd, "alias.md"));
		symlinkSync(join(cwd, "real"), join(cwd, "via"), process.platform === "win32" ? "junction" : "dir");
		for (const path of ["alias.md", "via/page.md"]) {
			const doc = await service.documentContent(cwd, path);
			expect(doc).toMatchObject({ editable: false, text: "original", entry: { symlink: true }, sourcePath: "real/page.md" });
			expect(() => service.write(cwd, path, "edited", doc.version)).toThrow(/read-only/);
		}
		expect(() => service.createFile(cwd, "via/new.md")).toThrow(/read-only/);
		expect(() => service.deleteEntry(cwd, "via/page.md", "file")).toThrow(/read-only/);
		const path = "real/page.md", { version } = await service.documentContent(cwd, path);
		service.write(cwd, path, "saved", version);
		const id = (await service.state(cwd)).revisions[0].id;
		rmSync(join(cwd, path));
		writeFileSync(join(cwd, "new.md"), "saved");
		symlinkSync("../new.md", join(cwd, path));
		expect(() => service.restore(cwd, id, true)).toThrow(/read-only/);
		expect(readFileSync(join(cwd, "new.md"), "utf8")).toBe("saved");
	});
	it("searches file names and full text independently and marks capped results", async () => {
		const { cwd, service } = fixture();
		writeFileSync(join(cwd, "name-only.md"), "different term\n".repeat(6));
		expect((await service.search(cwd, "name-only", "body")).results).toHaveLength(0);
		expect((await service.search(cwd, "different", "name")).results).toHaveLength(0);
		expect((await service.search(cwd, "name-only", "name")).results).toMatchObject([{ path: "name-only.md", nameMatch: true }]);
		expect((await service.search(cwd, "different", "body")).limited).toBe(true);
	});
	it("opens large notebooks, searches only sources, and protects external edits", async () => {
		const { cwd, service } = fixture();
		const path = "example.ipynb";
		service.createFile(cwd, path);
		const blank = await service.documentContent(cwd, path);
		const book = JSON.parse(blank.text!);
		book.cells[0].source = ["source-only-match"];
		book.cells[0].outputs = [{ output_type: "stream", name: "stdout", text: "output-only-match" + "x".repeat(2200000) }];
		service.write(cwd, path, JSON.stringify(book), blank.version);
		const saved = await service.documentContent(cwd, path);
		expect(saved.editable).toBe(true);
		expect((await service.index(cwd)).texts.has(path)).toBe(false);
		expect((await service.search(cwd, "source-only-match")).results[0].path).toBe(path);
		expect((await service.search(cwd, "output-only-match")).results).toEqual([]);
		writeFileSync(join(cwd,path), blank.text!);
		expect(() => service.write(cwd,path,saved.text!,saved.version)).toThrow(WikiConflictError);
		expect(() => service.write(cwd,path,"broken",blank.version)).toThrow();
		expect(readFileSync(join(cwd,path),"utf8")).toBe(blank.text);
	});
	it("applies the knowledge archive policy to previews, edits, deletions, creation and history only for declared imports", async () => {
		const { cwd, service } = fixture();
		const path = "knowledge/manifest.json", evidence = "knowledge/evidence/doc.md";
		mkdirSync(join(cwd, "knowledge/evidence"), { recursive: true });
		writeFileSync(join(cwd, path), "{}");
		writeFileSync(join(cwd, evidence), "old");
		const file = await service.documentContent(cwd, path);
		expect(file.editable).toBe(true);
		service.write(cwd, path, '{"ordinary":true}', file.version);
		service.write(cwd, evidence, "new", (await service.documentContent(cwd, evidence)).version);
		const id = (await service.state(cwd)).revisions[0].id;
		const marker = JSON.stringify({ kind: "pi-harness-knowledge", version: 1, evidenceDirectory: "evidence" });
		writeFileSync(join(cwd, path), marker);
		const manifest = await service.documentContent(cwd, path);
		expect(manifest).toMatchObject({ editable: false, readOnlyReason: "manifest" });
		expect(await service.documentContent(cwd, evidence)).toMatchObject({ editable: false, readOnlyReason: "evidence" });
		expect(() => service.write(cwd, path, "{}", manifest.version)).toThrow(/read-only/);
		expect(() => service.createFile(cwd, "knowledge/evidence/new.md")).toThrow(/read-only/);
		expect(() => service.restore(cwd, id, true)).toThrow(/read-only/);
		expect(() => service.deleteEntry(cwd, path, "file")).toThrow(/read-only/);
		expect(readFileSync(join(cwd, evidence), "utf8")).toBe("new");
		rmSync(join(cwd, "knowledge/evidence"), { recursive: true });
		expect(() => service.deleteEntry(cwd, "knowledge", "directory")).toThrow(/read-only/);
		expect(readFileSync(join(cwd, path), "utf8")).toBe(marker);
	});
	it("does not undo only the manifest of an ingestion while retaining its archived evidence", async () => {
		const { cwd, service } = fixture();
		const before = await service.begin(cwd);
		mkdirSync(join(cwd, "knowledge/evidence"), { recursive: true });
		mkdirSync(join(cwd, "knowledge/wiki"), { recursive: true });
		const manifest = JSON.stringify({ kind: "pi-harness-knowledge", version: 1, evidenceDirectory: "evidence" });
		writeFileSync(join(cwd, "knowledge/manifest.json"), manifest);
		writeFileSync(join(cwd, "knowledge/evidence/original.md"), "source bytes");
		writeFileSync(join(cwd, "knowledge/wiki/concept.md"), "generated knowledge");
		await service.finish(cwd, before, "Import knowledge");
		const revision = (await service.state(cwd)).revisions[0];
		expect(() => service.restore(cwd, revision.id, true)).toThrow(/versioned evidence/);
		expect(readFileSync(join(cwd, "knowledge/manifest.json"), "utf8")).toBe(manifest);
		expect(readFileSync(join(cwd, "knowledge/wiki/concept.md"), "utf8")).toBe("generated knowledge");
		expect(readFileSync(join(cwd, "knowledge/evidence/original.md"), "utf8")).toBe("source bytes");
	});
	it("resolves explicit evidence links without requiring index membership", () => {
		expect(explicitWikiFilePath("knowledge/wiki/references/source.md", "../../evidence/source/original.pdf#page=2")).toBe("knowledge/evidence/source/original.pdf");
		expect(explicitWikiFilePath("knowledge/wiki/index.md", "./references/%E4%B8%AD%E6%96%87.md")).toBe("knowledge/wiki/references/中文.md");
		for (const target of ["../../outside.md", "../%00bad.pdf", "https://example.com/file.pdf", "//host/file.pdf", "../C:/outside.pdf", "unknown.md", "./folder", "%xx"]) expect(explicitWikiFilePath("index.md", target)).toBeUndefined();
	});
	it("keeps portable knowledge evidence browsable without indexing or snapshotting duplicate sources", async () => {
		const { cwd, service } = fixture();
		mkdirSync(join(cwd, "knowledge/evidence/source"), { recursive: true });
		mkdirSync(join(cwd, "knowledge/wiki"), { recursive: true });
		mkdirSync(join(cwd, "research/evidence"), { recursive: true });
		writeFileSync(join(cwd, "knowledge/manifest.json"), JSON.stringify({ kind: "pi-harness-knowledge", version: 1, evidenceDirectory: "evidence" }));
		writeFileSync(join(cwd, "knowledge/evidence/source/original.md"), "# Archived raw evidence");
		writeFileSync(join(cwd, "knowledge/wiki/concept.md"), "---\ntype: Concept\n---\n# Published concept");
		writeFileSync(join(cwd, "research/evidence/notes.md"), "# Ordinary evidence stays searchable");
		const index = await service.index(cwd);
		expect(index.texts.has("knowledge/evidence/source/original.md")).toBe(false);
		expect(index.texts.has("knowledge/wiki/concept.md")).toBe(true);
		expect(index.texts.has("research/evidence/notes.md")).toBe(true);
		const evidence = await service.documentContent(cwd, "knowledge/evidence/source/original.md");
		expect(evidence.text).toContain("Archived raw evidence");
		expect(evidence.editable).toBe(false);
		expect(() => service.write(cwd, "knowledge/evidence/source/original.md", "replacement", evidence.version)).toThrow(/read-only/);
		expect((await service.directory(cwd, "knowledge")).entries.some(e => e.path === "knowledge/evidence")).toBe(true);
		const snapshot = await service.begin(cwd);
		expect(snapshot.files.has("knowledge/evidence/source/original.md")).toBe(false);
		expect(snapshot.files.has("research/evidence/notes.md")).toBe(true);
		service.cancel(cwd);
		writeFileSync(join(cwd, "knowledge/manifest.json"), "{}");
		expect((await service.index(cwd, true)).texts.has("knowledge/evidence/source/original.md")).toBe(true);
	});
	it("creates empty files exclusively and records undo/redo without overwriting", async () => {
		const { cwd, service } = fixture();
		mkdirSync(join(cwd, "docs"));
		expect(service.createFile(cwd, "docs\\中文.md")).toEqual({ path: "docs/中文.md" });
		expect(readFileSync(join(cwd, "docs/中文.md"), "utf8")).toBe("");
		expect(() => service.createFile(cwd, "docs/中文.md")).toThrow();
		expect(() => service.createFile(cwd, "notes.md")).toThrow();
		expect(readFileSync(join(cwd, "notes.md"), "utf8")).toContain("# Notes");
		const state = await service.state(cwd);
		expect(state.entries.some(entry => entry.path === "docs/中文.md")).toBe(true);
		const revision = state.revisions[0];
		expect(revision.changes[0]).toMatchObject({ path: "docs/中文.md", before: null, after: "" });
		service.restore(cwd, revision.id, true);
		expect(existsSync(join(cwd, "docs/中文.md"))).toBe(false);
		service.restore(cwd, revision.id, false);
		expect(readFileSync(join(cwd, "docs/中文.md"), "utf8")).toBe("");
	});
	it("rejects unsafe creation paths, absent parents and external symlinks", async () => {
		const { cwd, root, service } = fixture();
		for (const path of ["", "../outside.md", "/absolute.md", "C:\\outside.md", "missing/note.md", "con.txt", "note.", "a\0b", "a//b"]) expect(() => service.createFile(cwd, path)).toThrow();
		mkdirSync(join(root, "outside"));
		symlinkSync(join(root, "outside"), join(cwd, "linked"), process.platform === "win32" ? "junction" : "dir");
		expect(() => service.createFile(cwd, "linked/new.md")).toThrow(/outside/);
		expect(existsSync(join(root, "outside/new.md"))).toBe(false);
		await service.begin(cwd);
		expect(() => service.createFile(cwd, "busy.md")).toThrow(/finish/);
		service.cancel(cwd);
	});
	it("persists request/reply attribution only for actual Pi changes", async () => {
		const { cwd, root, service } = fixture();
		const before = await service.begin(cwd);
		writeFileSync(join(cwd, "notes.md"), "# Changed\n");
		const attribution = { conversationId: "wiki-session", requestId: "request", assistantTimestamp: 1234 };
		await service.finish(cwd, before, "Edit notes", attribution);
		const reloaded = new WikiService(join(root, "history"));
		expect((await reloaded.state(cwd)).revisions[0]).toMatchObject(attribution);
		const unchanged = await service.begin(cwd);
		await service.finish(cwd, unchanged, "hello", { ...attribution, requestId: "hello" });
		expect((await service.state(cwd)).revisions).toHaveLength(1);
		const doc = await service.documentContent(cwd, "notes.md");
		writeFileSync(join(cwd, "notes.md"), "External");
		expect(() => service.write(cwd, "notes.md", "Mine", doc.version)).toThrow(WikiConflictError);
		expect(readFileSync(join(cwd, "notes.md"), "utf8")).toBe("External");
	});

	it("background indexing and undo snapshots skip worktree copies and Python dependencies", async () => {
		const { cwd, service } = fixture();
		const ignored = [".claude/worktrees/copy", ".venv/lib", "services/runner/.venv/lib", "src/__pycache__", ".pytest_cache"];
		for (const path of ignored) {
			mkdirSync(join(cwd, path), { recursive: true });
			writeFileSync(join(cwd, path, "oversized.md"), Buffer.alloc(2 * 1024 * 1024 + 1));
		}
		mkdirSync(join(cwd, ".claude/skills"), { recursive: true });
		writeFileSync(join(cwd, ".claude/skills/guide.md"), "# Keep workspace skills");
		writeFileSync(join(cwd, ".claude/worktrees/copy/note.md"), "# Copy content");
		const index = await service.index(cwd);
		expect(index.status).toMatchObject({ indexed: 4, total: 4, totalIsLowerBound: false, issues: [] });
		expect(index.texts.has(".claude/skills/guide.md")).toBe(true);
		const snapshot = await service.begin(cwd);
		expect(snapshot.files.size).toBe(4);
		expect(snapshot.skipped).toEqual([]);
		service.cancel(cwd);
		// Exclusion is only for automatic traversal; explicit browsing still works.
		expect((await service.directory(cwd, ".claude")).entries.some(e => e.path === ".claude/worktrees")).toBe(true);
		expect((await service.documentContent(cwd, ".claude/worktrees/copy/note.md")).text).toBe("# Copy content");
		expect((await service.index(join(cwd, ".claude/worktrees/copy"))).texts.has("note.md")).toBe(true);
	});

	it("snapshot traversal excludes history, symlinks and oversized files", async () => {
		const { cwd, root } = fixture();
		const data = join(cwd, "history");
		const service = new WikiService(data);
		writeFileSync(join(data, "private.txt"), "history must not snapshot itself");
		writeFileSync(join(cwd, "large.bin"), Buffer.alloc(2 * 1024 * 1024 + 1));
		writeFileSync(join(root, "outside.txt"), "outside");
		symlinkSync(join(root, "outside.txt"), join(cwd, "link.txt"));
		const snapshot = await service.begin(cwd);
		expect(snapshot.files.has("history/private.txt")).toBe(false);
		expect(snapshot.files.has("link.txt")).toBe(false);
		expect(snapshot.files.has("large.bin")).toBe(false);
		expect(snapshot.files.has("index.md")).toBe(true);
		expect(snapshot.skipped).toEqual(expect.arrayContaining(["large.bin", "link.txt"]));
		service.cancel(cwd);
	});
	it("captures fresh undo bytes without building a Markdown index before sending", async () => {
		const { cwd, service } = fixture();
		await service.index(cwd);
		writeFileSync(join(cwd, "new.md"), "new before request");
		const index = vi.spyOn(service, "index").mockRejectedValue(new Error("slow index must not delay prompt"));
		const before = await service.begin(cwd);
		expect(before.files.get("new.md")?.toString()).toBe("new before request");
		writeFileSync(join(cwd, "new.md"), "changed by request");
		await service.finish(cwd, before, "hello");
		expect(index).not.toHaveBeenCalled();
		index.mockRestore();
		const history = await service.state(cwd);
		service.restore(cwd, history.revisions[0].id, true);
		expect(readFileSync(join(cwd, "new.md"), "utf8")).toBe("new before request");
	});

	it("reads editable content without waiting for an index and keeps references separate", async () => {
		const { cwd, service } = fixture();
		const original = service.index.bind(service);
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		const index = vi.spyOn(service, "index").mockImplementation(async () => { await gate; return original(cwd); });
		const references = service.documentReferences(cwd, "notes.md");
		const content = await service.documentContent(cwd, "notes.md");
		expect(content.editable).toBe(true);
		expect(content.text).toContain("# Notes");
		expect(index).toHaveBeenCalledTimes(1);
		release();
		expect((await references).backlinks).toHaveLength(1);
	});
	it("coalesces concurrent scans, serves stale cache, and refreshes invalidated references", async () => {
		const { cwd, service } = fixture();
		const [a, b] = await Promise.all([service.index(cwd), service.index(cwd)]);
		expect(a).toBe(b);
		a.at = 0;
		writeFileSync(join(cwd, "notes.md"), "# Changed");
		expect(await service.index(cwd)).toBe(a);
		service.invalidate(cwd);
		writeFileSync(join(cwd, "new.md"), "[[notes]]");
		const fresh = await service.index(cwd, true);
		expect(fresh).not.toBe(a);
		expect((await service.documentReferences(cwd, "notes.md")).backlinks.map(link => link.path)).toEqual(["index.md", "new.md"]);
	});

	it("indexes a large code project without parsing source files as Markdown", async () => {
		const { cwd, service } = fixture();
		// Link-like text in source files used to be parsed and resolved against every path.
		const source = "const doc = '[[notes]] [x](index.md) #tag';\n".repeat(200);
		for (let d = 0; d < 20; d++) { mkdirSync(join(cwd, `src${d}`)); for (let i = 0; i < 100; i++) writeFileSync(join(cwd, `src${d}`, `module${i}.ts`), source); }
		const started = performance.now();
		const state = await service.state(cwd);
		expect(performance.now() - started).toBeLessThan(10000);
		expect(state.entries.find(e => e.path === "src0/module0.ts")).toMatchObject({ kind: "code", tags: [] });
		expect(state.tags.map(t => t.name)).not.toContain("tag");
		expect((await service.documentReferences(cwd, "notes.md")).backlinks.map(link => link.path)).toEqual(["index.md"]);
		expect((await service.search(cwd, "const doc")).results[0].path).toMatch(/^src/);
	}, 30000);

	it("reuses parsed documents across rebuilds and re-parses changed ones", async () => {
		const { cwd, service } = fixture();
		await service.index(cwd);
		writeFileSync(join(cwd, "notes.md"), "# Renamed\n\n#fresh [[index]]\n");
		service.invalidate(cwd);
		const state = await service.state(cwd);
		expect(state.entries.find(e => e.path === "notes.md")).toMatchObject({ title: "Renamed", tags: ["fresh"] });
		expect(state.tags).toContainEqual({ name: "knowledge", count: 1 });
		expect((await service.documentReferences(cwd, "index.md")).backlinks.map(link => link.path)).toEqual(["notes.md"]);
	});

	it("indexes tags, full-text snippets, code references and backlinks", async () => {
		const { cwd, service } = fixture();
		const state = await service.state(cwd);
		expect(state.tags).toContainEqual({ name: "knowledge", count: 2 });
		expect((await service.document(cwd, "notes.md")).backlinks).toEqual([{ path: "index.md", line: 6, snippet: "See [[notes]] and [code](main.ts)." }]);
		expect((await service.document(cwd, "main.ts")).backlinks).toHaveLength(1);
		expect((await service.search(cwd, "searchable")).results[0]).toMatchObject({ path: "notes.md", line: 3 });
	});
	it("records an agent request including creates/deletes and restores individual files and a whole request", async () => {
		const { cwd, service } = fixture();
		const before = await service.begin(cwd);
		writeFileSync(join(cwd, "notes.md"), "changed\n");
		writeFileSync(join(cwd, "new.md"), "created\n");
		rmSync(join(cwd, "main.ts"));
		await service.finish(cwd, before, "change documents");
		const revision = (await service.state(cwd)).revisions[0];
		expect(revision.changes).toHaveLength(3);
		service.restore(cwd, revision.id, true, "notes.md");
		expect(readFileSync(join(cwd, "notes.md"), "utf8")).toContain("# Notes");
		expect(existsSync(join(cwd, "new.md"))).toBe(true);
		service.restore(cwd, revision.id, true);
		expect(existsSync(join(cwd, "new.md"))).toBe(false);
		expect(readFileSync(join(cwd, "main.ts"), "utf8")).toBe("const limit = 2;\n");
		service.restore(cwd, revision.id, false);
		expect(readFileSync(join(cwd, "notes.md"), "utf8")).toBe("changed\n");
		expect(existsSync(join(cwd, "new.md"))).toBe(true);
		expect(existsSync(join(cwd, "main.ts"))).toBe(false);
	});
	it("preflights every file so one later edit prevents a partial bulk undo", async () => {
		const { cwd, service } = fixture();
		const before = await service.begin(cwd);
		writeFileSync(join(cwd, "notes.md"), "first change"); writeFileSync(join(cwd, "main.ts"), "second change");
		await service.finish(cwd, before, "batch");
		const revision = (await service.state(cwd)).revisions[0];
		writeFileSync(join(cwd, "notes.md"), "later external change");
		expect(() => service.restore(cwd, revision.id, true)).toThrow("File changed");
		expect(readFileSync(join(cwd, "main.ts"), "utf8")).toBe("second change");
	});
	it("persists history across restarts and uses optimistic versions for manual saves", async () => {
		const { cwd, root, service } = fixture();
		const doc = await service.document(cwd, "notes.md");
		service.write(cwd, "notes.md", "manual edit", doc.version);
		expect(() => service.write(cwd, "notes.md", "stale edit", doc.version)).toThrow("File changed");
		const restart = new WikiService(join(root, "history"));
		const revision = (await restart.state(cwd)).revisions[0];
		expect(revision.author).toBe("user"); restart.restore(cwd, revision.id, true);
		expect(readFileSync(join(cwd, "notes.md"), "utf8")).toContain("# Notes");
	});
	it("pages large directories without losing entries and keeps non-indexed folders browsable", async () => {
		const { cwd, service } = fixture();
		mkdirSync(join(cwd, "many"));
		for (let i = 0; i < 505; i++) writeFileSync(join(cwd, "many", `${i}.txt`), "same");
		const first = await service.directory(cwd, "many"), second = await service.directory(cwd, "many", first.nextOffset);
		expect(first.entries).toHaveLength(500); expect(second.entries).toHaveLength(5);
		expect(new Set([...first.entries, ...second.entries].map(e => e.path)).size).toBe(505);
		expect(second.nextOffset).toBeUndefined();
	});
	it("refuses traversal, symlink escape and dangling link writes", async () => {
		const { cwd, root, service } = fixture();
		writeFileSync(join(root, "secret"), "outside");
		expect(() => wikiPath(cwd, "../secret")).toThrow("outside");
		symlinkSync(join(root, "secret"), join(cwd, "escape"));
		await expect(service.document(cwd, "escape")).rejects.toThrow("outside");
		symlinkSync(join(root, "missing"), join(cwd, "dangling"));
		expect(() => wikiPath(cwd, "dangling")).toThrow("symbolic");
	});
	it("preserves binary bytes and refuses concurrent wiki mutations", async () => {
		const { cwd, service } = fixture();
		writeFileSync(join(cwd, "data.bin"), Buffer.from([0, 255, 4]));
		const before = await service.begin(cwd);
		await expect(service.begin(cwd)).rejects.toThrow("Wait");
		expect(() => service.write(cwd, "notes.md", "change", "version")).toThrow("Wait");
		writeFileSync(join(cwd, "data.bin"), Buffer.from([0, 254, 5]));
		await service.finish(cwd, before, "binary");
		const revision = (await service.state(cwd)).revisions[0];
		expect(revision.changes[0].binary).toBe(true);
		service.restore(cwd, revision.id, true);
		expect(readFileSync(join(cwd, "data.bin"))).toEqual(Buffer.from([0, 255, 4]));
	});
});
describe("Wiki metadata and link resolution", () => {
	it("resolves the same file for forward links and backlinks when a directory has its name", async () => {
		const { service, cwd } = fixture();
		mkdirSync(join(cwd, "guide"));
		writeFileSync(join(cwd, "guide.markdown"), "# Book");
		writeFileSync(join(cwd, "page.md"), "[[guide#Heading]]\n\n[[notes]]");
		mkdirSync(join(cwd, "notes"));
		expect((await service.documentReferences(cwd, "notes.md")).backlinks.map(b => b.path)).toEqual(expect.arrayContaining(["index.md", "page.md"]));
		expect((await service.documentReferences(cwd, "guide.markdown")).backlinks).toMatchObject([{ path: "page.md", line: 1 }]);
		const paths = ["a/guide.md", "b/guide.markdown", "only.markdown"];
		expect(resolveWikiLink("index.md", "guide", paths)).toBeUndefined();
		expect(resolveWikiLink("index.md", "guide.markdown", paths)).toBe("b/guide.markdown");
		expect(resolveWikiLink("a/doc.md", "guide.markdown", paths)).toBe("b/guide.markdown");
		expect(resolveWikiLink("a/doc.md", "../b/guide", paths)).toBe("b/guide.markdown");
		expect(resolveWikiLink("a/doc.md", "only", paths)).toBe("only.markdown");
		expect(resolveWikiLink("index.md", "../only", paths)).toBeUndefined();
	});
	it("ignores tags in fences and resolves adjacent files before globally unique names", () => {
		expect(wikiMetadata('---\ntags:\n  - 中文\n  - test\n---\n# Title\n#inline\n```py\n#hidden\n```').tags).toEqual(["中文", "test", "inline"]);
		const files = ["a/notes.md", "b/notes.md", "unique.md"];
		expect(resolveWikiLink("a/index.md", "notes#section", files)).toBe("a/notes.md");
		expect(resolveWikiLink("index.md", "notes", files)).toBeUndefined();
		expect(resolveWikiLink("a/index.md", "unique", files)).toBe("unique.md");
		const index = wikiLinkIndex(files);
		for (const [source, target] of [["a/index.md", "notes#section"], ["index.md", "notes"], ["a/index.md", "unique"], ["a/x.md", "../b/notes.md"]]) expect(resolveWikiLink(source, target, index)).toBe(resolveWikiLink(source, target, files));
		expect(wikiReferences('`[[not a link]]`\n[[real]]')).toHaveLength(1);
		expect(wikiReferences('See `src/main.ts`')[0]).toEqual({ target: 'src/main.ts', snippet: 'See `src/main.ts`', line: 1 });
	});
});

describe("Wiki visible request", () => {
	it("limits tag scope to matching files and preserves explicit references", async () => {
		const { wikiPrompt } = await import("../../web/src/wiki-document.js");
		const text = wikiPrompt("Update", "outside.md", "", ["explicit.md"], "work", [{ path: "inside.md", name: "inside.md", kind: "document", tags: ["work"], size: 10, modified: 0 }], false, false, { scope: "Scope", selection: "Selection", documentsOnly: "Documents only", skip: "Explain skipped files" });
		expect(text).toContain('"inside.md"'); expect(text).toContain('"explicit.md"'); expect(text).not.toContain('"outside.md"');
	});
});

describe("Wiki reading metadata", () => {
	it("only removes the first matching H1, preserving different headings and source", () => {
		const matching = wikiMetadata('---\ntitle: "Same title"\n---\nIntro\n\n# Same title\n\n# Same title\n');
		expect(matching.title).toBe("Same title");
		expect(matching.body.match(/# Same title/g)).toHaveLength(2);
		expect(matching.readingBody.match(/# Same title/g)).toHaveLength(1);
		const different = wikiMetadata('---\ntitle: Page title\n---\n# Body title\n');
		expect(different.title).toBe("Page title");
		expect(different.readingBody).toContain("# Body title");
		expect(wikiMetadata('# Plain title\n\nBody').readingBody.trim()).toBe("Body");
	});
	it("filters hex colors, inline code, fenced code, indented code and link destinations", () => {
		const text = '---\ntags: [Work, ff475040, 中文]\n---\n#visible #fff #abcd #AABBCC #11223344 #face-to-face\n\n`#inline` ``a ` #nested``\n\n~~~js\n#fenced\n~~~~\n\n    #indented\n\n[label](https://example.test/#url)\n\n[ref]: https://example.test/#definition\n';
		expect(wikiMetadata(text).tags).toEqual(["Work", "中文", "visible", "face-to-face"]);
		expect(wikiMetadata('```\n#unclosed\n').tags).toEqual([]);
		expect(wikiMetadata('word**#adjacent** \\#escaped [#label](https://example.test)').tags).toEqual([]);
	});
	it("estimates mixed Chinese and English reading time without fenced code", () => {
		expect(wikiMetadata('中'.repeat(400) + '\n\n' + 'word '.repeat(200) + '\n```\n' + 'ignored '.repeat(1000) + '\n```').minutes).toBe(2);
	});
	it("reports file and byte-budget limits with real paths and sizes", async () => {
		const { cwd, service } = fixture();
		writeFileSync(join(cwd, "a-too-large.md"), Buffer.alloc(2 * 1024 * 1024 + 1));
		for (let i = 0; i < 32; i++) writeFileSync(join(cwd, `budget-${i}.bin`), Buffer.alloc(2 * 1024 * 1024));
		const state = await service.state(cwd);
		expect(state.index).toMatchObject({ indexed: 32, total: 36, totalIsLowerBound: false });
		expect(state.index?.issues).toContainEqual({ path: "a-too-large.md", size: 2 * 1024 * 1024 + 1, reason: "file-size" });
		expect(state.index?.issues.some(i => i.path === "index.md" && i.reason === "byte-budget")).toBe(true);
	});
	it("marks totals as lower bounds when a subtree cannot be scanned", async () => {
		const { cwd, service } = fixture();
		const deep = Array(34).fill("nested").join("/"); mkdirSync(join(cwd, deep), { recursive: true });
		writeFileSync(join(cwd, deep, "deep.md"), "unscanned");
		const state = await service.state(cwd);
		expect(state.index?.totalIsLowerBound).toBe(true);
		expect(state.index?.issues.some(i => i.reason === "depth-limit" && i.subtree)).toBe(true);
	});
});
