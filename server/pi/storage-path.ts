import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

// The 2.x container used a separate profile on the shared /data volume.
const containerHome = "/data/omp-home";
export function hasLegacyData(dataDir: string) {
	return existsSync(join(homedir(), ".omp")) || existsSync(join(dataDir, "omp")) ||
		(dataDir === "/data/pi-harness" && existsSync(containerHome));
}

function canonical(path: string): string {
	try { return realpathSync.native(path); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT" || path === dirname(path)) throw error;
		// A dangling link can redirect the first write even if realpath
		// cannot yet resolve the destination. Fail before opening the file.
		if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error("Unresolved Pi storage link");
		return join(canonical(dirname(path)), basename(path));
	}
}

function check(path: string, dataDir?: string) {
	const parts = path.toLowerCase().split(sep);
	const legacy = parts.some((name, i) => name === ".omp" ||
		(name === "omp" && (parts[i - 1] === ".pi-web" || parts[i - 1] === ".pi-web-desktop")));
	if (legacy || path === containerHome || path.startsWith(containerHome + "/") ||
		(dataDir && relative(dataDir, path).split(sep, 1)[0].toLowerCase() === "omp")) {
		throw Error("Pi storage cannot overlap a legacy data directory");
	}
}

/** Check both spellings before creating any parent, including on first
 * startup. Keep the original path for SDK and CLI session identity. */
export function piPath(path: string, dataDir = process.env.PI_WEB_DATA_DIR) {
	const value = resolve(path);
	const root = dataDir && resolve(dataDir);
	check(value, root);
	const real = canonical(value);
	check(real, root && (root === value ? real : canonical(root)));
	return value;
}

/** The SDK can read settings while resolving sessionDir and can write back
 * preferences and credentials. Validate the files as well as the directory. */
export function piProfile(agentDir: string, cwd?: string, dataDir = process.env.PI_WEB_DATA_DIR) {
	const profile = piPath(agentDir, dataDir);
	const files = ["settings.json", "models.json", "auth.json"].map(name => join(profile, name));
	if (cwd) files.push(join(cwd, ".pi", "settings.json"));
	for (const file of files) {
		const info = statSync(piPath(file, dataDir), { throwIfNoEntry: false });
		if (info?.isFile() && info.nlink !== 1) throw Error("Unsafe linked Pi configuration file");
	}
	return profile;
}
