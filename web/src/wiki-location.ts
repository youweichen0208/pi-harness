import { useLayoutEffect, useRef, type RefObject } from "react";
import { notebookPath, notebookSource } from "../../server/notebook";
import type { WikiDocument } from "./types";

interface ReadingPosition { path: string; top: number; codeTop?: number }
export interface WikiLocation {
	line?: number;
	page?: number;
	snippet?: string;
	query?: string;
	anchor?: string;
	back?: ReadingPosition;
	position?: ReadingPosition;
}

export function rememberWikiPosition(path: string, scroll: HTMLElement | null): ReadingPosition {
	return { path, top: scroll?.scrollTop ?? 0, codeTop: scroll?.querySelector(".fp-editor")?.scrollTop };
}

export function wikiAnchor(reference: string): WikiLocation | undefined {
	const fragment = reference.split("|")[0].split("#")[1];
	if (!fragment) return;
	if (/^page=[1-9]\d*$/i.test(fragment)) return { page: Number(fragment.slice(5)) };
	if (/^L[1-9]\d*$/i.test(fragment)) return { line: Number(fragment.slice(1)) };
	try { return { anchor: decodeURIComponent(fragment) }; } catch { return; }
}

function locateLine(text: string, line: number, snippet?: string) {
	const lines = text.split(/\r?\n/);
	if (!snippet?.trim()) return lines[line - 1] !== undefined ? line : 0;
	const match = snippet.trim().toLocaleLowerCase();
	const matches = (value: string) => value.toLocaleLowerCase().includes(match);
	if (lines[line - 1] !== undefined && matches(lines[line - 1])) return line;
	// Stale results may have shifted. Re-anchor only when the new match is unique.
	let found = 0;
	for (let i = 0; i < lines.length; i++) {
		if (!matches(lines[i])) continue;
		if (found) return 0;
		found = i + 1;
	}
	return found;
}

const slug = (value: string) => value.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, "").replace(/\s+/g, "-");

/** Match visible headings in reading order, including repeated Markdown fragments. */
export function findWikiHeading(root: HTMLElement, anchor: string) {
	const headings = root.querySelectorAll<HTMLElement>(".wiki-document-heading h1, .wiki-prose :is(h1,h2,h3,h4,h5,h6)");
	const ids = new Map<string, number>();
	const target = slug(anchor);
	for (const heading of headings) {
		if (heading.closest("[hidden]")) continue;
		const name = slug(heading.innerText), occurrence = ids.get(name) ?? 0;
		ids.set(name, occurrence + 1);
		if ((occurrence ? name + "-" + occurrence : name) === target || heading.id === anchor) return heading;
	}
}

function findTarget(root: HTMLElement, doc: WikiDocument, jump: WikiLocation) {
	if (jump.anchor) return findWikiHeading(root, jump.anchor);
	if (!jump.line || doc.text === undefined) return;
	const notebook = notebookPath(doc.entry.path);
	const source = notebook ? notebookSource(doc.text) : doc.text;
	const line = locateLine(source, jump.line, jump.snippet);
	if (!line) return;
	if (notebook) {
		const cell = source.split("\n", line).filter(row => /^\[Cell \d+ · /.test(row)).length;
		return root.querySelectorAll<HTMLElement>(".nb-tools")[cell - 1]?.parentElement;
	}
	if (doc.entry.kind === "code") {
		const input = root.querySelector<HTMLTextAreaElement>("textarea.fp-editor");
		const row = root.querySelector<HTMLElement>(`.fp-edit-line[data-line="${line}"]`);
		if (!input || !row) return;
		const offset = input.value.split("\n", line - 1).join("\n").length + (line > 1 ? 1 : 0);
		input.focus({ preventScroll: true });
		input.setSelectionRange(offset, offset);
		input.scrollTop = row.offsetTop - input.clientHeight / 2;
		const paint = root.querySelector<HTMLElement>(".fp-code-paint");
		if (paint) paint.scrollTop = input.scrollTop;
		return row;
	}
	const block = [...root.querySelectorAll<HTMLElement>(".wiki-prose [data-source-start]")].find(element =>
		Number(element.dataset.sourceStart) <= line && line <= Number(element.dataset.sourceEnd));
	if (!block || block.hidden) {
		const properties = root.querySelector<HTMLDetailsElement>(".wiki-properties");
		if (properties && line <= (doc.text.match(/^---\r?\n[\s\S]*?\r?\n---/)?.[0].split("\n").length ?? 0)) {
			properties.open = true;
			return properties;
		}
		return block?.hidden ? root.querySelector<HTMLElement>(".wiki-document-heading h1") : undefined;
	}
	block.querySelectorAll("details").forEach(element => { element.open = true; });
	block.querySelector<HTMLElement>("[data-wiki-code-folded] [data-code-fold]")?.click();
	return block;
}

/** Scroll to the actual word, even in very tall blocks. Avoid inserting spans
 * in the editor: they would move the caret and affect native undo/Markdown. */
function revealMatch(root: HTMLElement, block: HTMLElement, jump: WikiLocation) {
	const query = jump.query?.toLocaleLowerCase();
	if (!query || !block.matches("[data-source-start]")) return;
	const nodes: Text[] = [];
	const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
	let node: Node | null, text = "";
	while ((node = walker.nextNode())) {
		if (node.parentElement?.closest("[data-rich-ui]")) continue;
		nodes.push(node as Text);
		text += node.textContent;
	}
	const lower = text.toLocaleLowerCase();
	const snippet = jump.snippet?.trim().toLocaleLowerCase() ?? "";
	// A fenced code block starts one source line before its displayed code.
	const code = block.querySelector<HTMLElement>("pre > code");
	const row = (jump.line ?? 0) - Number(block.dataset.sourceStart) - Number(!!code);
	const offset = row > 0 ? lower.split("\n", row).join("\n").length + 1 : 0;
	const context = snippet || query;
	const match = lower.indexOf(context, offset);
	const from = match >= 0 ? match : lower.indexOf(context);
	const start = lower.indexOf(query, Math.max(0, from));
	if (start < 0) return;
	const range = document.createRange();
	let at = 0;
	for (const part of nodes) {
		const end = at + part.length;
		if (at <= start && start < end) range.setStart(part, start - at);
		if (start + query.length <= end) { range.setEnd(part, start + query.length - at); break; }
		at = end;
	}
	if (range.collapsed) return;
	const center = (element: HTMLElement) => {
		const bounds = element.getBoundingClientRect(), rect = range.getBoundingClientRect();
		if (element.scrollHeight > element.clientHeight) element.scrollTop += rect.top - bounds.top + (rect.height - element.clientHeight) / 2;
		if (element.scrollWidth > element.clientWidth && (rect.left < bounds.left || rect.right > bounds.right)) {
			element.scrollLeft += rect.left - bounds.left + (rect.width - element.clientWidth) / 2;
		}
	};
	if (code) { center(code); center(code.parentElement!); }
	center(root);
	if (typeof Highlight !== "undefined" && CSS.highlights) {
		const mark = new Highlight(range);
		mark.priority = 10;
		CSS.highlights.set("wiki-match", mark);
		return () => { if (CSS.highlights.get("wiki-match") === mark) CSS.highlights.delete("wiki-match"); };
	}
}

/** Navigation is consumed once, after the selected editor and its saved reading position mount. */
export function useWikiLocation(scroll: RefObject<HTMLDivElement>, doc: WikiDocument | null, jump: WikiLocation | undefined,
	ready: boolean, onMiss: () => void) {
	const consumed = useRef<WikiLocation>();
	const onMissing = useRef(onMiss);
	onMissing.current = onMiss;
	const document = useRef(doc);
	document.current = doc;
	useLayoutEffect(() => {
		const root = scroll.current;
		if (!root || !ready || !jump || jump === consumed.current || jump.page) return;
		let hit: HTMLElement | null | undefined, timer: number | undefined;
		let unmark: (() => void) | undefined;
		const clear = () => { hit?.removeAttribute("data-wiki-hit"); unmark?.(); };
		const frame = requestAnimationFrame(() => {
			if (!document.current) return;
			consumed.current = jump;
			if (jump.position) {
				root.scrollTop = jump.position.top;
				const code = root.querySelector<HTMLTextAreaElement>("textarea.fp-editor");
				if (code) code.scrollTop = jump.position.codeTop ?? 0;
				return;
			}
			try { hit = findTarget(root, document.current, jump); } catch { /* Malformed notebook or replaced file. */ }
			if (!hit) { onMissing.current(); return; }
			hit.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
			hit.dataset.wikiHit = "";
			unmark = revealMatch(root, hit, jump);
			timer = window.setTimeout(clear, 3000);
		});
		return () => { cancelAnimationFrame(frame); clearTimeout(timer); clear(); };
	}, [scroll, jump, ready]);
}
