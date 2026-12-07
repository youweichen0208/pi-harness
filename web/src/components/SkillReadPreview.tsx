import { useLayoutEffect, useRef, useState } from "react";
import { FiChevronDown, FiChevronUp } from "react-icons/fi";
import { useChatT } from "../i18n";
import { splitFrontmatter } from "../read-presentation";
import { Markdown } from "./Markdown";
import { CopyButton } from "./copy-button";
import { UiIcon } from "./UiIcon";

const collapsedHeight = 180;

export function SkillReadPreview({ path, source, lines }: { path: string; source: string; lines: number }) {
	const t = useChatT();
	const [raw, setRaw] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const [overflows, setOverflows] = useState(false);
	const [reading, setReading] = useState(false);
	const documentRef = useRef<HTMLDivElement>(null);
	const dialog = useRef<HTMLDialogElement>(null);
	const parts = path.split(/[\\/]/).filter(Boolean);
	const filename = parts.pop();
	const skillsIndex = parts.map(part => part.toLowerCase()).lastIndexOf("skills");
	const breadcrumb = parts.slice(skillsIndex < 0 ? -1 : skillsIndex).join(" / ");
	const { fields, body } = splitFrontmatter(source);

	useLayoutEffect(() => {
		const el = documentRef.current;
		if (!el) return;
		const measure = () => setOverflows(el.offsetHeight > collapsedHeight);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	useLayoutEffect(() => {
		if (reading) dialog.current?.showModal();
	}, [reading]);

	function card(reader: boolean) {
		return <div className="skill-preview tool-card">
			<header className="read-card-head tool-card-head">
				<UiIcon name="file" /><strong>{filename}</strong>
				<span className="skill-preview-path"><CopyButton text={path} description={t("skillCopyPath") + " · " + path}>{breadcrumb}</CopyButton></span>
				<div className="tool-card-actions">
					<button type="button" aria-pressed={raw} onClick={() => setRaw(!raw)}>{raw ? t("showMarkdownPreview") : t("readRaw")}</button>
					<CopyButton text={source} description={t("skillCopyContent")} />
					{reader ? <button type="button" onClick={() => dialog.current?.close()}>{t("closeZoom")}</button> :
						<button type="button" title={t("skillOpenReader")} aria-label={t("skillOpenReader")} onClick={() => setReading(true)}><UiIcon name="maximize" /></button>}
				</div>
			</header>
			<div className="skill-preview-body">
				{!raw && fields.length > 0 && <details className="skill-preview-meta" open={reader || undefined}>
					<summary>{t("skillMetadataCount", { n: fields.length })}</summary>
					<dl className="toolcall-frontmatter">{fields.map(({name, value}, i) => <div key={i}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
				</details>}
				<div className="skill-preview-clip" style={{ maxHeight: reader || expanded ? undefined : collapsedHeight }}>
					<div className="skill-preview-document" ref={reader ? undefined : documentRef}>
						{raw ? <pre>{source}</pre> : <Markdown text={fields.length ? body : source} />}
					</div>
				</div>
			</div>
			{!reader && overflows && <button type="button" className="toolcall-output-more tool-card-footer" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
				{expanded ? <FiChevronUp /> : <FiChevronDown />}{expanded ? t("collapseCode") : t("expandAllLines", { n: lines })}
			</button>}
		</div>;
	}
	return <>{card(false)}{reading && <dialog ref={dialog} className="skill-preview-reader" aria-label={filename} onClose={() => setReading(false)}>{card(true)}</dialog>}</>;
}
