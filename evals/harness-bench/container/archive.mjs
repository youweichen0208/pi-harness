// Emit regular evidence files only. Never follow a symlink supplied by a workspace.
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
const root = process.argv[2];
const files = [];
function scan(dir) {
	for (const item of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, item.name);
		if (item.isDirectory() && item.name !== "worktrees") scan(path);
		else if (item.isFile() && /\.(jsonl|json|log|txt)$/.test(item.name)) files.push(relative(root, path));
	}
}
if (lstatSync(root, { throwIfNoEntry: false })?.isDirectory() && realpathSync(root) === root) scan(root);
process.stdout.write(JSON.stringify(files));
