import { useEffect, useRef, useState } from "react";
import { FiCheck, FiLayers, FiX } from "react-icons/fi";
import { useT } from "../i18n";
import type { OmpPanel } from "../types";
import { useInteraction, type OmpControlsProps } from "./OmpModePicker";

/** Filter locally without changing OMP's current selection or the user's composer draft. */
export function OmpPresetPicker(props: OmpControlsProps & { panel: OmpPanel }) {
	const t = useT();
	const { panel } = props;
	const { close, clear } = panel.presets!;
	const { act, error, busy } = useInteraction(props);
	const [query, setQuery] = useState("");
	const input = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const choices = panel.controls.filter(c => c.kind === "item" && !c.disabled && c.id !== clear &&
		c.label.toLowerCase().includes(query.trim().toLowerCase()));
	const choose = (id: string) => act({ kind: "control", revision: panel.revision, id });
	useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
	return <section className="omp-native-card omp-preset-picker" aria-label={t("ompPresets")} aria-busy={busy}
		onKeyDown={event => {
			if (event.nativeEvent.isComposing) return;
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				choose(close);
			} else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
				const rows = Array.from(list.current?.querySelectorAll("button") ?? []);
				const index = rows.findIndex(row => row === document.activeElement);
				const next = event.key === "ArrowDown" ? index + 1 : (index < 0 ? rows.length : index) - 1;
				event.preventDefault();
				(rows[next] ?? input.current)?.focus();
			}
		}}>
		<header className="omp-native-head"><FiLayers aria-hidden="true" /><h3>{t("ompPresets")}</h3>
			<button type="button" className="icon-btn" aria-label={t("close")} disabled={busy} onClick={() => choose(close)}><FiX /></button>
		</header>
		<div className="omp-native-hint">{t("ompPresetHint")}</div>
		{error && <div className="omp-native-error" role="alert">{error}</div>}
		<input ref={input} type="search" aria-label={t("ompPresetSearch")} placeholder={t("ompPresetSearch")}
			value={query} autoComplete="off" onChange={e => setQuery(e.target.value)} disabled={busy}
			onKeyDown={event => {
				if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
				event.preventDefault();
				const choice = choices.find(item => item.selected) ?? choices[0];
				if (choice) choose(choice.id);
			}} />
		<div className="omp-native-items" ref={list}>
			{choices.map(item => <button type="button" disabled={busy} key={item.id} aria-current={item.selected}
				onClick={() => choose(item.id)}>{item.label}{item.selected && <FiCheck aria-hidden="true" />}</button>)}
			{!choices.length && <div className="omp-native-hint" role="status">{t("ompPresetNoMatches")}</div>}
		</div>
		{clear && <div className="omp-native-actions"><button type="button" className="btn" disabled={busy}
			onClick={() => choose(clear)}>{t("ompClearPreset")}</button></div>}
	</section>;
}
