import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, readdirSync, lstatSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { digest } from "./relay.mjs";
import { capturePatch } from "./workspace.mjs";
import { checkpoints } from "./checkpoints.mjs";

const script = readFileSync(new URL("./residual.mjs", import.meta.url), "utf8");
const cleanup = readFileSync(new URL("./cleanup-guest.mjs", import.meta.url), "utf8");
export const inspectTarget = async target => JSON.parse((await target.command(["node", "--input-type=module", "-e", script])).stdout);
export async function clearResidual(target,before,after) {
	if (!target.docker) throw Error("Stage cleanup requires a Docker guest");
	const { processes }=residual(before,after);
	const worktrees=after.worktrees.filter(w=>!before.worktrees.includes(w));
	const branches=after.branches.filter(b=>!before.branches.includes(b));
	await target.command(["node","--input-type=module","-e",cleanup,JSON.stringify({processes,worktrees,branches})]);
	return residual(before,await inspectTarget(target));
}
export function residual(before, after, jobs = []) {
	const jobsLeft = jobs.filter(j => j.status === "running").map(j => j.id);
	const processes = after.processes.filter(p => !p.worker && !before.processes.some(q => p.pid === q.pid && p.start === q.start));
	const ports = after.ports.filter(p => !before.ports.includes(p));
	const extraWorktreeCount = Math.max(0, after.worktrees.length - 1);
	return { jobsLeft, processes, ports, extraWorktreeCount, lingeringSubagentBranches: after.branches.length,
		subagentBranches: after.branches, commitsSinceBase: Math.max(0, after.commits - 1), dirtyFiles: after.dirtyFiles, dirtyFileCount: after.dirtyFiles.length,
		peakBytes: after.peak, oom: after.oom > before.oom, clean: !(jobsLeft.length || ports.length || processes.length || extraWorktreeCount || after.branches.length) };
}

export function saveJson(path, data, { exclusive = false } = {}) {
	mkdirSync(dirname(path), { recursive: true });
	const json = JSON.stringify(data, null, 2) + "\n";
	if (exclusive) return writeFileSync(path, json, { flag: "wx", mode: 0o600, flush: true });
	const file = path + "." + randomUUID();
	writeFileSync(file, json, { flag: "wx", mode: 0o600, flush: true });
	renameSync(file, path);
}
export const readJson = path => JSON.parse(readFileSync(path, "utf8"));
export function fingerprint(...paths) {
	return fingerprintWhere(paths,()=>true);
}
export function fingerprintWhere(paths,include) {
	const hash = createHash("sha256");
	for (const root of paths) {
		const names = lstatSync(root).isDirectory() ? readdirSync(root, { recursive: true }).sort() : [""];
		for (const f of names) {
			const path = join(root, f);
			if (include(root,f) && lstatSync(path).isFile()) hash.update(f).update("\0").update(digest(readFileSync(path)));
		}
	}
	return hash.digest("hex");
}
export function snapshots({ trusted, baseHead, cwd, dir, trace, clock, tokenLimit, tokens }) {
	const save = () => {
		const patch = capturePatch(trusted, baseHead, cwd);
		const name = "snapshots/" + digest(patch) + ".patch", path = join(dir, name);
		mkdirSync(dirname(path), { recursive: true });
		if (!existsSync(path)) writeFileSync(path, patch, { flag: "wx" });
		return name;
	};
	const c = checkpoints({ timeLimit: clock.limitMs, tokenLimit, read: () => ({ agentMs: clock.read().agentMs, tokens: tokens() }), save });
	let finished = false;
	return {
		boundary(type) {
			if (finished) return;
			const n = c.rows.length;
			c.boundary(type);
			if (n !== c.rows.length) {
				for (const row of c.rows.slice(n)) trace.record("checkpoint", { ...row, type: "checkpoint", boundary: row.type });
				saveJson(join(dir, "checkpoints.json"), c.rows);
			}
		},
		freeze() {
			finished = true;
			saveJson(join(dir, "checkpoints.json"), c.rows);
			const name = save();
			writeFileSync(join(dir, "changes.patch"), readFileSync(join(dir, name)), { flag: "wx" });
			return { snapshot: name, checkpoints: c.rows };
		},
	};
}
