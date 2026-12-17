import { visit } from "unist-util-visit";
import type { Root as HtmlRoot } from "hast";
import remarkMath from "remark-math";
import { remarkRichMath, paintMath } from "./rich-math";
import { cleanRichHtml, cleanStyle, controlledBlock, canonicalDisclosures } from "./rich-content";
import { disclosureSpans, spansAreSafe } from "./rich-disclosure";
import { remarkTextHighlight, textHighlightColor } from "./remark-text-highlight";
import { richCodeText } from "./rich-code-text";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { unified, type PluggableList } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { remarkHighlightBlock } from "./remark-highlight-block";
import rehypeHighlight from "rehype-highlight";
import { common } from "lowlight";
import { extraCodeLanguages } from "./hljs-lite";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import type { Root, RootContent } from "mdast";
import { renderWikiLinks, wikiMetadata } from "./wiki-document";

import { wikiProperties } from "./wiki-properties";
import { findToc, TOC_END, TOC_START, tocItems, updateToc } from "./markdown-toc";
import { CELL_TARGET_ATTRIBUTE as CELL_TARGET, COLUMN_TARGET_ATTRIBUTE as COLUMN_TARGET, ROW_TARGET_ATTRIBUTE as ROW_TARGET } from "./table-geometry";

const codeHighlightPlugins: PluggableList = [[rehypeHighlight, { languages: { ...common, ...extraCodeLanguages } }]];

function preserveFenceMeta() {
	return (tree: HtmlRoot) => {
		visit(tree, "element", node => {
			if (node.tagName === "code" && typeof node.data?.meta === "string") {
				node.properties["data-fence-meta"] = node.data.meta;
			}
		});
	};
}

interface SourceBlock {
	raw: string;
	prefix: string;
	html: string;
	protected: boolean;
	hidden?: boolean;
	/** A hand-written disclosure: rendered folded, but never rewritten to carry editor attributes. */
	bare?: boolean;
	/** Generated table of contents; its list is rebuilt from headings, never edited. */
	toc?: boolean;
}
export interface RichLabels { source: string; toc: string; tocEmpty: string; tocRemove: string }
export interface RichDocument {
	source: string;
	blocks: SourceBlock[];
	suffix: string;
}
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
function codeFenceMarkdown(node: HTMLElement): string {
	const code = node.querySelector("code");
	const text = richCodeText(code ?? node);
	const detected = code?.className.match(/language-([^\s]+)/)?.[1] ?? "";
	const lang = detected === "plaintext" ? "" : detected;
	const fence = "`".repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length + 1)));
	return `\n\n${fence}${lang}${code?.dataset.fenceMeta ? " " + code.dataset.fenceMeta : ""}\n${text.replace(/\n$/, "")}\n${fence}\n\n`;
}
const converter = new TurndownService({
	headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-",
	blankReplacement: (_content, node) => {
		if (node.nodeName === "BLOCKQUOTE" && node.hasAttribute("data-rich-highlight")) return `\n\n> [!${(node.getAttribute("data-rich-highlight") || "note").toUpperCase()}]\n> \n\n`;
		if (node.nodeName === "PRE") return codeFenceMarkdown(node);
		const fences = Array.from(node.querySelectorAll("pre"));
		if (fences.length) return fences.map(codeFenceMarkdown).join("\n\n");
		return "isBlock" in node && node.isBlock ? "\n\n" : "";
	},
});
converter.use(gfm);
converter.addRule("textHighlight", {
	filter: (node) => node.nodeName === "SPAN" && !!textHighlightColor((node as HTMLElement).style.backgroundColor),
	replacement: (content, node) => {
		const color = textHighlightColor((node as HTMLElement).style.backgroundColor)!;
		return `<mark style="background-color: ${color.hex}">${content}</mark>`;
	},
});
converter.addRule("highlightBlock", {
	filter: (node) => node.nodeName === "BLOCKQUOTE" && node.hasAttribute("data-rich-highlight"),
	replacement: (content, node) => `\n\n> [!${(node.getAttribute("data-rich-highlight") || "note").toUpperCase()}]\n` + content.trim().split("\n").map((line) => "> " + line).join("\n") + "\n\n",
});
converter.addRule("controlledFormat", {
	filter: node => ((["UL", "OL"].includes(node.nodeName) && !!node.querySelector("li[style]")) || (node.nodeName === "TABLE" && [...node.querySelectorAll<HTMLElement>("td,th")].some(cell => !!cell.style.lineHeight || !!cell.style.fontSize))) || ["DETAILS", "FIGURE", "U", "SUB", "SUP"].includes(node.nodeName) || (!!cleanStyle((node as HTMLElement).style) && !["TH", "TD"].includes(node.nodeName) && !(node.nodeName === "SPAN" && textHighlightColor((node as HTMLElement).style.backgroundColor) && (node as HTMLElement).style.length === 1)),
	replacement: (_content, node) => {
		const clone = node.cloneNode(true) as HTMLElement;
		if (["P", "DIV", "UL", "OL", "TABLE", "H1", "H2", "H3", "H4", "H5", "H6"].includes(clone.tagName)) clone.dataset.richFormat = "";
		const html = cleanRichHtml(clone.outerHTML) ?? "";
		return ["DETAILS", "FIGURE", "P", "DIV", "UL", "OL", "TABLE", "H1", "H2", "H3", "H4", "H5", "H6"].includes(clone.tagName) ? `\n\n${html}\n\n` : html;
	},
});
converter.addRule("taskCheckbox", {
	filter: (node) => node.nodeName === "INPUT" && node.getAttribute("type") === "checkbox",
	replacement: (_content, node) => (node as HTMLInputElement).checked ? "[x] " : "[ ] ",
});
converter.addRule("preservedSource", {
	filter: (node) => node.hasAttribute("data-rich-source"),
	replacement: (_content, node) => "\n\n" + node.getAttribute("data-rich-source") + "\n\n",
});
converter.addRule("preservedInlineSource", {
	filter: (node) => node.hasAttribute("data-rich-inline"),
	replacement: (_content, node) => node.getAttribute("data-rich-inline") ?? "",
});
converter.addRule("math", {
	filter: node => node.hasAttribute("data-rich-math-source"),
	replacement: (_content, node) => {
		const element = node as HTMLElement;
		const source = element.dataset.richMathSource ?? "";
		return element.dataset.richMathDisplay === "true" ? `\n\n${source}\n\n` : source;
	},
});
converter.addRule("wikiLink", {
	filter: (node) => node.nodeName === "A" && (node.getAttribute("href") ?? "").startsWith("#wiki="),
	replacement: (content, node) => {
		let target: string;
		try { target = decodeURIComponent(node.getAttribute("href")!.slice(6)); } catch { return content; }
		return `[[${target}${content === target ? "" : "|" + content}]]`;
	},
});
converter.addRule("codeFence", {
	filter: "pre",
	replacement: (_content, node) => {
		return codeFenceMarkdown(node as HTMLElement);
	},
});
converter.addRule("tableBreak", {
	filter: "br",
	replacement: (_content, node) => node.closest("td, th") ? "<br>" : "  \n",
});
// Escape pipes within table cells rather than accidentally adding columns.
converter.addRule("tableCell", {
	filter: ["th", "td"],
	replacement: (content, node) => {
		const index = Array.from(node.parentNode?.childNodes ?? []).indexOf(node);
		return (index === 0 ? "| " : " ") + content.trim().replace(/\|/g, "\\|").replace(/\n/g, "<br>") + " |";
	},
});

function needsSource(node: RootContent, nested = false): boolean {
	if (node.type === "html") return !nested;
	if (["definition", "footnoteDefinition", "footnoteReference"].includes(node.type)) return true;
	return "children" in node && node.children.some((child) => needsSource(child as RootContent, true));
}

/** Controlled blocks can also occur inside a list, quote or disclosure body. */
function controlledBlocks() {
	return (tree: Root) => {
		const visit = (node: Root | RootContent) => {
			if (!("children" in node)) return;
			for (let i = 0; i < node.children.length; i++) {
				const child = node.children[i];
				if (child.type === "html") {
					const html = controlledBlock(child.value);
					if (html !== null) {
						const parsed = new DOMParser().parseFromString(html, "text/html");
						const convert = (dom: Node): import("hast").ElementContent => {
							if (!(dom instanceof Element)) return { type: "text", value: dom.textContent ?? "" };
							return { type: "element", tagName: dom.tagName.toLowerCase(), properties: Object.fromEntries([...dom.attributes].map(a => [a.name, a.value])), children: [...dom.childNodes].map(convert) };
						};
						node.children[i] = { type: "paragraph", children: [], data: { hName: "div", hChildren: [...parsed.body.childNodes].map(convert) } };
					}
				} else visit(child as RootContent);
			}
		};
		visit(tree);
	};
}

interface InlineTree { type: string; value?: string; children?: InlineTree[]; }
function controlledInline() {
	return (tree: Root) => {
		const visit = (node: InlineTree) => {
			if (!node.children) return;
			for (let i = 0; i < node.children.length; i++) {
				const start = node.children[i];
				// Styled spans serialize their nested emphasis as safe HTML, too.
				const match = start.type === "html" && start.value?.match(/^<(span|u|sub|sup|b|strong|i|em|s|del|mark)\b[^>]*>$/i);
				if (!match) continue;
				let depth = 1, end = i + 1;
				for (; end < node.children.length; end++) {
					const item = node.children[end];
					if (item.type !== "html") continue;
					if (new RegExp(`^<${match[1]}\\b`, "i").test(item.value ?? "")) depth++;
					if (item.value?.toLowerCase() === `</${match[1].toLowerCase()}>` && --depth === 0) break;
				}
				if (end === node.children.length) continue;
				const safe = cleanRichHtml(start.value + `</${match[1]}>`);
				if (safe === null) continue;
				const element = new DOMParser().parseFromString(safe, "text/html").body.firstElementChild;
				const replacement = { type: "emphasis", children: node.children.slice(i + 1, end), data: { hName: match[1].toLowerCase(), hProperties: { style: element?.getAttribute("style") ?? "" } } };
				node.children.splice(i, end - i + 1, replacement);
			}
			node.children.forEach(visit);
		};
		visit(tree);
	};
}

/** Keep inline HTML literal and inert without downgrading its containing table/list. */
function preserveInlineHtml() {
	return (tree: Root) => {
		const visit = (node: Root | RootContent) => {
			if (!("children" in node)) return;
			for (let i = 0; i < node.children.length; i++) {
				const child = node.children[i];
				if (child.type === "html" && node.type !== "root") {
					if (/^<br\s*\/?>(?:\r?\n)?$/i.test(child.value)) {
						node.children[i] = { type: "break" };
					} else {
						node.children[i] = {
							type: "text", value: child.value,
							data: { hName: "span", hProperties: { "data-rich-inline": child.value, contentEditable: "false" },
								hChildren: [{ type: "text", value: child.value }] },
						};
					}
				} else visit(child as RootContent);
			}
		};
		visit(tree);
	};
}

/** A hand-written disclosure renders folded and editable; its body is ordinary Markdown. */
function disclosureMarkup(raw: string, wiki: boolean, definitions: string): string {
	const body = raw.replace(/^\s*<details(?:\s[^>]*)?>/i, "").replace(/<\/details\s*>\s*$/i, "");
	const summary = body.match(/^\s*<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i);
	const rest = summary ? body.slice(summary[0].length) : body;
	const title = summary ? cleanRichHtml(summary[1]) ?? renderToStaticMarkup(<>{summary[1]}</>) : "";
	const rendered = renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm, remarkMath, remarkRichMath, remarkTextHighlight, controlledBlocks, controlledInline, preserveInlineHtml, remarkHighlightBlock]} rehypePlugins={wiki ? [preserveFenceMeta] : [preserveFenceMeta, ...codeHighlightPlugins]}>{(wiki ? renderWikiLinks(rest) : rest) + "\n\n" + definitions}</ReactMarkdown>);
	// No attribute is written here: `bare` decides at save time whether the source keeps
	// its hand-written `<details>` or the editor's own controlled format.
	return `<details><summary>${title}</summary>${rendered}</details>`;
}

/** Preserve source slices, including definitions/HTML/front matter, independently of editable DOM. */
export function prepareRichDocument(source: string, wiki = false): RichDocument {
	const blocks: SourceBlock[] = [];
	const nodes = parser.parse(source).children;
	// Pair a hand-written <details> back into one slice: Markdown emits the opener, the
	// body and the closer as separate sibling nodes, so per-node blocks would tear the
	// construct apart and strand `</details>` in a source box of its own.
	const seriesNodes = nodes.map(node => ({ type: node.type, start: node.position?.start.offset ?? 0, end: node.position?.end.offset ?? 0, value: node.type === "html" ? node.value : undefined }));
	const spans = spansAreSafe(source, seriesNodes, disclosureSpans(source, seriesNodes));
	const spanByStart = new Map([...spans.values()].map(span => [span.start, span]));
	const definitions = nodes.filter((node) => node.type === "definition").map((node) => source.slice(node.position?.start.offset, node.position?.end.offset)).join("\n");
	const frontMatter = source.match(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/)?.[0];
	const metadata = wiki ? wikiMetadata(source) : null;
	const properties = wiki ? wikiProperties(source).ranges : [];
	let firstHeading = true;
	let end = 0;
	const toc = findToc(source);
	if (frontMatter) {
		blocks.push({ raw: frontMatter.trimEnd(), prefix: "", html: "", protected: true, hidden: wiki });
		end = frontMatter.trimEnd().length;
	}
	for (const node of nodes) {
		const start = node.position?.start.offset;
		const stop = node.position?.end.offset;
		if (start === undefined || stop === undefined || start < end) continue;
		if (toc && start === toc.start) {
			blocks.push({ raw: source.slice(toc.start, toc.end), prefix: source.slice(end, start), html: "", protected: true, toc: true });
			end = toc.end;
			continue;
		}
		const span = spanByStart.get(start);
		if (span) {
			// One disclosure, one block: the gap before the span stays `prefix`, everything
			// inside it stays inside `raw`, so prefix + raw + suffix rebuilds the source.
			blocks.push({ raw: source.slice(span.start, span.end), prefix: source.slice(end, start), protected: false, hidden: properties.some(range => range.start === start && range.end === span.end), bare: span.bare, html: disclosureMarkup(source.slice(span.start, span.end), wiki, definitions) });
			end = span.end;
			continue;
		}
		const raw = source.slice(start, stop);
		// Saving an edited hand-written disclosure produces a single compact HTML node.
		// It has no editor marker, but still uses the controlled HTML format on reload.
		const bare = node.type === "html" && /^<details><summary>.*?<\/summary>.*<\/details>$/.test(raw);
		const controlled = bare ? cleanRichHtml(raw) : node.type === "html" ? controlledBlock(raw) : null;
		const protectedBlock = controlled === null && needsSource(node);
		const hidden = properties.some(range => range.start === start && range.end === stop) || (!!metadata && firstHeading && node.type === "heading" && node.depth === 1 && metadata.readingBody !== metadata.body);
		if (node.type === "heading" && node.depth === 1) firstHeading = false;
		blocks.push({
			raw, prefix: source.slice(end, start), protected: protectedBlock, hidden, bare,
			html: controlled ?? (protectedBlock ? "" : renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm, remarkMath, remarkRichMath, remarkTextHighlight, controlledBlocks, controlledInline, preserveInlineHtml, remarkHighlightBlock]} rehypePlugins={wiki ? [preserveFenceMeta] : [preserveFenceMeta, ...codeHighlightPlugins]}>{(wiki ? renderWikiLinks(raw) : raw) + "\n\n" + definitions}</ReactMarkdown>)),
		});
		end = stop;
	}
	return { source, blocks, suffix: source.slice(end) };
}

/** Clickable, non-editable rendering of the generated list; editor-only controls are stripped on save. */
export function renderToc(wrapper: HTMLElement, source: string, labels: RichLabels): void {
	const doc = wrapper.ownerDocument;
	wrapper.contentEditable = "false";
	wrapper.dataset.richToc = "";
	wrapper.classList.add("rich-toc");
	const head = doc.createElement("div");
	head.className = "rich-toc-head";
	head.dataset.richUi = "";
	const title = doc.createElement("strong");
	title.textContent = labels.toc;
	const remove = doc.createElement("button");
	remove.type = "button";
	remove.dataset.richTocRemove = "";
	remove.textContent = labels.tocRemove;
	head.append(title, remove);
	const items = tocItems(source);
	const list = doc.createElement("ul");
	const top = Math.min(...items.map(item => item.depth));
	items.forEach((item, index) => {
		const entry = doc.createElement("li");
		const level = item.depth - top;
		entry.style.setProperty("--toc-level", String(level));
		// A data attribute as well: the level drives weight/colour, and matching on a
		// serialized custom property in CSS is brittle.
		entry.dataset.tocLevel = String(level);
		const link = doc.createElement("a");
		link.href = `#${item.slug}`;
		link.dataset.richTocIndex = String(index);
		link.textContent = item.text;
		entry.append(link);
		list.append(entry);
	});
	if (!items.length) {
		const empty = doc.createElement("p");
		empty.textContent = labels.tocEmpty;
		wrapper.replaceChildren(head, empty);
	} else wrapper.replaceChildren(head, list);
}

/** Initialize only on open or an external source replacement, never on a keystroke. */
export function mountRichDocument(root: HTMLElement, document: RichDocument, labels: RichLabels): void {
	const sourceLabel = labels.source;
	root.replaceChildren();
	let sourceLine = 1;
	document.blocks.forEach((block, index) => {
		sourceLine += block.prefix.split("\n").length - 1;
		const startLine = sourceLine;
		const wrapper = root.ownerDocument.createElement("div");
		wrapper.dataset.richBlock = String(index);
		wrapper.dataset.sourceStart = String(startLine);
		wrapper.dataset.sourceEnd = String(startLine + block.raw.split("\n").length - 1);
		wrapper.className = "rich-block";
		wrapper.hidden = !!block.hidden;
		if (block.toc) {
			wrapper.dataset.richSource = block.raw;
			renderToc(wrapper, document.source, labels);
		} else if (block.protected) {
			wrapper.contentEditable = "false";
			wrapper.dataset.richSource = block.raw;
			wrapper.classList.add("rich-source-block");
			const label = root.ownerDocument.createElement("small");
			label.textContent = sourceLabel;
			const code = root.ownerDocument.createElement("pre");
			code.textContent = block.raw;
			wrapper.append(label, code);
		} else {
			// HTML is produced by ReactMarkdown with its default URL/HTML safety policy.
			wrapper.innerHTML = block.html;
			// Browser table navigation needs editable landing blocks, including after reload.
			if (wrapper.firstElementChild?.tagName === "TABLE") {
				const before = root.ownerDocument.createElement("p"); before.className = "rich-table-boundary"; before.append(root.ownerDocument.createElement("br")); wrapper.prepend(before);
			}
			if (wrapper.lastElementChild?.tagName === "TABLE") {
				const after = root.ownerDocument.createElement("p"); after.className = "rich-table-boundary"; after.append(root.ownerDocument.createElement("br")); wrapper.append(after);
			}
		}
		wrapper.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach((input) => { input.disabled = false; });
		wrapper.querySelectorAll<HTMLElement>("[data-rich-math]").forEach(paintMath);
		root.append(wrapper);
		sourceLine += block.raw.split("\n").length - 1;
		block.html = richBlockBaseline(wrapper);
	});
	if (!document.blocks.length) root.innerHTML = "<p><br></p>";
}

/** Compare rendered content without transient controls, including both th and td gutters. */
export function richBlockBaseline(block: HTMLElement): string {
	if (!block.querySelector("[data-rich-ui], [data-rich-collapse], details")) return block.innerHTML;
	const copy = block.cloneNode(true) as HTMLElement;
	canonicalDisclosures(copy);
	copy.querySelectorAll("[data-rich-ui]").forEach(node => node.remove());
	return copy.innerHTML;
}

function serializeElement(node: Node, root: HTMLElement): string {
	const holder = root.ownerDocument.createElement("div");
	holder.append(node.cloneNode(true));
	// The caret stops on either side of a table are not Markdown hard breaks.
	holder.querySelectorAll("p.rich-table-boundary").forEach(paragraph => {
		if (!paragraph.textContent && !paragraph.querySelector(":not(br)")) paragraph.remove();
	});
	// Chromium indent produces a sibling UL inside UL. Normalize only the serialization
	// clone, keeping the native editing DOM/undo history intact.
	holder.querySelectorAll("ul > ul, ul > ol, ol > ul, ol > ol").forEach(list => {
		const previous = list.previousElementSibling;
		if (previous?.tagName === "LI") previous.append(list);
	});
	// ReactMarkdown emits CSS alignment; Turndown's GFM rules read HTML align.
	holder.querySelectorAll<HTMLElement>("th, td").forEach((cell) => {
		const alignment = cell.style.textAlign;
		if (["left", "center", "right"].includes(alignment)) cell.setAttribute("align", alignment);
	});
	return converter.turndown(holder);
}

/**
 * A hand-written `<details>` was never given `data-rich-collapse` by its author, so an
 * edit must not hand it back carrying the editor's bookkeeping attribute. Only the
 * marker this editor adds is removed; an author-supplied attribute is left alone.
 */
function stripEditorDisclosure(markdown: string): string {
	return markdown.replace(/<details data-rich-collapse(="")?([^>]*)>/gi, "<details$2>");
}

/** Only edit the serialization clone, never the live editing DOM. */
function removeEditorMarkup(root: HTMLElement) {
	root.querySelectorAll("pre > code[tabindex]").forEach(code => code.removeAttribute("tabindex"));
	root.querySelectorAll("[data-code-selected]").forEach(pre => pre.removeAttribute("data-code-selected"));
	root.querySelectorAll("[data-rich-math]").forEach(element => { for (const attribute of ["tabindex", "role", "aria-label"]) element.removeAttribute(attribute); });
	root.querySelectorAll("[data-table-selected]").forEach(table => table.removeAttribute("data-table-selected"));
	// Table targeting is editor state: the highlight must never reach saved Markdown.
	for (const attribute of [ROW_TARGET, COLUMN_TARGET, CELL_TARGET]) {
		root.querySelectorAll(`[${attribute}]`).forEach(node => node.removeAttribute(attribute));
	}
	root.querySelectorAll("table.rich-table-empty").forEach(table => {
		table.classList.remove("rich-table-empty");
		if (!table.className) table.removeAttribute("class");
	});
	root.querySelectorAll<HTMLElement>("[data-rich-tail]").forEach(paragraph => {
		if (!paragraph.textContent && !paragraph.querySelector("img,table,pre,hr,input")) paragraph.remove();
		else paragraph.removeAttribute("data-rich-tail");
	});
	root.querySelectorAll<HTMLElement>("pre:has(.wiki-code-gutter)").forEach(pre => {
		pre.removeAttribute("data-wiki-code-folded");
		pre.style.removeProperty("height");
		if (!pre.getAttribute("style")) pre.removeAttribute("style");
	});
	root.querySelectorAll("[data-wiki-placeholder]").forEach(node => node.removeAttribute("data-wiki-placeholder"));
	root.querySelectorAll<HTMLElement>("[data-rich-typing]").forEach(span => {
		const walker = root.ownerDocument.createTreeWalker(span, NodeFilter.SHOW_TEXT);
		let text: Node | null; while ((text = walker.nextNode())) text.textContent = text.textContent?.replace(/\u200b/g, "") ?? "";
		span.removeAttribute("data-rich-typing"); if (!span.textContent && !span.querySelector("img,input,br")) span.remove();
	});
	canonicalDisclosures(root);
	root.querySelectorAll<HTMLElement>("[data-rich-ui]").forEach((node) => node.remove());
	// The diagram preview is editor chrome: folding classes must not reach saved Markdown.
	root.querySelectorAll<HTMLElement>("pre.wiki-mermaid").forEach((pre) => pre.classList.remove("wiki-mermaid", "wiki-mermaid-source-hidden"));
	root.querySelectorAll<HTMLImageElement>("img[data-rich-image-src]").forEach((img) => {
		img.setAttribute("src", img.dataset.richImageSrc!);
		img.removeAttribute("data-rich-image-src");
	});
}

function sourceForChild(child: Node, block: SourceBlock | undefined, root: HTMLElement): string {
	if (!block && child instanceof HTMLElement && child.hasAttribute("data-rich-toc")) return TOC_START + "\n" + TOC_END;
	if (block?.protected || (block && child instanceof HTMLElement && child.tagName === "DIV" && child.innerHTML === block.html)) return block.raw;
	const text = serializeElement(child, root);
	return block?.bare ? stripEditorDisclosure(text) : text;
}

/** Untouched blocks round-trip byte-for-byte. Only edited blocks go through HTML → Markdown. */
export function readRichDocument(root: HTMLElement, document: RichDocument): string {
	root = root.cloneNode(true) as HTMLElement;
	removeEditorMarkup(root);
	// Hidden metadata/title are outside the editable reading surface. A select-all
	// replacement must not delete them along with the visible body.
	for (let index = document.blocks.length - 1; index >= 0; index--) {
		const block = document.blocks[index];
		if (!block.hidden || root.querySelector(`[data-rich-block="${index}"]`)) continue;
		const restored = root.ownerDocument.createElement("div");
		restored.dataset.richBlock = String(index); restored.innerHTML = block.html;
		const next = [...root.children].find(child => Number((child as HTMLElement).dataset.richBlock) > index);
		if (next) root.insertBefore(restored, next); else root.prepend(restored);
	}
	const seen = new Set<number>();
	const parts: string[] = [];
	for (const child of Array.from(root.childNodes)) {
		const id = child instanceof HTMLElement ? child.dataset.richBlock : undefined;
		const index = id === undefined ? -1 : Number(id);
		const block = seen.has(index) ? undefined : document.blocks[index];
		if (block) seen.add(index);
		const text = sourceForChild(child, block, root);
		if (block || text) parts.push((block?.prefix || (parts.length ? "\n\n" : "")) + text);
	}
	return updateToc(parts.join("") + (parts.length ? document.suffix : ""));
}

/**
 * Wiki documents retain the source and current line range per live block. takeRecords() includes
 * this very input, even when the observer callback has not run yet (IME, undo).
 * When the browser moves or duplicates block IDs, use the full recovery path.
 */
export function trackRichBlocks(root: HTMLElement, document: RichDocument) {
	const parts = new WeakMap<Node, { text: string; breaks: number }>();
	const lineBreaks = (s: string) => s.split("\n").length - 1;
	const prefixes = document.blocks.map(block => lineBreaks(block.prefix));
	const hidden = new Set<number>();
	document.blocks.forEach((block, i) => { if (block.hidden) hidden.add(i); });
	for (const child of root.children) {
		const block = document.blocks[Number((child as HTMLElement).dataset.richBlock)];
		if (block) parts.set(child, { text: block.raw, breaks: lineBreaks(block.raw) });
	}
	let structural = false;
	const invalidate = (records: MutationRecord[]) => {
		for (const record of records) {
			const target = record.target instanceof Element ? record.target : record.target.parentElement;
			if (!target || target.closest("[data-rich-ui]")) continue;
			if (record.type === "attributes" && ["data-source-start", "data-source-end", "data-wiki-hit", "data-code-selected", "data-table-selected", "tabindex"].includes(record.attributeName!)) continue;
			if (record.type === "childList" && [...record.addedNodes, ...record.removedNodes].every(node => node instanceof Element && node.hasAttribute("data-rich-ui"))) continue;
			if (record.type !== "characterData" || !target.closest("p,h1,h2,h3,h4,h5,h6,li") || target.closest("pre,table,code")) structural = true;
			let node = record.target;
			while (node.parentNode && node.parentNode !== root) node = node.parentNode;
			if (node.parentNode === root) parts.delete(node);
			if (record.target === root) for (const added of record.addedNodes) parts.delete(added);
		}
	};
	const observer = new MutationObserver(invalidate);
	observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
	function read() {
		invalidate(observer.takeRecords());
		const redecorate = structural;
		structural = false;
		const seen = new Set<number>(), output: string[] = [];
		const recover = () => ({ text: readRichDocument(root, document), redecorate: true });
		let line = 1;
		for (const child of root.childNodes) {
			const index = child instanceof HTMLElement ? Number(child.dataset.richBlock) : -1;
			const block = document.blocks[index];
			if (block && seen.has(index)) return recover();
			if (block) seen.add(index);
			let part = parts.get(child);
			if (!part) {
				const holder = root.ownerDocument.createElement("div");
				holder.append(child.cloneNode(true));
				removeEditorMarkup(holder);
				const text = holder.firstChild ? sourceForChild(holder.firstChild, block, holder) : "";
				part = { text, breaks: lineBreaks(text) };
				parts.set(child, part);
			}
			if (!block && !part.text) continue;
			const prefix = block?.prefix || (output.length ? "\n\n" : "");
			line += block?.prefix ? prefixes[index] : prefix.length;
			output.push(prefix, part.text);
			if (child instanceof HTMLElement) {
				if (Number(child.dataset.sourceStart) !== line) child.dataset.sourceStart = String(line);
				if (Number(child.dataset.sourceEnd) !== line + part.breaks) child.dataset.sourceEnd = String(line + part.breaks);
			}
			line += part.breaks;
		}
		for (const index of hidden) if (!seen.has(index)) return recover();
		return { text: updateToc(output.join("") + (output.length ? document.suffix : "")), redecorate };
	}
	return { read, disconnect: () => observer.disconnect() };
}
