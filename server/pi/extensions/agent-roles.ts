import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { isThinking, thinkingLevels, type Thinking } from "./agent-models.js";

export type AgentRole = {
	name: string;
	description: string;
	prompt: string;
	model?: string;
	thinking?: Thinking;
	tools?: string[];
	source: "user" | "project";
};
export type RoleCatalog = { roles: Map<string, AgentRole>; invalid: Map<string, string> };

const MAX_FILES = 50;
const MAX_FILE_BYTES = 32 * 1024;
const MAX_PROMPT_CHARS = 16000;
const MAX_DESCRIPTION_CHARS = 200;
const MAX_LISTED = 16;
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MODEL = /^[^\s\p{Cc}]{1,200}$/u;
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

const byName = <T extends { name: string }>(a: T, b: T) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
const safe = (text: string, max: number) => text.replace(/[^\w.-]/g, "?").slice(0, max);
const oneLine = (text: string) => text.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim();

type Parsed = { name: string; role?: AgentRole; error?: string };

function parseRole(stem: string, text: string, source: AgentRole["source"], tools: readonly string[]): Parsed {
	let parsed: ReturnType<typeof parseFrontmatter>;
	try { parsed = parseFrontmatter(text); }
	catch { return { name: stem, error: "invalid YAML frontmatter" }; }
	const meta: unknown = parsed.frontmatter;
	if (!meta || typeof meta !== "object" || Array.isArray(meta)) return { name: stem, error: "frontmatter must be a YAML mapping" };
	const { name: declared, description, model, thinking, tools: declaredTools } = meta as Record<string, unknown>;
	if (declared != null && (typeof declared !== "string" || !NAME.test(declared))) {
		return { name: stem, error: "name must be lowercase letters, digits, - or _ (at most 64 characters)" };
	}
	const name = declared ?? stem;
	if (typeof name !== "string" || !NAME.test(name)) return { name: stem, error: "name must be lowercase letters, digits, - or _ (at most 64 characters)" };
	if (typeof description !== "string" || !description.trim()) return { name, error: "description is required" };
	if (description.trim().length > MAX_DESCRIPTION_CHARS) return { name, error: `description is longer than ${MAX_DESCRIPTION_CHARS} characters` };
	if (model != null && (typeof model !== "string" || !MODEL.test(model))) return { name, error: "model must be a provider/id without spaces" };
	if (thinking != null && !isThinking(thinking)) return { name, error: `thinking must be one of ${thinkingLevels.join(", ")}` };
	let allowed: string[] | undefined;
	if (declaredTools != null) {
		const raw = Array.isArray(declaredTools) ? declaredTools : typeof declaredTools === "string" ? declaredTools.split(/[\s,]+/).filter(Boolean) : undefined;
		if (!raw || raw.some(item => typeof item !== "string")) return { name, error: "tools must be a list of tool names" };
		allowed = [...new Set(raw.map((item: string) => item.toLowerCase()))];
		if (!allowed.length) return { name, error: "tools must name at least one tool" };
		const unknown = allowed.find(tool => !tools.includes(tool));
		if (unknown) return { name, error: `unknown tool "${safe(unknown, 40)}"; allowed tools are ${tools.join(", ")}` };
	}
	const prompt = parsed.body.trim();
	if (prompt.length > MAX_PROMPT_CHARS) return { name, error: `body is longer than ${MAX_PROMPT_CHARS} characters` };
	return {
		name,
		role: {
			name, description: description.trim(), prompt, source,
			...(typeof model === "string" && { model }),
			...(isThinking(thinking) && { thinking }),
			...(allowed && { tools: allowed }),
		},
	};
}

/** Reads one role file through an open handle, so a swap between listing and reading cannot redirect it. */
async function readFileText(path: string, follow: boolean): Promise<{ text: string } | { error: string }> {
	let handle: Awaited<ReturnType<typeof open>> | undefined;
	try {
		handle = await open(path, constants.O_RDONLY | (follow ? 0 : NOFOLLOW));
		const info = await handle.stat();
		if (!info.isFile()) return { error: "not a regular file" };
		if (info.size > MAX_FILE_BYTES) return { error: `file is too large (limit ${MAX_FILE_BYTES / 1024} KiB)` };
		const buffer = Buffer.alloc(info.size);
		const { bytesRead } = await handle.read(buffer, 0, info.size, 0);
		return { text: buffer.toString("utf8", 0, bytesRead) };
	} catch (error) {
		return { error: (error as NodeJS.ErrnoException).code === "ELOOP" ? "symlinks are not allowed in project roles" : "file could not be read" };
	} finally {
		await handle?.close().catch(() => {});
	}
}

/** A project's role directory only counts when neither `.pi` nor `agents` redirects outside the project. */
async function insideProject(dir: string, cwd: string) {
	try { return await realpath(dir) === join(await realpath(cwd), ".pi", "agents"); }
	catch { return false; }
}

async function readLayer(dir: string, source: AgentRole["source"], cwd: string, tools: readonly string[]): Promise<RoleCatalog> {
	const layer: RoleCatalog = { roles: new Map(), invalid: new Map() };
	const project = source === "project";
	if (project && !await insideProject(dir, cwd)) return layer;
	let entries;
	try { entries = await readdir(dir, { withFileTypes: true }); }
	catch { return layer; }
	const files = entries
		.filter(entry => entry.name.endsWith(".md") && (entry.isFile() || entry.isSymbolicLink()))
		.sort(byName)
		.slice(0, MAX_FILES);
	const results: (Parsed & { file: string })[] = [];
	for (const entry of files) {
		const stem = basename(entry.name, ".md");
		const file = safe(entry.name, 80);
		if (project && entry.isSymbolicLink()) { results.push({ name: stem, file, error: "symlinks are not allowed in project roles" }); continue; }
		const read = await readFileText(join(dir, entry.name), !project);
		results.push({ file, ...("error" in read ? { name: stem, error: read.error } : parseRole(stem, read.text, source, tools)) });
	}
	const claims = new Map<string, number>();
	for (const { name } of results) claims.set(name, (claims.get(name) ?? 0) + 1);
	for (const { name, role, error, file } of results) {
		if ((claims.get(name) ?? 0) > 1) layer.invalid.set(name, `more than one file defines the role "${safe(name, 64)}"`);
		else if (role) layer.roles.set(name, role);
		else layer.invalid.set(name, `${file}: ${error}`);
	}
	return layer;
}

/**
 * Declarative subagent roles: `<agentDir>/agents/*.md` (the user's own, always loaded) and
 * `<cwd>/.pi/agents/*.md` (only in a trusted project). A user role always takes precedence
 * over a project role of the same name (even when the user file is invalid), so a cloned
 * repository cannot silently hijack or break a user's personal roles (such as a cheap `scout`).
 */
export async function loadRoles({ agentDir, cwd, trusted, tools }: { agentDir: string; cwd: string; trusted: boolean; tools: readonly string[] }): Promise<RoleCatalog> {
	const catalog: RoleCatalog = { roles: new Map(), invalid: new Map() };
	const layers: [string, AgentRole["source"]][] = [];
	if (trusted) layers.push([join(cwd, ".pi", "agents"), "project"]);
	layers.push([join(agentDir, "agents"), "user"]);
	for (const [dir, source] of layers) {
		const layer = await readLayer(dir, source, cwd, tools);
		for (const [name, role] of layer.roles) { catalog.invalid.delete(name); catalog.roles.set(name, role); }
		for (const [name, reason] of layer.invalid) { catalog.roles.delete(name); catalog.invalid.set(name, reason); }
	}
	return catalog;
}

/** A role can only narrow the tools the parent granted; it never adds one. */
export const narrowTools = (base: readonly string[], role: Pick<AgentRole, "tools">) => {
	const allowed = role.tools;
	return allowed ? base.filter(tool => allowed.includes(tool)) : [...base];
};

/** The role listing appended to the `task` tool description. Each role is one sanitised line. */
export function describeRoles({ roles }: RoleCatalog) {
	if (!roles.size) return "";
	const sorted = [...roles.values()].sort(byName);
	const lines = sorted.slice(0, MAX_LISTED).map(role => {
		const facts = [role.model && `model ${role.model}`, role.thinking && `thinking ${role.thinking}`, role.tools && `tools ${role.tools.join(", ")}`].filter(Boolean);
		return `- ${role.name}: ${oneLine(role.description)}${facts.length ? ` [${facts.join("; ")}]` : ""}`;
	});
	const hidden = sorted.length - MAX_LISTED;
	return [
		"Roles: set a task's `agent` to one of these names to apply that role. A role can only narrow tools; write, edit and bash still require an explicit `tools` grant.",
		...lines,
		...(hidden > 0 ? [`(${hidden} more roles are not listed.)`] : []),
	].join("\n");
}
