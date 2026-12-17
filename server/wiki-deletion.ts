import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, extname } from "node:path";
import type { WikiApiError, WikiDeletion, WikiDeletionPreview } from "./protocol.js";

export class WikiHistoryError extends Error {
	constructor(readonly code: Exclude<WikiApiError["code"], undefined | "version_conflict">, message: string) { super(message); }
}
type Entry = { path: string; absolute: string; mode: number; data?: Buffer };
type WritablePath = (path: string, data?: Buffer) => string;
type DeletedEntries = { directories: { path: string; mode: number }[]; blobs: Record<string, { before: string | null; mode?: number }> };
const changed = () => new WikiHistoryError("deletion_changed", "The deletion selection changed. Review the current contents.");
const protectedPath = () => new WikiHistoryError("deletion_protected", "This selection contains read-only or unsupported entries");
const tooLarge = () => new WikiHistoryError("deletion_limit", "This selection exceeds the deletion history limit");
const exists = () => new WikiHistoryError("restore_exists", "An entry already exists at this path");
const incomplete = () => new WikiHistoryError("restore_incomplete", "Cannot restore an incomplete backup");

export function inspectDeletion(path: string, kind: WikiDeletion["kind"], writable: WritablePath, maxBytes: number) {
	const entries: Entry[] = [];
	const digest = createHash("sha256");
	let files = 0, bytes = 0;
	const visit = (name: string, depth: number) => {
		if (entries.length >= 2000 || depth > 32) throw tooLarge();
		const absolute = writable(name), info = lstatSync(absolute);
		if (info.isSymbolicLink() || !(info.isDirectory() || info.isFile())) throw protectedPath();
		if (depth === 0 && info.isDirectory() !== (kind === "directory")) throw changed();
		const entry: Entry = { path: name, absolute, mode: info.mode & 0o777 };
		entries.push(entry);
		digest.update(JSON.stringify([name, info.mode, info.size, info.mtimeMs]));
		if (info.isDirectory()) {
			for (const child of readdirSync(absolute).sort()) visit(name + "/" + child, depth + 1);
		} else {
			if (bytes + info.size > maxBytes) throw tooLarge();
			entry.data = readFileSync(absolute);
			if (entry.data.length !== info.size) throw changed();
			files++; bytes += info.size;
			digest.update(entry.data);
		}
	};
	visit(path, 0);
	const preview: WikiDeletionPreview = { path, kind, files, folders: entries.length - files, bytes, version: digest.digest("hex") };
	return { entries, preview };
}

/** Never recursively remove unexamined files. A newly added child will stop rmdir. */
export function removeBackedUpEntries(entries: Entry[], writable: WritablePath) {
	const removed: Entry[] = [];
	try {
		for (const entry of [...entries].reverse()) {
			const { absolute, data } = entry;
			if (writable(entry.path) !== absolute) throw changed();
			if (data) {
				if (!readFileSync(absolute).equals(data)) throw changed();
				unlinkSync(absolute);
			} else rmdirSync(absolute);
			removed.push(entry);
		}
	} catch (error) {
		for (const { path, mode, data } of removed.reverse()) {
			const absolute = writable(path, data);
			if (data) writeFileSync(absolute, data, { mode, flag: "wx" });
			else mkdirSync(absolute, { mode });
		}
		throw error;
	}
}

export function restoreDeletion(deletion: WikiDeletion, stored: DeletedEntries, asCopy: boolean, writable: WritablePath, getBlob: (id: string) => Buffer, commit: (path: string) => void) {
	let target = deletion.path;
	if (asCopy) {
		const ext = deletion.kind === "file" ? extname(target) : "";
		const stem = target.slice(0, target.length - ext.length);
		for (let n = 1; n <= 1000; n++) {
			target = stem + " (" + n + ")" + ext;
			if (!lstatSync(writable(target), { throwIfNoEntry: false })) break;
		}
	}
	if (lstatSync(writable(target), { throwIfNoEntry: false })) throw exists();
	const entries: Entry[] = [];
	const plan = (name: string, mode: number, data?: Buffer) => {
		if (name !== deletion.path && !name.startsWith(deletion.path + "/")) throw incomplete();
		const path = target + name.slice(deletion.path.length);
		const absolute = writable(path, data);
		if (lstatSync(absolute, { throwIfNoEntry: false })) throw exists();
		entries.push({ path, absolute, mode: mode & 0o777, data });
	};
	if (stored.directories.length !== deletion.folders || Object.keys(stored.blobs).length !== deletion.files) throw incomplete();
	for (const dir of stored.directories) plan(dir.path, dir.mode);
	for (const [name, blob] of Object.entries(stored.blobs)) {
		if (!blob.before || !/^[a-f0-9]{64}$/.test(blob.before)) throw incomplete();
		const data = getBlob(blob.before);
		if (createHash("sha256").update(data).digest("hex") !== blob.before) throw incomplete();
		plan(name, blob.mode ?? 0o600, data);
	}
	if (!entries.length || entries[0].path !== target) throw incomplete();
	const done: Entry[] = [];
	try {
		mkdirSync(dirname(entries[0].absolute), { recursive: true });
		for (const entry of entries) {
			const { absolute, data, mode } = entry;
			if (writable(entry.path, data) !== absolute) throw incomplete();
			if (data) writeFileSync(absolute, data, { flag: "wx", mode });
			else mkdirSync(absolute, { mode });
			done.push(entry);
		}
		commit(target);
	} catch (error) {
		// Only roll back the entries just created. Backups remain available for retry.
		removeBackedUpEntries(done, writable);
		throw error;
	}
}
