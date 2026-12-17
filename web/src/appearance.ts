import { THEME_CHANGE_EVENT } from "./theme";
import type { SceneMode } from "./composer-season";
import { FOLLOW_KEY, LEGACY_KEY, THEME_KEY, readAppearanceState, resolveAppearance, type AppearanceState } from "./appearance-model";

export { THEMES, lightThemeOf, type AppearanceState, type Theme } from "./appearance-model";
export const APPEARANCE_EVENT = "pi-harness:appearance";

const SCENE_KEY = "pi-harness:composer-season";
export function getSceneMode(): SceneMode {
	try {
		const value = localStorage.getItem(SCENE_KEY);
		return value === "still" || value === "off" ? value : "auto";
	} catch { return "auto"; }
}
export function setSceneMode(mode: SceneMode) {
	try { localStorage.setItem(SCENE_KEY, mode); } catch { /* private browsing */ }
	window.dispatchEvent(new Event(APPEARANCE_EVENT));
}

export const BUBBLE_COLORS = ["paper", "lavender", "blue", "mint", "rose", "gray"] as const;
export type BubbleColor = (typeof BUBBLE_COLORS)[number];
const BUBBLE_KEY = "pi-harness:bubble-color";
export function getBubbleColor(): BubbleColor {
	try {
		const value = localStorage.getItem(BUBBLE_KEY);
		return BUBBLE_COLORS.includes(value as BubbleColor) ? value as BubbleColor : "paper";
	} catch { return "paper"; }
}
export function setBubbleColor(color: BubbleColor) {
	try { localStorage.setItem(BUBBLE_KEY, color); } catch { /* private browsing */ }
	document.documentElement.dataset.bubbleColor = color;
	window.dispatchEvent(new Event(APPEARANCE_EVENT));
}

export function getAppearanceState(): AppearanceState {
	try { return readAppearanceState(localStorage); } catch { return { theme: "warm", follow: false }; }
}

function systemDark(): boolean {
	return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
}

function apply(state: AppearanceState = getAppearanceState()) {
	const theme = resolveAppearance(state, systemDark());
	const root = document.documentElement;
	// Suppress transitions for the swap: without this every color/border transition on
	// the page fires at once and the switch smears. Force a style flush, then restore.
	const suppress = document.createElement("style");
	suppress.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }";
	document.head.append(suppress);
	void root.offsetWidth;
	root.dataset.bubbleColor = getBubbleColor();
	root.dataset.theme = theme;
	root.dataset.appearance = theme === "graphite" ? "dark" : "light";
	void root.offsetWidth;
	requestAnimationFrame(() => suppress.remove());
	window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
	window.dispatchEvent(new Event(APPEARANCE_EVENT));
}

export function setAppearanceState(state: AppearanceState) {
	try {
		localStorage.setItem(THEME_KEY, state.theme);
		localStorage.setItem(FOLLOW_KEY, state.follow ? "1" : "0");
	} catch { /* private browsing */ }
	apply(state);
}

export function initAppearance() {
	apply();
	if (typeof matchMedia === "function") {
		matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
			if (getAppearanceState().follow) apply();
		});
	}
	window.addEventListener("storage", event => {
		if (event.key === SCENE_KEY) window.dispatchEvent(new Event(APPEARANCE_EVENT));
		if (event.key === BUBBLE_KEY || event.key === THEME_KEY || event.key === FOLLOW_KEY || event.key === LEGACY_KEY || event.key === null) apply();
	});
}
