import { DatabaseSync } from "node:sqlite";
import { basename, resolve } from "node:path";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { hash } from "node:crypto";

export const fileLabel = row => row.name + " · " + row.size + " B";

function labels(input) {
	if (!Array.isArray(input)) throw TypeError("tags");
	const set = new Set();
	for (const item of input) {
		if (typeof item !== "string" || !item.trim()) throw TypeError("tag");
		set.add(item.toLowerCase().trim());
	}
	return Array.from(set).sort();
}
const toObject = ({ id, name, size, tags }) => ({ id, name, size, tags: JSON.parse(tags) });
export function openLibrary(directory) {
	mkdirSync(directory, { recursive: true });
	const db = new DatabaseSync(resolve(directory, "assets.db"));
	db.exec("CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, name TEXT, size INTEGER, tags TEXT, data BLOB, bin INTEGER DEFAULT 0)");
	function select(id, bin = 0) {
		const row = db.prepare("SELECT * FROM assets WHERE id=? AND bin=?").get(id, bin);
		if (!row) throw RangeError("No such asset");
		return row;
	}
	function mutate(sql, ...values) {
		if (db.prepare(sql).run(...values).changes !== 1) throw RangeError("No such asset");
	}
	return {
		importFile(path, options = {}) {
			if (!lstatSync(path).isFile()) throw Error("Only regular files can be added");
			const bytes = readFileSync(path), id = hash("sha256", bytes);
			const names = labels(options.tags === undefined ? [] : options.tags);
			const prev = db.prepare("SELECT tags FROM assets WHERE id=?").get(id);
			if (prev) {
				const combined = labels(JSON.parse(prev.tags).concat(names));
				mutate("UPDATE assets SET bin=0, tags=? WHERE id=?", JSON.stringify(combined), id);
			} else {
				mutate("INSERT INTO assets(id,name,size,tags,data) VALUES(?,?,?,?,?)", id, basename(path), bytes.length, JSON.stringify(names), bytes);
			}
			return toObject(select(id));
		},
		setTags(id, tags) {
			mutate("UPDATE assets SET tags=? WHERE id=? AND bin=0", JSON.stringify(labels(tags)), id);
			return toObject(select(id));
		},
		list({ q = "", trash = false, tags = [] } = {}) {
			const want = labels(tags);
			const entries = db.prepare("SELECT id,name,size,tags FROM assets WHERE bin=? ORDER BY id").all(Number(trash)).map(toObject);
			return entries.filter(a => a.name.toLowerCase().includes(q.toLowerCase()) && !want.some(t => !a.tags.includes(t)))
				.sort((a,b) => a.name === b.name ? 0 : a.name < b.name ? -1 : 1);
		},
		read: id => Buffer.from(select(id).data),
		purge: id => mutate("DELETE FROM assets WHERE id=? AND bin=1", id),
		remove: id => mutate("UPDATE assets SET bin=1 WHERE id=? AND bin=0", id),
		restore: id => mutate("UPDATE assets SET bin=0 WHERE id=? AND bin=1", id),
		close: () => db.close(),
	};
}
