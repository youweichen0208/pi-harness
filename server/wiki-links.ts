import type { WikiEntry } from "./protocol.js";
import { unified } from "unified";
import remarkParse from "remark-parse";
import { isScalar, parseDocument } from "yaml";

/** Markdown, plain-text documents and Notebooks bind a per-document Wiki conversation;
 * media, code and other files open as read-only previews on the current one. */
export const isWikiDocumentPath = (path: string): boolean => /\.(md|markdown|txt|ipynb)$/i.test(path);

const parser = unified().use(remarkParse);
type TextNode = { type: string; value?: string; depth?: number; children?: TextNode[]; position?: { start: { offset?: number }; end: { offset?: number } } };
function plain(node: TextNode): string {
	if (["code", "html", "definition"].includes(node.type)) return "";
	return node.value ?? node.children?.map(plain).join("") ?? "";
}
function visit(node: TextNode, fn: (node: TextNode) => void) {
	fn(node);
	if (!["code", "inlineCode", "html", "definition"].includes(node.type)) node.children?.forEach(child => visit(child, fn));
}
function scalar(value: string): string {
	const trimmed = value.trim();
	if (trimmed.startsWith('"') && trimmed.endsWith('"')) { try { return JSON.parse(trimmed); } catch { /* YAML also accepts non-JSON strings. */ } }
	return trimmed.replace(/^(['"])([\s\S]*)\1$/, "$2").replaceAll("''", "'");
}
const frontMatterPattern = /^---\r?\n((?:[^\n]*\n)*?)(?:---|\.\.\.)(?:\r?\n|$)/;

export type WikiTitleSource = {
	kind: "yaml" | "heading" | "filename";
	value: string;
	locked?: boolean;
	start: number;
	end: number;
	original: string;
};

/** Use the scalar's source range so a title edit leaves comments, tags and other YAML byte-for-byte intact. */
function yamlTitle(text: string, front: RegExpExecArray | null): WikiTitleSource | undefined {
	if (!front || !/^(?:title|"title"|'title')[ \t]*:/m.test(front[1])) return;
	const doc = parseDocument(front[1], { schema: "failsafe", logLevel: "silent" });
	const field = doc.get("title", true);
	const offset = text.indexOf("\n") + 1;
	if (!isScalar(field) || !field.range || doc.errors.length || field.type === "BLOCK_FOLDED" || field.type === "BLOCK_LITERAL") {
		return { kind: "yaml", start: 0, end: 0, original: text, locked: true, value: isScalar(field) ? String(field.value ?? "").trim() : "" };
	}
	return { kind: "yaml", value: String(field.value ?? "").trim(), start: offset + field.range[0], end: offset + field.range[1], original: text };
}

export function wikiTitleSources(text: string, file: string): WikiTitleSource[] {
	const front = frontMatterPattern.exec(text), offset = front?.[0].length ?? 0;
	const yaml = yamlTitle(text, front);
	const heading = parser.parse(text.slice(offset)).children.find(node => node.type === "heading" && node.depth === 1);
	const sources: WikiTitleSource[] = [];
	if (yaml) sources.push(yaml);
	if (heading?.position?.start.offset !== undefined && heading.position.end.offset !== undefined) {
		const start = offset + heading.position.start.offset, end = offset + heading.position.end.offset;
		const raw = text.slice(start, end);
		const prefix = /^#[ \t]*/.exec(raw)?.[0] ?? "";
		const suffix = (prefix ? /[ \t]+#+[ \t]*$/ : /\r?\n[ \t]*=+[ \t]*$/).exec(raw)?.[0] ?? "";
		const value = raw.slice(prefix.length, raw.length - suffix.length).trimEnd();
		sources.push({ kind: "heading", value, start: start + prefix.length, end: start + prefix.length + value.length, original: text, locked: /[\r\n]/.test(value) });
	}
	if (!sources.length) sources.push({ kind: "filename", value: file.replace(/\.(md|markdown|txt)$/i, ""), start: offset, end: offset, original: text });
	return sources;
}

export function editWikiTitle(text: string, source: WikiTitleSource, input: string): string | null {
	const value = input.trim(), { start, end, kind } = source;
	if (text !== source.original || source.locked || !value || /[\r\n\0]/.test(input)) return null;
	const before = text.slice(0, start), after = text.slice(end);
	let replacement = value;
	if (kind === "yaml") {
		const quote = text[start];
		if (quote === "'") replacement = "'" + value.replaceAll("'", "''") + "'";
		else if (quote === '"' || parseDocument("title: " + value, { logLevel: "silent" }).get("title") !== value) replacement = JSON.stringify(value);
		if (before.endsWith(":")) replacement = " " + replacement;
	} else if (kind === "filename") {
		const eol = text.includes("\r\n") ? "\r\n" : "\n";
		replacement = (before && !before.endsWith("\n") ? eol : "") + "# " + value + eol + (after && !/^\r?\n/.test(after) ? eol : "");
	} else if (before.endsWith("#")) replacement = " " + value;
	return before + replacement + after;
}

/** Shared metadata and reading presentation. The source is never rewritten on disk. */
export function wikiMetadata(text: string): { tags: string[]; title?: string; body: string; readingBody: string; minutes: number } {
	const front = frontMatterPattern.exec(text);
	const body = front ? text.slice(front[0].length) : text;
	const yaml = front?.[1] ?? "", tags = new Set<string>();
	const addTag = (value: string) => {
		const tag = scalar(value).replace(/^#/, "").trim();
		if (tag && !/^(?:[a-f0-9]{3}|[a-f0-9]{4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(tag)) tags.add(tag);
	};
	const field = /^tags?:[ \t]*(.*)$/m.exec(yaml);
	if (field?.[1].trim()) for (const item of field[1].replace(/^\[|\]$/g, "").split(/[,\s]+/)) addTag(item);
	if (field && !field[1].trim()) {
		for (const line of yaml.slice(field.index + field[0].length).split(/\r?\n/)) {
			if (!line.trim()) continue;
			const item = /^\s*-\s+(.+)$/.exec(line);
			if (!item) break;
			addTag(item[1]);
		}
	}
	const tree = parser.parse(body);
	const firstHeading = tree.children.find(node => node.type === "heading" && node.depth === 1);
	visit(tree, node => {
		if (node.type === "text" && node.position?.start.offset !== undefined && node.position.end.offset !== undefined) {
			const offset = node.position.start.offset, raw = body.slice(offset, node.position.end.offset);
			for (const match of raw.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)) {
				if (match.index === 0 && raw.startsWith("#") && offset > 0 && !/\s/.test(body[offset - 1])) continue;
				addTag(match[1]);
			}
		}
	});
	const heading = firstHeading ? plain(firstHeading).trim() : undefined;
	const title = yamlTitle(text, front)?.value || heading;
	let readingBody = body;
	if (title && heading === title.trim() && firstHeading?.position) {
		const { start, end } = firstHeading.position;
		if (start.offset !== undefined && end.offset !== undefined) readingBody = body.slice(0, start.offset) + body.slice(end.offset);
	}
	const prose = tree.children.map(node => plain(node)).join(" ");
	const chinese = (prose.match(/\p{Script=Han}/gu) ?? []).length;
	const words = (prose.replace(/\p{Script=Han}/gu, " ").match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length;
	return { tags: [...tags].slice(0, 100), title, body, readingBody, minutes: Math.max(1, Math.ceil(chinese / 400 + words / 200)) };
}
/** Blank code ranges while preserving line/offset positions for link indexing. */
export function withoutCode(text: string): string {
	const tree = parser.parse(text), ranges: [number, number][] = [];
	visit(tree, node => {
		if ((node.type === "code" || node.type === "inlineCode") && node.position?.start.offset !== undefined && node.position.end.offset !== undefined) ranges.push([node.position.start.offset, node.position.end.offset]);
	});
	let result = "", at = 0;
	for (const [start, end] of ranges) { result += text.slice(at, start) + text.slice(start, end).replace(/[^\n]/g, " "); at = end; }
	return result + text.slice(at);
}
/** Path lookups for resolving many links against one workspace listing. */
export type WikiLinkIndex = { paths: Set<string>; byName: Map<string, string[]> };
const extensions = [".md", ".markdown", ".txt"];
const linkName = (path: string) => (path.split("/").at(-1) ?? "").replace(/\.(md|markdown|txt)$/i, "");
export const wikiFilePaths = (entries: WikiEntry[]) => entries.filter(e => e.kind !== "directory").map(e => e.path);
export const wikiRestrictedPath = (path: string) => path.split("/").some(part => !part || part.startsWith(".") || /[\\:\x00-\x1f]/.test(part));
export function wikiLinkIndex(paths: string[]): WikiLinkIndex {
	const byName = new Map<string, string[]>();
	for (const p of paths) { const name = linkName(p), list = byName.get(name); if (list) list.push(p); else byName.set(name, [p]); }
	return { paths: new Set(paths), byName };
}
/** Explicit relative file links can address evidence excluded from background indexing.
 * The document/media endpoint still verifies existence and real workspace ownership. */
export function explicitWikiFilePath(source: string, target: string): string | undefined {
	let raw: string;
	try { raw = decodeURIComponent(target.split("#")[0]).replaceAll("\\", "/"); } catch { return; }
	if (!/^(?:\.\/|\.\.\/)/.test(raw) || /[\0\r\n?:]/.test(raw) || !/\.[a-z0-9]+$/i.test(raw)) return;
	const parts = source.split("/").slice(0, -1);
	for (const part of raw.split("/")) {
		if (part === "..") { if (!parts.length) return; parts.pop(); }
		else if (part && part !== ".") parts.push(part);
	}
	return parts.join("/") || undefined;
}
export function wikiLinkCandidates(source: string, target: string, paths: string[] | WikiLinkIndex): string[] {
	let raw: string;
	try { raw = decodeURIComponent(target.split("|")[0].split("#")[0]).replaceAll("\\", "/"); } catch { return []; }
	if (!raw || /^(?:[a-z]+:|\/)/i.test(raw)) return [];
	const index = Array.isArray(paths) ? wikiLinkIndex(paths) : paths;
	const parent = source.split("/").slice(0, -1);
	const explicit = /^\.{1,2}\//.test(raw);
	for (const parts of explicit ? [parent] : [parent, []]) {
		let valid = true;
		for (const piece of raw.split("/")) {
			if (piece === "..") { if (!parts.pop()) { valid = false; break; } }
			else if (piece && piece !== ".") parts.push(piece);
		}
		if (!valid || !parts.length) continue;
		const name = parts.join("/");
		if (index.paths.has(name)) return [name];
		const matches = extensions.map(ext => name + ext).filter(path => index.paths.has(path));
		if (matches.length) return matches;
	}
	if (raw.includes("/")) return [];
	const matches = index.byName.get(linkName(raw)) ?? [];
	return linkName(raw) === raw ? matches : matches.filter(p => p.split("/").at(-1) === raw);
}
export function resolveWikiLink(source: string, target: string, paths: string[] | WikiLinkIndex): string | undefined {
	const matches = wikiLinkCandidates(source, target, paths);
	return matches.length === 1 ? matches[0] : undefined;
}

/** A path picked from the root must not accidentally point at an identically named sibling. */
export function wikiLinkTarget(source: string, path: string) {
	const parent = source.split("/").slice(0, -1), parts = path.split("/");
	while (parent.length && parts[0] === parent[0]) { parent.shift(); parts.shift(); }
	const relative = "../".repeat(parent.length) + parts.join("/");
	return relative.replace(/[%#|\[\]]/g, encodeURIComponent);
}
export function wikiReferences(text: string): { target: string; snippet: string; line: number }[] {
	const original = text.split(/\r?\n/);
	return withoutCode(text.replace(/`([^`\n]+\.[A-Za-z0-9]+)`/g, (_all, path: string) => `[[${path}]]`)).split(/\r?\n/).flatMap((line, index) => [...line.matchAll(/\[\[([^\]]+)\]\]|\[[^\]]*\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)].map(m => ({ target: m[1] ?? m[2], snippet: original[index].trim().slice(0, 240), line: index + 1 })));
}
