import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";

export interface SkillRead { name: string; path: string }
export function identifySkillRead(name: string, args: unknown, cwd: string, skills: readonly { name: string; filePath: string }[]): SkillRead | undefined {
	if (name !== "read" || !args || typeof args !== "object") return undefined;
	const raw = (args as { path?: unknown }).path;
	if (typeof raw !== "string" || !raw.trim()) return undefined;
	const normalize = (path: string) => resolve(cwd, path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : path);
	const path = normalize(raw);
	const skill = skills.find(item => normalize(item.filePath) === path);
	if (skill) return { name: skill.name, path };
	if (basename(path) !== "SKILL.md" || !basename(dirname(path))) return undefined;
	return { name: basename(dirname(path)), path };
}
