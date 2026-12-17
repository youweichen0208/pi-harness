export type CodeTheme = "workspace" | "light" | "dark" | "system";

const KEY = "pi-harness:code-theme";
export const CODE_THEME_EVENT = "pi-harness:code-theme";
let sessionTheme: CodeTheme | undefined;

export function getCodeTheme(): CodeTheme {
	if (sessionTheme) return sessionTheme;
	try {
		const value = localStorage.getItem(KEY);
		return value === "light" || value === "dark" || value === "system" ? value : "workspace";
	} catch {
		return "workspace";
	}
}

export function setCodeTheme(value: CodeTheme): void {
	try {
		if (value === "workspace") localStorage.removeItem(KEY);
		else localStorage.setItem(KEY, value);
		sessionTheme = undefined;
	} catch {
		// Keep the choice across file switches when storage is disabled.
		sessionTheme = value;
	}
	window.dispatchEvent(new Event(CODE_THEME_EVENT));
}
