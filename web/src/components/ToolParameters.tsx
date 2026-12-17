import { useMemo, useState, type ReactNode } from "react";
import { FiChevronRight, FiCode, FiList } from "react-icons/fi";
import { executionText, useT } from "../i18n";
import { toolArguments } from "../tool-results";
import { field } from "../tool-presentation";
import { taskPreview } from "../task-presentation";
import { CopyButton } from "./copy-button";

const FIELD_LIMIT = 8;

function FieldValue({ value }: { value: unknown }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const group = value !== null && typeof value === "object";
	const text = group ? "" : String(value);
	if (!group && text.length <= 120 && !/[\n\r]/.test(text)) return <>{text || '""'}</>;
	const count = Array.isArray(value) ? value.length : group ? Object.keys(value).length : 0;
	const item = group ? value as Record<string, unknown> : undefined;
	const preview = !group ? taskPreview(text) : Array.isArray(value)
		? t(count === 1 ? "toolOneItem" : "toolItems", { count })
		: field(item?.title, item?.name, item?.path, item?.label) || t(count === 1 ? "toolOneField" : "toolFields", { count });
	if (group && !count) return <>{Array.isArray(value) ? "[]" : "{}"}</>;
	return <>
		<button type="button" className="tool-field-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
			<FiChevronRight aria-hidden="true" /><span>{open && !group ? t("collapseCode") : preview}</span>
		</button>
		{open && (group ? <Fields values={value} /> : <div className="tool-field-text" dir="auto">{text}</div>)}
	</>;
}

function Fields({ values }: { values: object }) {
	const t = useT();
	const [all, setAll] = useState(false);
	const entries = useMemo(() => Object.entries(values), [values]);
	const remaining = entries.length - FIELD_LIMIT;
	return <>
		<dl>{(all ? entries : entries.slice(0, FIELD_LIMIT)).map(([key, value]) =>
			<div key={key}><dt>{key}</dt><dd><FieldValue value={value} /></dd></div>)}</dl>
		{remaining > 0 && <button type="button" className="tool-fields-more" aria-expanded={all} onClick={() => setAll(!all)}>
			{all ? t("collapseCode") : t("toolMoreFields", { count: remaining })}
		</button>}
	</>;
}

export function JsonOutput({ values, fieldsFirst, children }: { values: object; fieldsFirst: boolean; children: ReactNode }) {
	const t = useT();
	const [fields, setFields] = useState(fieldsFirst);
	const label = t(fields ? "toolJsonView" : "toolParameterView");
	if (!Object.keys(values).length) return <>{children}</>;
	return <>
		<div className="execution-parameter-title">
			<span>{executionText("output")}</span>
			<button type="button" title={label} aria-label={label} aria-pressed={fields} onClick={() => setFields(!fields)}>
				{fields ? <FiCode /> : <FiList />}
			</button>
		</div>
		{fields ? <div className="toolcall-parameters"><Fields values={values} /></div> : children}
	</>;
}

// An exact copy is always available, even for incomplete live JSON, numeric
// literals that cannot round-trip through JS, or fields with a dedicated view.
export function RawParameters({ text }: { text: string }) {
	const t = useT();
	return <div className="tool-raw">
		<details className="execution-args">
			<summary><FiChevronRight aria-hidden="true" />{executionText("toolRawParameters")}</summary>
			<pre>{text}</pre>
		</details>
		<CopyButton text={text} description={t("copyArgs")} />
	</div>;
}

export function ToolParameters({ text, fields, compact }: {
	text: string;
	fields?: Record<string, unknown>;
	compact?: boolean;
}) {
	const t = useT();
	const [raw, setRaw] = useState(false);
	const values = useMemo(() => fields ?? toolArguments(text), [text, fields]);
	const label = t(raw ? "toolParameterView" : "toolRawParameters");
	if (!Object.keys(values).length) return <RawParameters text={text} />;
	const content = <>
		<div className="execution-parameter-title">
			{!compact && <span>{executionText("toolParameters")}</span>}
			<button type="button" title={label} aria-label={label} aria-pressed={raw} onClick={() => setRaw(!raw)}>
				{raw ? <FiList /> : <FiCode />}
			</button>
			<CopyButton text={text} description={t("copyArgs")} />
		</div>
		{raw ? <pre>{text}</pre> : <Fields values={values} />}
	</>;
	return compact ? <details className="execution-args toolcall-parameters">
		<summary><FiChevronRight aria-hidden="true" />{executionText("toolParameters")}</summary>{content}
	</details> : <div className="toolcall-parameters">{content}</div>;
}
