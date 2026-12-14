import { useLayoutEffect, useRef, useState } from "react";
import { FiChevronRight } from "react-icons/fi";
import { useT } from "../i18n";
import { splitFrontmatter } from "../read-presentation";
import { Markdown } from "./Markdown";
import { CopyButton } from "./copy-button";

const collapsedHeight = 180;

/** A skill may be a single long, wrapped paragraph. Measure the rendered
 * content rather than truncating Markdown mid-document by line count. */
export function SkillReadPreview({ path, source, raw, full }: { path: string; source: string; raw: boolean; full: boolean }) {
	const t = useT();
	const [expanded, setExpanded] = useState(false);
	const [overflows, setOverflows] = useState(false);
	const documentRef = useRef<HTMLDivElement>(null);
	const parts = path.split(/[\\/]/).filter(Boolean);
	const filename = parts.pop();
	const skillsIndex = parts.map(part => part.toLowerCase()).lastIndexOf("skills");
	const breadcrumb = path.startsWith("skill://") ? path : parts.slice(skillsIndex < 0 ? -1 : skillsIndex).join(" / ");
	const { fields, body } = splitFrontmatter(source);

	useLayoutEffect(() => {
		const el = documentRef.current;
		if (!el || full) return;
		const measure = () => setOverflows(el.offsetHeight > collapsedHeight);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [full]);

	return <div className="skill-preview">
		<div className="skill-preview-body">
			<div className="skill-preview-path"><CopyButton text={path} description={t("skillCopyPath") + " · " + path}>{breadcrumb || filename}</CopyButton></div>
			{!raw && fields.length > 0 && <details className="skill-preview-meta" open={full || undefined}>
				<summary><FiChevronRight aria-hidden="true" />{t("skillMetadataCount", { n: fields.length })}</summary>
				<dl className="toolcall-frontmatter">{fields.map(({ name, value }, i) => <div key={i}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
			</details>}
			<div className="skill-preview-clip" style={{ maxHeight: full || expanded ? undefined : collapsedHeight }}>
				<div className="skill-preview-document" ref={documentRef}>
					{raw ? <pre>{source}</pre> : <Markdown text={fields.length ? body : source} />}
				</div>
			</div>
		</div>
		{!full && overflows && <button type="button" className="execution-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
			{expanded ? t("collapseCode") : t("expandAllLines", { n: source.split("\n").length })}
		</button>}
	</div>;
}
