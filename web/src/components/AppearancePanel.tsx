import { useEffect, useState } from "react";
import { APPEARANCE_EVENT, BUBBLE_COLORS, getBubbleColor, setBubbleColor, THEMES, getAppearanceState, getSceneMode, lightThemeOf, setAppearanceState, setSceneMode, type AppearanceState, type Theme } from "../appearance";
import { useT } from "../i18n";

const BUBBLE_LABELS = { paper: "bubblePaper", lavender: "bubbleLavender", blue: "bubbleBlue", mint: "bubbleMint", rose: "bubbleRose", gray: "bubbleGray" } as const;

const LABELS = {
	warm: ["1a", "themeWarm", "themeWarmNote"],
	mist: ["1b", "themeMist", "themeMistNote"],
	sage: ["1c", "themeSage", "themeSageNote"],
	oat: ["1d", "themeOat", "themeOatNote"],
	graphite: ["1e", "themeGraphite", "themeGraphiteNote"],
} as const satisfies Record<Theme, readonly [string, string, string]>;

export function AppearancePanel({ fullTools, onFullToolsChange, fullThinking, onFullThinkingChange }: { fullTools: boolean; onFullToolsChange: (value: boolean) => void; fullThinking?: boolean; onFullThinkingChange?: (value: boolean) => void }) {
	const t = useT();
	const [bubble, setBubble] = useState(getBubbleColor);
	const [scene, setScene] = useState(getSceneMode);
	const [state, setState] = useState<AppearanceState>(getAppearanceState);
	useEffect(() => {
		const sync = () => { setState(getAppearanceState()); setBubble(getBubbleColor()); setScene(getSceneMode()); };
		window.addEventListener(APPEARANCE_EVENT, sync);
		return () => window.removeEventListener(APPEARANCE_EVENT, sync);
	}, []);
	const update = (next: AppearanceState) => { setState(next); setAppearanceState(next); };
	const lightKey = lightThemeOf(state.theme);
	return <div className="appearance-panel">
		<div className="settings-page-heading"><h2>{t("settingsAppearance")}</h2></div>
		<div className="appearance-title"><span>{t("themeHeading")}</span><small>{t("themeHint")}</small></div>
		<div className="theme-grid" role="radiogroup" aria-label={t("themeHeading")}>
			{THEMES.map(key => {
				const [id, name, note] = LABELS[key];
				const locked = state.follow && key === "graphite";
				const on = (state.follow ? lightKey : state.theme) === key;
				return <button key={key} type="button" role="radio" aria-checked={on} disabled={locked} className={`theme-card${on ? " active" : ""}`} onClick={() => update({ ...state, theme: key })}>
					<span className="theme-swatch" data-theme={key} aria-hidden="true">
						<span className="ts-side"><i /><i /><i /></span>
						<span className="ts-main"><i className="ts-bubble" /><i className="ts-line" /><i className="ts-line short" /><i className="ts-input"><b /></i></span>
					</span>
					<span className="theme-card-name"><span className="theme-radio" /><code>{id}</code>{t(name)}</span>
					<span className="theme-card-note">{t(note)}</span>
				</button>;
			})}
		</div>
		<div className="appearance-follow">
			<div><span>{t("themeFollowSystem")}</span><small>{t("themeFollowDesc")} <b>{LABELS[lightKey][0]} {t(LABELS[lightKey][1])}</b></small></div>
			<button type="button" role="switch" aria-checked={state.follow} aria-label={t("themeFollowSystem")} className="appearance-switch" onClick={() => update({ ...state, follow: !state.follow, theme: state.follow || state.theme !== "graphite" ? state.theme : "warm" })}><span /></button>
		</div>
		<div className="appearance-follow season-setting">
			<div><span>{t("composerSeason")}</span><small>{t("composerSeasonHint")}</small></div>
			<div role="group" className="scene-options" aria-label={t("composerSeason")}>
				{(["auto", "still", "off"] as const).map(value => <button key={value} type="button" aria-pressed={scene === value}
					onClick={() => setSceneMode(value)}>{t(value === "auto" ? "composerSeasonAuto" : value === "still" ? "composerSeasonStill" : "composerSeasonOff")}</button>)}
			</div>
		</div>
		<div className="appearance-title"><span>{t("bubbleHeading")}</span><small>{t("bubbleHint")}</small></div>
		<div className="bubble-color-grid" role="group" aria-label={t("bubbleHeading")}>
			{BUBBLE_COLORS.map(color => <button type="button" key={color} className="bubble-color-option" data-bubble-color={color} aria-pressed={bubble === color} onClick={() => { setBubble(color); setBubbleColor(color); }}>
				<span className="bubble-color-preview" aria-hidden="true">{t("bubblePreview")}</span>
				<span>{t(BUBBLE_LABELS[color])}</span>
			</button>)}
		</div>
		<div className="appearance-follow">
			<div><span>{t("toolsWrap")}</span><small>{t("toolsWrapDesc")}</small></div>
			<button type="button" role="switch" className="appearance-switch" aria-label={t("toolsWrap")} aria-checked={fullTools} onClick={() => onFullToolsChange(!fullTools)}><span /></button>
		</div>
		{onFullThinkingChange && <div className="appearance-follow">
			<div><span>{t("thinkingWrap")}</span><small>{t("thinkingWrapDesc")}</small></div>
			<button type="button" role="switch" className="appearance-switch" aria-label={t("thinkingWrap")} aria-checked={!!fullThinking} onClick={() => onFullThinkingChange(!fullThinking)}><span /></button>
		</div>}
	</div>;
}
