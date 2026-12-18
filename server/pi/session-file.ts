import { createHash } from "node:crypto";
import { closeSync, constants, mkdirSync, writeFileSync, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { CURRENT_SESSION_VERSION, getAgentDir, parseSessionEntries, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

export function validSessionId(value: unknown): value is string {
	return typeof value === "string" && value.length <= 200 && /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(value);
}

/** Resolve even missing targets through existing symlink parents. A profile
 * override must not cause the SDK to interpret the previous runtime's data. */
export function piPath(path: string, dataDir = process.env.PI_WEB_DATA_DIR) {
	function canonical(value: string): string {
		try { return realpathSync.native(value); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT" || value === dirname(value)) throw error;
			return resolve(canonical(dirname(value)), basename(value));
		}
	}
	const value = resolve(path);
	const real = canonical(value);
	const inside = (root: string, target: string) => {
		const rel = relative(root, target);
		return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
	};
	if ([value, real].some(p => p.split(sep).some(part => part.toLowerCase() === ".omp")) ||
		dataDir && inside(resolve(canonical(resolve(dataDir)), "omp"), real)) {
		throw Error("Pi storage cannot overlap a legacy data directory");
	}
	return value;
}

export function officialDirectory(cwd: string) {
	// Match the CLI's pre-trust sessionDir lookup. A relative setting is
	// relative to this workspace, not the server's process.cwd().
	const override = process.env.PI_CODING_AGENT_SESSION_DIR;
	const settings = override ? SettingsManager.inMemory({ sessionDir: override }) : SettingsManager.create(cwd, piPath(getAgentDir()));
	const custom = settings.getSessionDir();
	return piPath(SessionManager.create(cwd, custom ? resolve(cwd, custom) : undefined).getSessionDir());
}

export function sameWorkspace(a: string, b: string) {
	if (resolve(a) === resolve(b)) return true;
	try { return realpathSync.native(a) === realpathSync.native(b); }
	catch { return false; }
}

export interface FileFingerprint {
	ino: string;
	size: number;
	mtimeNs: string;
	tailHash: string;
}

function openedFile(path: string) {
	const file = lstatSync(path, { throwIfNoEntry: false });
	if (!file) return;
	if (!file.isFile() || file.isSymbolicLink() || file.nlink > 1) throw Error("Unsafe Pi session file");
	return openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
}

export function fingerprint(path: string): FileFingerprint | undefined {
	const fd = openedFile(path);
	if (fd === undefined) return;
	try {
		const stat = fstatSync(fd, { bigint: true });
		const size = Number(stat.size);
		const tail = Buffer.alloc(Math.min(size, 4096));
		if (readSync(fd, tail, 0, tail.length, size - tail.length) !== tail.length) throw Error("Session changed while reading");
		return { ino: String(stat.ino), size, mtimeNs: String(stat.mtimeNs), tailHash: createHash("sha256").update(tail).digest("hex") };
	} finally { closeSync(fd); }
}

export function sameFingerprint(a?: FileFingerprint, b?: FileFingerprint): boolean {
	return a === b || !!a && !!b && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.tailHash === b.tailHash;
}

function checkedEntries(raw: string, cwd: string, id?: string) {
	const entries = parseSessionEntries(raw);
	const header = entries[0];
	if (header?.type !== "session" || !validSessionId(header.id) || (id && header.id !== id) ||
		typeof header.cwd !== "string" || !sameWorkspace(cwd, header.cwd) ||
		(header.version ?? 1) > CURRENT_SESSION_VERSION) throw Error("Pi session identity mismatch");
	// getBranch follows parent links. Reject cycles before giving untrusted
	// history to it, including a second header under a valid first header.
	const seen = new Set<string>();
	for (let i = 1; i < entries.length; i++) {
		const entry = entries[i];
		if (!entry || typeof entry !== "object" || entry.type === "session") throw Error("Invalid Pi session entry");
		if ((header.version ?? 1) >= 2) {
			if (!entry.id || typeof entry.id !== "string" || seen.has(entry.id) ||
				entry.parentId != null && !seen.has(entry.parentId)) throw Error("Invalid Pi session tree");
			seen.add(entry.id);
		}
	}
	return entries;
}

/** Never open, migrate or repair a file while browsing. Only the current
 * process owning the exclusive writer lock may use SessionManager.open. */
export function readSession(path: string, cwd: string, id?: string, dir = officialDirectory(cwd)) {
	if (!path.endsWith(".jsonl") || !sameWorkspace(dirname(path), dir)) throw Error("Pi session outside its project");
	const fd = openedFile(path);
	if (fd === undefined) throw Error("Pi session file not found");
	try {
		const entries = checkedEntries(readFileSync(fd, "utf8"), cwd, id);
		return SessionManager.inMemory(cwd, undefined, entries);
	} finally { closeSync(fd); }
}

/** The filesystem watcher only gives advance warning. Check again synchronously
 * before every write, including when a provider returns after a long pause.
 * If the CLI has edited the transcript, finish this turn in memory. */
export function guardedSession(source: SessionManager, conflict: () => void) {
	const file = source.getSessionFile();
	if (!file) throw Error("Missing Pi session path");
	let stamp = fingerprint(file);
	let current = source;
	const changed = () => {
		if (current !== source) return true;
		try { return !sameFingerprint(stamp, fingerprint(file)); }
		catch { return true; }
	};
	const detach = () => {
		if (current !== source) return;
		const header = source.getHeader();
		if (!header) throw Error("Missing Pi session header");
		const rows = structuredClone([header, ...source.getEntries()]);
		current = SessionManager.inMemory(source.getCwd(), undefined, rows);
		const leaf = source.getLeafId();
		if (leaf) current.branch(leaf); else current.resetLeaf();
		conflict();
	};
	const persist = () => {
		if (changed()) throw Error("Pi session changed before save");
		if (stamp) return;
		const rows = [source.getHeader(), ...source.getEntries()];
		writeFileSync(file, rows.map(row => JSON.stringify(row) + "\n").join(""), { flag: "wx", mode: 0o600 });
		source.setSessionFile(file);
		stamp = fingerprint(file);
	};
	const manager = new Proxy(source, {
		get(target, name) {
			if (typeof name !== "string") return Reflect.get(current, name);
			const method = Reflect.get(current, name);
			if (typeof method !== "function") return method;
			if (["getSessionFile", "getSessionDir", "getCustomSessionDir", "isPersisted"].includes(name)) return method.bind(target);
			return (...args: unknown[]) => {
				const writes = name.startsWith("append") || name === "branchWithSummary";
				if (writes && changed()) detach();
				const result = Reflect.apply(Reflect.get(current, name), current, args);
				// Pi defers the first write until a conversation message. Explicit
				// checklist edits and mode changes can precede any prompt. Persist
				// those entries without inventing a message or sending a request.
				if (current === source && name === "appendCustomEntry" && !stamp &&
					(args[0] === "harness:todos" || args[0] === "harness:plan")) {
					persist();
				}
				if (writes && current === source) stamp = fingerprint(file);
				return result;
			};
		},
	});
	return { manager, changed, detach, persist, get detached() { return current !== source; }, get stamp() { return stamp; } };
}

export function watchSession(file: string, notify: () => void, pollMs = process.platform === "win32" ? 2000 : 0) {
	let watcher: FSWatcher | undefined;
	let delay: ReturnType<typeof setTimeout> | undefined;
	const check = () => {
		if (!delay) delay = setTimeout(() => { delay = undefined; notify(); }, 75);
	};
	try {
		watcher = watch(dirname(file), { persistent: false }, (_, path) => {
			if (!path || path === basename(file)) check();
		});
		watcher.on("error", () => { watcher?.close(); watcher = undefined; });
	} catch { /* A new session directory can be absent until the first write. */ }
	const poll = setInterval(() => { if (pollMs || !watcher) check(); }, pollMs || 2000);
	poll?.unref();
	return () => { watcher?.close(); clearInterval(poll); clearTimeout(delay); };
}

/** Create a native branch using a disposable manager. Calling the SDK's
 * createBranchedSession on the active manager would replace its identity. */
export function saveBranch(session: SessionManager, id: string, target?: string, position: "at" | "before" = "at") {
	const header = session.getHeader();
	if (!header || !validSessionId(id) || header.id === id) throw Error("Invalid fork");
	const entries = session.getEntries();
	const branch = SessionManager.inMemory(session.getCwd(), undefined, structuredClone([header, ...entries]));
	const leaf = target ? session.getEntry(target) : session.getLeafEntry();
	if (target && !leaf) throw Error("Unknown Pi session entry");
	const point = position === "before" ? leaf?.parentId : leaf?.id;
	if (!target && !point) throw Error("No messages to clone");
	if (!point) return { id };
	branch.createBranchedSession(point);
	const head = { ...branch.getHeader()!, id, parentSession: session.getSessionFile() };
	const dir = piPath(session.getSessionDir());
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const file = resolve(dir, head.timestamp.replace(/[:.]/g, "-") + "_" + id + ".jsonl");
	writeFileSync(file, [head, ...branch.getEntries()].map(row => JSON.stringify(row) + "\n").join(""), { flag: "wx", mode: 0o600 });
	return { id, file };
}
