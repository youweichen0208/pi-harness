import { useState, type FormEvent } from "react";
import type { OmpForm, OmpFormData } from "../types";
import { useT } from "../i18n";

export function OmpFormDialog({ form, submit }: { form: OmpForm; submit: (data: OmpFormData | null) => void }) {
	const t = useT();
	const [other, setOther] = useState<Record<string, string>>({});
	function finish(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const inputs = new FormData(event.currentTarget), data: OmpFormData = Object.create(null);
		for (const field of form.fields) {
			if (field.kind === "hidden") continue;
			const values = inputs.getAll(field.name).map(String).filter(Boolean);
			if (field.kind === "choice") {
				if (other[field.name]?.trim()) values.push(other[field.name].trim());
				if (values.length) data[field.name] = field.multiple ? values : values.at(-1)!;
			} else if (values[0]) data[field.name] = field.kind === "number" ? Number(values[0]) : values[0];
		}
		submit(data);
	}
	return <form className="dialog-body" onSubmit={finish}>
		{form.context.map((s, i) => <p key={i}>{s}</p>)}
		{form.fields.filter(f => f.kind !== "hidden").map((f, i) => <fieldset key={i}><legend>{f.label}</legend>
			{f.kind === "choice" ? <>
				<select aria-label={f.label} name={f.name} multiple={f.multiple} required={f.required && !other[f.name]?.trim()} defaultValue={f.multiple ? f.options?.filter(o => o.selected).map(o => o.value) : f.options?.find(o => o.selected)?.value || ""}>
					{!f.multiple && <option value=""></option>}
					{f.options?.map((o,i) => <option key={i} value={o.value} disabled={o.disabled}>{o.label}</option>)}
				</select>
				{f.other && <label>{t("ompAskCustom")}<input value={other[f.name] ?? ""} maxLength={8192} onChange={e => setOther({ ...other, [f.name]: e.target.value })} /></label>}
			</> : f.kind === "textarea" ? <textarea aria-label={f.label} name={f.name} defaultValue={f.value} required={f.required} minLength={f.minLength} maxLength={f.maxLength} /> :
				<input aria-label={f.label} name={f.name} type={f.kind} defaultValue={f.value} required={f.required} min={f.min} max={f.max} minLength={f.minLength} maxLength={f.maxLength} pattern={f.pattern} />}
		</fieldset>)}
		<div className="dialog-actions"><button className="btn" type="button" onClick={() => submit(null)}>{t("cancel")}</button><button className="btn primary" type="submit">{t("ok")}</button></div>
	</form>;
}
