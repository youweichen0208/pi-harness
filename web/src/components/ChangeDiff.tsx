import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { foldDiff, type ChangedFile } from "../changes";
import { highlightLine, langFromPath } from "../hljs-lite";
import { useT } from "../i18n";

/** Keep code, search hits and hunk anchors in the document. Defer syntax work
 * for distant files until a scroll or file-list jump brings them near the reader. */
export const ChangeDiff = memo(function ChangeDiff({ file, gaps, expandGap, query = "", deferSyntax = false }: {
	file: ChangedFile; gaps: Set<string>; expandGap: (id: string) => void; query?: string; deferSyntax?: boolean;
}) {
	const t = useT();
	const element = useRef<HTMLDivElement>(null);
	const [near, setNear] = useState(!deferSyntax);
	const language = langFromPath(file.path);
	useEffect(() => {
		const target = element.current;
		if (!deferSyntax || near || !target || !language) return;
		if (typeof IntersectionObserver === "undefined") { setNear(true); return; }
		const observer = new IntersectionObserver(([entry]) => {
			if (entry.isIntersecting) { observer.disconnect(); setNear(true); }
		}, { root: target.closest(".changes-diffs"), rootMargin: "600px 0px" });
		observer.observe(target);
		return () => observer.disconnect();
	}, [deferSyntax, near, language, file.binary]);
	const digits = file.lines.reduce((max, line) => Math.max(max, String(line.oldLine ?? "").length, String(line.newLine ?? "").length), 2);
	const needle = query.trim().toLowerCase();
	const renderLine = (index: number) => {
		const line = file.lines[index];
		const kind = line.marker === "+" ? "add" : line.marker === "-" ? "del" : "context";
		const hunk = line.marker !== " " && (index === 0 || file.lines[index - 1].marker === " ");
		const heading = /^#{1,6} /.test(line.text) ? "markdown-heading" : "";
		return <div key={index} className={`changes-line ${kind}${needle && line.text.toLowerCase().includes(needle) ? " search-match" : ""}`} data-change-hunk={hunk ? "" : undefined}>
			<span className="changes-line-number">{line.newLine ?? line.oldLine}</span>
			{kind !== "context" && <span className="changes-line-sign" role="img" aria-label={t(kind === "add" ? "changeAdded" : "changeRemoved")}>
				{kind === "add" ? "+" : "−"}
			</span>}
			{(near || !deferSyntax) && language
				? <code className={heading} dangerouslySetInnerHTML={{ __html: highlightLine(line.text, language) }} />
				: <code className={heading}>{line.text}</code>}
		</div>;
	};
	const rows: React.ReactNode[] = [];
	const visible = foldDiff(file.lines);
	for (const row of visible) {
		if (row.kind === "line") rows.push(renderLine(row.index));
		else if (gaps.has(`${file.path}:${row.start}`) || (needle && file.lines.slice(row.start, row.end).some(line => line.text.toLowerCase().includes(needle)))) {
			for (let n = row.start; n < row.end; n++) rows.push(renderLine(n));
		} else rows.push(<button key={`gap:${row.start}`} className="changes-gap" onClick={() => expandGap(`${file.path}:${row.start}`)}>{t(row.end === file.lines.length ? "changesTrailing" : "changesUnchanged", { n: row.end - row.start })}</button>);
	}
	return file.binary ? <p className="changes-empty">{t("changesBinary")}</p> : <div ref={element} className="changes-file-lines diff-unified" style={{ "--diff-number-width": `${digits + 1}ch`, "--diff-visible-rows": rows.length } as CSSProperties}>
		{!file.lines.length && <p className="changes-meta">{t("changesUnavailable")}</p>}
		{file.unlocated && <p className="changes-meta">{t("changesUnlocated")}</p>}
		{rows}
		{file.truncated && <p className="changes-meta">{t("changesTruncated")}</p>}
	</div>;
});
