import { useState, type CSSProperties } from "react";
import { FiMinus, FiPlus } from "react-icons/fi";
import { useT } from "../i18n";

const preference = "pi-harness:document-zoom";
const min = 50, max = 200, step = 10;

function readZoom() {
	try {
		const value = Number(localStorage.getItem(preference));
		if (value >= min && value <= max && value % step === 0) return value;
	} catch { /* Storage is optional. */ }
	return 100;
}

/** The reading surface owns zoom, independently of the editor's font-size commands. */
export function useDocumentZoom(rememberPosition: () => void) {
	const t = useT();
	const [value, setValue] = useState(readZoom);
	const change = (next: number) => {
		if (next === value || next < min || next > max) return;
		rememberPosition();
		setValue(next);
		try { localStorage.setItem(preference, String(next)); } catch { /* Session only. */ }
	};
	const controls = <div className="document-zoom" role="group" aria-label={t("documentZoom")}
		onMouseDown={event => event.preventDefault()}>
		<button type="button" aria-label={t("documentZoomOut")} title={t("documentZoomOut")}
			disabled={value <= min} onClick={() => change(value - step)}><FiMinus /></button>
		<button type="button" className="document-zoom-level" title={t("documentZoomReset")}
			aria-label={`${value}% · ${t("documentZoomReset")}`} onClick={() => change(100)}>
			<span aria-live="polite" aria-atomic="true">{value}%</span>
		</button>
		<button type="button" aria-label={t("documentZoomIn")} title={t("documentZoomIn")}
			disabled={value >= max} onClick={() => change(value + step)}><FiPlus /></button>
	</div>;
	return { value, controls, style: { "--document-zoom": value / 100 } as CSSProperties };
}
