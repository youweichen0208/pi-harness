import { realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { attachRpc, connectPrivateRpc, listenPrivateRpc } from "./local-rpc.mjs";

export const preferenceKeys = ["pi-harness:theme", "pi-harness:theme-follow", "pi-harness:bubble-color", "pi-harness:lang", "pi-preferred-chat-model"];

export function companionSocket(dataDir) {
	const key = createHash("sha256").update(dataDir).digest("hex").slice(0, 16);
	return join(tmpdir(), `pi-wiki-${process.getuid()}-${key}`, "host.sock");
}

export function launchApp(path, background = false) {
	// Launch the exact enclosing bundle; LaunchServices may route a bundle ID to
	// another installed version. Electron's per-profile lock handles repetition.
	const env = { ...process.env };
	delete env.PI_WIKI_COMPANION;
	delete env.ELECTRON_RUN_AS_NODE;
	delete env.NODE_OPTIONS;
	if (background) env.PI_WIKI_HOST_BACKGROUND = "1";
	else delete env.PI_WIKI_HOST_BACKGROUND;
	const args = background && env.PI_WEB_DATA_DIR ? [`--user-data-dir=${join(env.PI_WEB_DATA_DIR, "host-browser")}`] : [];
	return new Promise((resolve, reject) => {
		const child = spawn(join(path, "Contents", "MacOS", background ? "pi" : "pi-wiki"), args, { env, detached: true, stdio: "ignore" });
		child.once("error", reject);
		child.once("spawn", () => { child.unref(); resolve(); });
	});
}

/** Only called by the main application's single-instance lock owner. */
export async function serveCompanion(path, handlers, connected) {
	await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
	return listenPrivateRpc(path, socket => connected(attachRpc(socket, handlers, 35_000)), { replaceStale: true });
}

export async function reachHost(path, hostApp, handlers) {
	let launched = false;
	for (let attempt = 0; attempt < 160; attempt++) {
		try { return await connectPrivateRpc(path, handlers, 35_000); }
		catch (error) {
			if (!["ENOENT", "ECONNREFUSED"].includes(error.code)) throw error;
			if (!launched) { launched = true; await launchApp(hostApp, true); }
			await new Promise(resolve => setTimeout(resolve, 250));
		}
	}
	throw new Error("pi service connection timed out");
}

/** Client identity/model changes must not reload an already open target. */
export function wikiTargetKey(url) {
	const params = new URL(url).searchParams;
	let cwd = params.get("cwd") || "";
	try { if (cwd) cwd = realpathSync(cwd); } catch { /* Missing targets still compare by their supplied path. */ }
	return JSON.stringify([cwd, params.get("doc") || ""]);
}
