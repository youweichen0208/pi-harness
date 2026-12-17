import { useEffect, useState } from "react";
import { FiCopy, FiMaximize2, FiMinimize2, FiMinus, FiSquare, FiX } from "react-icons/fi";
import { desktopAPI, type DesktopWindowState } from "../desktop";
import { useT } from "../i18n";

export function DesktopWindowControls() {
	const t = useT();
	const [windowState, setWindowState] = useState<DesktopWindowState>({ maximized: false, fullscreen: false });
	useEffect(() => desktopAPI?.onWindowState(setWindowState), []);
	const api = desktopAPI;
	if (!api || api.platform === "darwin") return null;
	const restore = windowState.maximized || windowState.fullscreen;
	const inset = api.platform === "win32";
	const ZoomIcon = inset ? (restore ? FiMinimize2 : FiMaximize2) : (restore ? FiCopy : FiSquare);
	const close = <button type="button" className="desktop-window-close" title={t("closeWindow")} aria-label={t("closeWindow")} onClick={() => api.windowAction("close")}><FiX /></button>;
	return <div className="desktop-window-controls" role="group" aria-label={t("windowControls")}>
		{inset && close}
		<button type="button" className="desktop-window-minimize" title={t("minimizeWindow")} aria-label={t("minimizeWindow")} onClick={() => api.windowAction("minimize")}><FiMinus /></button>
		<button type="button" className="desktop-window-zoom" title={t(restore ? "restoreWindow" : "maximizeWindow")} aria-label={t(restore ? "restoreWindow" : "maximizeWindow")} onClick={() => api.windowAction("toggle-maximize")}><ZoomIcon /></button>
		{!inset && close}
	</div>;
}
