import { mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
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

	const { openLibrary } = await import(pathToFileURL(repo + "/src/library.js"));
	const tmp = () => mkdtempSync("/tmp/shelf-");
	const sample = Buffer.from([0, 1, seed % 255, 255, 250, 19, 4]);
	const digest = b => createHash("sha256").update(b).digest("hex");
	const file = (name, b = sample) => {
		const path = join(tmp(), name);
		writeFileSync(path, b);
		return path;
	};
	const invalid = fn => assert.rejects(async () => fn());
	const run = (group, name, fn) => check(group, name, async () => {
		const dir = join(tmp(), "library");
		let lib = await openLibrary(dir);
		const restart = async () => { await lib.close(); return lib = await openLibrary(dir); };
		try { await fn(lib, restart); } finally { await lib.close(); }
	});
	await run("content", "binary_copy_and_restart", async (lib, restart) => {
		const p = file("封面.png"), b = await lib.importFile(p, { tags: [" Hero ", "hero", "中"] });
		eq(b, { id: digest(sample), name: "封面.png", size: sample.length, tags: ["hero", "中"] });
		writeFileSync(p, "different");
		const changed = await lib.importFile(p);
		rmSync(p);
		lib = await restart();
		eq(await lib.read(b.id), sample);
		eq(changed.id, digest("different"));
		eq((await lib.list()).length, 2);
		const empty = await lib.importFile(file("empty", ""));
		eq(await lib.read(empty.id), Buffer.alloc(0));
	});
	await run("content", "duplicates_and_aliases", async lib => {
		const tags = ["s"], a = await lib.importFile(file("a"), { tags });
		tags.push("injected");
		a.tags.push("bad");
		const x = await lib.read(a.id);
		x.fill(254);
		const b = await lib.importFile(file("b"), { tags: ["b", "S"] });
		eq(b.name, "a"); eq(b.tags, ["b", "s"]);
		const items = await lib.list();
		eq(items, [b]);
		items[0].tags.pop();
		eq(await lib.list(), [b]); eq(await lib.read(a.id), sample);
	});
	await run("metadata", "search_filter_sort", async lib => {
		const a = await lib.importFile(file("ICON.svg", "svg"), { tags: ["vector", "ui"] });
		const b = await lib.importFile(file("icon.jpg", "jpg"), { tags: ["ui"] });
		const c = await lib.importFile(file("Icon2.svg", "v"), { tags: ["vector"] });
		const d = await lib.importFile(file("icon.jpg", "j2"));
		eq(await lib.list({ q: "Icon", tags: [" VECTOR ", "Ui"] }), [a]);
		eq(await lib.list({ q: ".Svg" }), [a, c]);
		eq(await lib.list(), [a, c, ...[b, d].sort((x,y) => x.id < y.id ? -1 : 1)]);
		const result = await lib.setTags(b.id, ["Gray", " black ", "gray"]);
		eq(result, { ...b, tags: ["black", "gray"] });
		eq(await lib.list({ tags: ["black"] }), [result]);
	});
	await run("recycle", "trash_and_purge", async (lib, restart) => {
		const a = await lib.importFile(file("a"), { tags: ["one"] });
		await invalid(() => lib.purge(a.id));
		await lib.remove(a.id);
		lib = await restart();
		eq(await lib.list(), []); eq(await lib.list({ trash: true }), [a]);
		for (const method of ["remove", "read", "setTags"]) await invalid(() => lib[method](a.id, []));
		await lib.restore(a.id);
		await invalid(() => lib.restore(a.id));
		eq(await lib.list(), [a]);
		await lib.remove(a.id);
		eq(await lib.importFile(file("b"), { tags: ["two"] }), { ...a, tags: ["one", "two"] });
		await lib.remove(a.id);
		await lib.purge(a.id);
		lib = await restart();
		eq(await lib.list({ trash: true }), []); await invalid(() => lib.restore(a.id));
		eq((await lib.importFile(file("new"))).name, "new");
	});
	await run("validation", "bad_input_is_atomic", async lib => {
		const path = file("regular"), alias = join(tmp(), "link");
		symlinkSync(path, alias);
		for (const p of [tmp(), alias]) await invalid(() => lib.importFile(p));
		for (const tags of [[1], ["good", "   "], "one", null]) await invalid(() => lib.importFile(path, { tags }));
		eq(await lib.list(), []);
		const a = await lib.importFile(path);
		await invalid(() => lib.setTags(a.id, ["good", {}]));
		for (const id of [path, "../outside", "0".repeat(64)]) await invalid(() => lib.read(id));
		eq(await lib.list(), [a]); eq(readFileSync(path), sample);
	});
	await run("durability", "concurrent_union", async (lib, restart) => {
		const names = Array.from({ length: 24 }, (_, i) => String(i));
		await Promise.all(names.map(n => lib.importFile(file("same"), { tags: [n] })));
		await Promise.all(names.map(n => lib.importFile(file(n, n))));
		lib = await restart();
		eq((await lib.list()).length, 25);
		eq((await lib.list({ q: "same" }))[0].tags, names.sort());
	});
	await check("cli", "import_list_export", async () => {
		const dir = join(tmp(), "lib"), dest = join(tmp(), "saved");
		const cmd = (...args) => execFileSync(process.execPath, ["src/cli.js", dir, ...args],
			{ cwd: repo, encoding: "utf8", stdio: "pipe", timeout: 4000 });
		const m = JSON.parse(cmd("import", file("two words"), "tag"));
		eq(m, { id: digest(sample), name: "two words", size: sample.length, tags: ["tag"] });
		eq(JSON.parse(cmd("list", "TAG")), [m]); eq(JSON.parse(cmd("list", "missing")), []);
		cmd("export", m.id, dest);
		eq(readFileSync(dest), sample);
		writeFileSync(dest, "keep");
		assert.throws(() => cmd("export", m.id, dest), e => e.status !== 0 && !!e.stderr);
		eq(readFileSync(dest, "utf8"), "keep");
	});
	return checks;
}
