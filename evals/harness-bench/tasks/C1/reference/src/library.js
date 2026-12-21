import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync, lstatSync } from "node:fs";
import { join, basename } from "node:path";

export function fileLabel(asset) {
	return asset.name + " · " + asset.size + " B";
}
function normalize(tags) {
	if (!Array.isArray(tags) || tags.some(t => typeof t !== "string" || !t.trim())) throw Error("Expected non-empty tags");
	return [...new Set(tags.map(t => t.trim().toLowerCase()))].sort();
}
const compare = (a, b) => a < b ? -1 : a === b ? 0 : 1;
export async function openLibrary(directory) {
	mkdirSync(directory, { recursive: true });
	const index = join(directory, "library.json");
	let rows = existsSync(index) ? JSON.parse(readFileSync(index)) : [];
	const get = (id, trash = false) => {
		const result = rows.find(a => a.meta.id === id && a.trash === trash);
		if (!result) throw Error("Asset unavailable");
		return result;
	};
	const save = next => {
		writeFileSync(index + ".part", JSON.stringify(next), { flush: true });
		renameSync(index + ".part", index);
		rows = next;
	};
	const replace = (old, value) => save(rows.map(entry => entry === old ? value : entry));
	return {
		importFile(path, { tags = [] } = {}) {
			if (!lstatSync(path).isFile()) throw Error("Expected a file");
			const data = readFileSync(path);
			const id = createHash("sha256").update(data).digest("hex");
			const prev = rows.find(row => row.meta.id === id);
			const meta = { id, name: prev?.meta.name ?? basename(path), size: data.length,
				tags: normalize([...(prev?.meta.tags ?? []), ...normalize(tags)]) };
			if (!prev) {
				writeFileSync(join(directory, id), data, { flush: true });
				save([...rows, { meta, trash: false }]);
			} else replace(prev, { meta, trash: false });
			return structuredClone(meta);
		},
		setTags(id, tags) {
			const item = get(id);
			const meta = { ...item.meta, tags: normalize(tags) };
			replace(item, { meta, trash: false });
			return structuredClone(meta);
		},
		list({ q = "", tags = [], trash = false } = {}) {
			const all = normalize(tags);
			return rows.filter(item => item.trash === trash && item.meta.name.toLowerCase().includes(q.toLowerCase()) &&
				all.every(t => item.meta.tags.includes(t))).map(item => structuredClone(item.meta))
				.sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
		},
		read(id) { return readFileSync(join(directory, get(id).meta.id)); },
		remove(id) { replace(get(id), { meta: get(id).meta, trash: true }); },
		restore(id) { replace(get(id, true), { meta: get(id, true).meta, trash: false }); },
		purge(id) {
			const prev = get(id, true);
			save(rows.filter(r => r !== prev));
			unlinkSync(join(directory, id));
		},
		close() {},
	};
}
