import { useChangeLinks } from "../changes-context";
import { WorkspacePathContext } from "../workspace-context";
import { openToolFile } from "./ChatFile";
import { remarkChangeLinks } from "../remark-change-links";
import { remarkReportContext } from "../remark-report-context";
import { remarkTextHighlight } from "../remark-text-highlight";
import { createContext, useContext, useState, memo, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import type { PluggableList } from "unified";
import { visit } from "unist-util-visit";
import type { Root } from "mdast";
import remarkGfm from "remark-gfm";
import { remarkHighlightBlock } from "../remark-highlight-block";
import rehypeHighlight from "rehype-highlight";
import { common } from "lowlight";
import { extraCodeLanguages } from "../hljs-lite";
import { isCjkDominant } from "../text-script";
import { remarkCjkAutolink } from "../remark-cjk-autolink";
import { useT } from "../i18n";
import { UiIcon } from "./UiIcon";
import { CopyButton } from "./copy-button";
import { MermaidDiagram } from "./MermaidDiagram";
import { DesignTree } from "./DesignTree";
import { parseTextTree } from "../design-tree";

interface MarkdownProps {
	text: string;
	imageSrc?: (source: string) => string;
	/** Source positions let the file preview quote rendered text with Markdown syntax. */
	sourceLines?: boolean;
	/** Interpret local file references in user-pasted text. */
	fileLinks?: boolean;
}

function remarkShortTokens() {
	return (tree: Root) => {
		visit(tree, "inlineCode", node => {
			if (node.value.length >= 28) return;
			node.data ??= {};
			node.data.hProperties = { ...node.data.hProperties, "data-short-token": true };
		});
	};
}

/** Shared markdown pipeline + codeblock chrome (copy button). Exported so
 *  StreamMarkdown's per-segment renderers reuse the exact same configuration
 *  as this full-document renderer — streaming preview and final render must
 *  be visually identical. */
// remarkCjkAutolink 必须排在 remarkGfm 后面：它修的正是 gfm 自动链接把中文
// 标点吞进 URL 的结果。
export const remarkPlugins = [remarkGfm, remarkCjkAutolink, remarkHighlightBlock, remarkTextHighlight, remarkShortTokens];
export const rehypePlugins: PluggableList = [
	[rehypeHighlight, { detect: true, ignoreMissing: true, languages: { ...common, ...extraCodeLanguages } }],
];

const sourceLineComponents: Components = {
	p: ({ node, ...props }) => <p {...props} data-source-start={node?.position?.start.line} data-source-end={node?.position?.end.line} />,
	li: ({ node, ...props }) => <li {...props} data-source-start={node?.position?.start.line} data-source-end={node?.position?.end.line} />,
	h1: ({ node, ...props }) => <h1 {...props} data-source-start={node?.position?.start.line} data-source-end={node?.position?.end.line} />,
	h2: ({ node, ...props }) => <h2 {...props} data-source-start={node?.position?.start.line} data-source-end={node?.position?.end.line} />,
	h3: ({ node, ...props }) => <h3 {...props} data-source-start={node?.position?.start.line} data-source-end={node?.position?.end.line} />,
	h4: ({ node, ...props }) => <h4 {...props} data-source-start={node?.position?.start.line} data-source-end={node?.position?.end.line} />,
	h5: ({ node, ...props }) => <h5 {...props} data-source-start={node?.position?.start.line} data-source-end={node?.position?.end.line} />,
	h6: ({ node, ...props }) => <h6 {...props} data-source-start={node?.position?.start.line} data-source-end={node?.position?.end.line} />,
};

function compactStatusMarker(children: ReactNode): ReactNode {
	const parts = Array.isArray(children) ? [...children] : [children];
	const first = parts[0];
	if (typeof first !== "string") return children;
	const marker = /^[🔴🟠🟡🟢🔵🟣🟤⚫⚪]\uFE0F?/u.exec(first)?.[0];
	if (!marker) return children;
	parts[0] = first.slice(marker.length);
	return <><span className="md-status-marker">{marker}</span>{parts}</>;
}

/** Chat headings: a trailing "(不用你回答)" reads as a quiet subtitle, not part of the title. */
function withHeadingNote(children: ReactNode): ReactNode {
	const parts = Array.isArray(children) ? [...children] : [children];
	const last = parts.at(-1);
	if (typeof last !== "string") return compactStatusMarker(children);
	const match = /^([\s\S]*?\S)\s*[(（]([^()（）]{1,40})[)）]\s*$/.exec(last);
	if (!match && !(parts.length > 1 && /^\s*[(（]([^()（）]{1,40})[)）]\s*$/.test(last))) return compactStatusMarker(children);
	const note = match ? match[2] : last.replace(/^\s*[(（]|[)）]\s*$/g, "");
	parts[parts.length - 1] = match ? match[1] : "";
	return <>{compactStatusMarker(parts)}<small className="md-heading-note">{note}</small></>;
}

const headingNotes: Components = Object.fromEntries((["h1", "h2", "h3", "h4"] as const).map(Tag => [Tag, ({ node: _node, children, ...props }: JSX.IntrinsicElements["h2"] & { node?: unknown }) => <Tag {...props}>{withHeadingNote(children)}</Tag>]));

export const ReportConclusion = createContext(false);
export const ReplyDocument = createContext(false);

const replyComponents: Components = {
	th: ({ node: _node, children, ...props }) => <th {...props} data-sequence={!props.style?.textAlign && /^(顺序|序号|order|no\.?|#)$/i.test(codeText(children).trim()) || undefined}>{children}</th>,
	table: ({ node: _node, ...props }) => <div className="reply-table"><table {...props} /></div>,
	td: ({ node: _node, children, ...props }) => {
		const value = codeText(children).trim();
		const numeric = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?(?:%|\s*:\s*\d+(?:\.\d+)?)?$/.test(value);
		const hex = /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value);
		return <td {...props} data-numeric={numeric && !props.style?.textAlign || undefined}>{hex && <span aria-hidden="true" className="reply-color-swatch" style={{ backgroundColor: value }} />}{children}</td>;
	},
};

export function MarkdownBody({ text, imageSrc, sourceLines, fileLinks }: MarkdownProps) {
	const reply = useContext(ReplyDocument);
	const report = useContext(ReportConclusion);
	const workspace = useContext(WorkspacePathContext);
	const changes = useChangeLinks();
	const links = changes && !sourceLines ? [...remarkPlugins, remarkChangeLinks(changes.files.map(file => file.path))] : remarkPlugins;
	return (
		<ReactMarkdown remarkPlugins={report && reply && !sourceLines ? [...links, remarkReportContext] : links} rehypePlugins={rehypePlugins} components={{ ...(reply ? replyComponents : {}), pre: ({ children, ...props }) => <PreWithCopy {...props} fileLinks={fileLinks}>{children}</PreWithCopy>, li: RouteListItem, a: ({ node: _node, href, children, ...props }) => {
			const pr = /^https?:\/\/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)(?:[?#].*)?$/.exec(href ?? "");
			return <a {...props} href={href} className={pr ? "pr-reference" : undefined} onClick={event => {
				if (href?.startsWith("#pi-evidence=")) {
					event.preventDefault();
					const id = /^#pi-evidence=(ev_[a-f0-9]{32})$/.exec(href)?.[1];
					const anchor = /:(\d+)(?:[-–]\d+)?\s*$/.exec(event.currentTarget.textContent ?? "");
					const line = anchor ? Number(anchor[1]) : undefined;
					if (id && event.currentTarget.closest(".msg-assistant")) {
						window.dispatchEvent(new CustomEvent("pi-harness:open-evidence", { detail: { id, line } }));
					}
				}
				else if (href?.startsWith("#pi-change=")) {
					event.preventDefault();
					const path = decodeLink(href.slice(11));
					if (path) changes?.show(changes.files, path);
				}
				else if (fileLinks && href?.startsWith("#pi-file=")) { event.preventDefault(); openLocalFile(href.slice(9)); }
				// Wiki uses the same transcript with Review disabled. Route file
				// links through its navigation guards even in the detached window.
				else if (workspace && href && !/^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(href)) {
					const [raw, anchor] = href.split("#");
					if (!/\.[a-z0-9]+$/i.test(raw)) return;
					event.preventDefault();
					const path = decodeLink(raw)?.replace(/^\.\//, "");
					if (!path) return;
					const file = changes?.files.find(file => file.path === path);
					if (file && changes) changes.show(changes.files, file.path);
					else openToolFile(path, Number(/^L(\d+)/.exec(anchor ?? "")?.[1]) || 1);
				}
			}}>{pr ? `#${pr[1]}` : children}</a>;
		}, ...(sourceLines ? sourceLineComponents : { ...headingNotes, strong: ({ children }) => <strong>{compactStatusMarker(children)}</strong> }), ...(imageSrc ? { img: ({ node: _node, src, ...props }) => <img {...props} src={imageSrc(src ?? "")} /> } : {}) }}>
			{text}
		</ReactMarkdown>
	);
}

/** GFM markdown with syntax highlighting; code blocks get a copy button. */
export const Markdown = memo(function Markdown({ text, imageSrc, sourceLines, fileLinks }: MarkdownProps) {
	// Chinese prose fills its em box, so the Latin 1.74 leading reads loose on it.
	// Classified from the text itself: a Chinese UI renders English replies too.
	const cjk = isCjkDominant(text);
	return (
		<div className={cjk ? "md md-cjk" : "md"}>
			<MarkdownBody text={text} imageSrc={imageSrc} sourceLines={sourceLines} fileLinks={fileLinks} />
		</div>
	);
});

export function PreWithCopy({ children, fileLinks, showLanguage, streaming, ...props }: JSX.IntrinsicElements["pre"] & {
	fileLinks?: boolean; showLanguage?: boolean; streaming?: boolean;
}) {
	const reply = useContext(ReplyDocument);
	const [wrap, setWrap] = useState(false);
	const t = useT();
	if (!streaming && isMermaidCodeBlock(children)) {
		return <MermaidDiagram code={codeText(children)} />;
	}
	const code = codeText(children);
	const child = Array.isArray(children) ? children[0] : children;
	const language = child && typeof child === "object" && "props" in child ? /language-([\w+-]+)/.exec(String(child.props.className ?? ""))?.[1] : undefined;
	const asciiTable = fileLinks && isAsciiTableCodeBlock(children);
	// Replies draw design trees as box-drawing art; user-pasted text keeps its exact shape.
	const tree = !streaming && !fileLinks && !showLanguage ? parseTextTree(code) : null;
	if (tree) return <DesignTree tree={tree} source={code} />;
	const copyState = streaming ? { disabled: true, description: t("streamingCodeCopy") } : {};
	if (reply) return <div className="codeblock reply-codeblock">
		<div className="codeblock-bar"><span>{language}</span>
			<button type="button" className="reply-wrap" aria-pressed={wrap} aria-label={t("toolWrap")} title={t("toolWrap")} onClick={() => setWrap(!wrap)}><UiIcon name="wrap" /></button>
			<CopyButton text={code} {...copyState} />
		</div>
		<pre {...props} data-wrap={wrap || undefined}>{children}</pre>
	</div>;
	return (
		<div className={`codeblock${asciiTable ? " ascii-table" : ""}`}>
			{showLanguage ? <div className="codeblock-heading"><span>{language}</span><CopyButton text={code} label {...copyState} /></div> : <>
				{language && <div className="codeblock-bar"><span>{language}</span><CopyButton text={code} {...copyState} /></div>}
				<CopyButton text={code} {...copyState} />
			</>}
			<pre {...props}>{asciiTable ? <code>{linkedFilePaths(code)}</code> : children}</pre>
		</div>
	);
}

function isAsciiTableCodeBlock(children: unknown): boolean {
	const child = Array.isArray(children) ? children[0] : children;
	return !!child && typeof child === "object" && "props" in child &&
		/(^|\s)language-ascii-table(\s|$)/.test(String((child as { props?: { className?: unknown } }).props?.className ?? ""));
}

function decodeLink(value: string) {
	try { return decodeURIComponent(value); }
	catch { return undefined; }
}

function openLocalFile(reference: string): void {
	const match = /^(.+):([1-9]\d*)$/.exec(reference);
	if (!match) return;
	const path = decodeLink(match[1]);
	if (path) openToolFile(path, Number(match[2]));
}

function linkedFilePaths(code: string) {
	const pattern = /((?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]+):([1-9]\d*)/g;
	const parts: (string | JSX.Element)[] = [];
	let offset = 0;
	for (const match of code.matchAll(pattern)) {
		const start = match.index;
		if (start > offset) parts.push(code.slice(offset, start));
		const reference = `${match[1]}:${match[2]}`;
		parts.push(<a key={start} href={`#pi-file=${encodeURIComponent(match[1])}:${match[2]}`} onClick={(event) => { event.preventDefault(); openLocalFile(`${encodeURIComponent(match[1])}:${match[2]}`); }}>{reference}</a>);
		offset = start + match[0].length;
	}
	if (offset < code.length) parts.push(code.slice(offset));
	return parts;
}

/** True when `children` is the single ```mermaid fenced-code element that
 *  react-markdown/rehype-highlight hand to a <pre>'s children. */
function isMermaidCodeBlock(children: unknown): boolean {
	const child = Array.isArray(children) ? children[0] : children;
	if (!child || typeof child !== "object" || !("props" in child)) return false;
	const className = (child as { props?: { className?: unknown } }).props?.className;
	return typeof className === "string" && /(^|\s)language-mermaid(\s|$)/.test(className);
}

function codeText(children: unknown): string {
	if (typeof children === "string") return children;
	if (Array.isArray(children)) return children.map(codeText).join("");
	if (children && typeof children === "object" && "props" in children) {
		const props = (children as { props?: { children?: unknown } }).props;
		return codeText(props?.children);
	}
	return "";
}

const ROUTE = /^(GET|POST|PUT|PATCH|DELETE)\s+(\S+)$/;

/** `GET /todos` list items render as a method tag plus the path. */
function RouteListItem({ node: _node, children, ...props }: JSX.IntrinsicElements["li"] & { node?: unknown }) {
	const items = Array.isArray(children) ? children : [children];
	const first = items.findIndex(child => !(typeof child === "string" && !child.trim()));
	const head = items[first] as { type?: unknown; props?: { children?: unknown } } | undefined;
	const text = head?.type === "code" && typeof head.props?.children === "string" ? head.props.children : "";
	const route = ROUTE.exec(text);
	if (!route) return <li {...props}>{children}</li>;
	return <li {...props} className="api-route"><span className={`method-tag ${route[1].toLowerCase()}`}>{route[1]}</span><code>{route[2]}</code>{items.slice(first + 1)}</li>;
}
