import type { ServerMessage } from "./protocol.js";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Version of the running pi-harness package, independent of the OMP release lock. */
export function appVersion(root?: string): string {
	const here = dirname(fileURLToPath(import.meta.url));
	const candidates = root ? [root] : [process.env.PI_WEB_PKG_ROOT, resolve(here, ".."), resolve(here, "..", "..")];
	for (const candidate of candidates) {
		if (!candidate) continue;
		try {
			const pkg = JSON.parse(readFileSync(join(candidate, "package.json"), "utf8")) as { name?: string; version?: string };
			if (pkg.name === "@youweichen/pi-harness" && typeof pkg.version === "string") return pkg.version;
		} catch { /* inspect the next package root */ }
	}
	return "0.0.0";
}

export function compareVersions(a: string, b: string): number {
	const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
	const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
	for (let i = 0; i < 3; i++) {
		const x = pa[i] ?? 0;
		const y = pb[i] ?? 0;
		if (x !== y) return x - y;
	}
	return 0;
}

/** Ask the npm registry for the latest pi-harness version and report it. */
export async function checkUpdate(emit: (message: ServerMessage) => void): Promise<void> {
	const current = appVersion();
	try {
		// Fetch the full package doc (not /latest): it carries the per-version
		// publish timestamps so the UI can hint when a version was JUST
		// published and the registry/CDN caches may not have caught up yet.
		const res = await fetch("https://registry.npmjs.org/@youweichen%2fpi-harness", {
			signal: AbortSignal.timeout(8_000),
		});
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const data = (await res.json()) as {
			"dist-tags"?: { latest?: string };
			time?: Record<string, string>;
		};
		const latest = data["dist-tags"]?.latest ?? null;
		const latestPublishedAt =
			latest && data.time ? (data.time[latest] ?? null) : null;
		const upToDate = latest === null || compareVersions(current, latest) >= 0;
		emit({
			type: "update_status",
			current,
			latest,
			latestPublishedAt,
			upToDate,
		});
	} catch (err) {
		emit({
			type: "update_status",
			current,
			latest: null,
			latestPublishedAt: null,
			upToDate: false,
			error: `检查更新失败：${(err as Error).message}`,
		});
	}
}
