/**
 * Sandboxed Electron preload: only fixed window operations cross the bridge.
 * Sandboxed preloads use CommonJS; ESM imports are not available here.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
	platform: process.platform,
	browser: (action, value) => ipcRenderer.invoke("embedded-browser", action, value),
	captureBrowser: (owner, tab, url) => ipcRenderer.invoke("embedded-browser", "capture", { owner, tab, url }),
	onBrowser: callback => {
		const listener = (_event, state) => callback(state);
		ipcRenderer.on("embedded-browser-state", listener);
		return () => ipcRenderer.removeListener("embedded-browser-state", listener);
	},
	assistantVisibility: visible => ipcRenderer.invoke("pi-assistant-visibility", visible === true),
	onAssistantHidden: callback => {
		const listener = () => callback();
		ipcRenderer.on("pi-assistant-hidden", listener);
		return () => ipcRenderer.removeListener("pi-assistant-hidden", listener);
	},
	onBeforeClose: callback => {
		const listener = async (_event, id) => {
			let allow = false;
			try { allow = await callback() === true; } catch { /* Preserve drafts on failure. */ }
			ipcRenderer.send("pi-window-close-result", { id, allow });
		};
		ipcRenderer.on("pi-window-before-close", listener);
		ipcRenderer.send("pi-window-close-ready", true);
		return () => { ipcRenderer.removeListener("pi-window-before-close", listener); ipcRenderer.send("pi-window-close-ready", false); };
	},
	clientId: process.argv.find(arg => arg.startsWith("--pi-desktop-client-id="))?.split("=")[1],
	appUpdate: action => ipcRenderer.invoke("pi-app-update", action),
	onAppUpdate: callback => {
		const listener = (_event, state) => callback(state);
		ipcRenderer.on("pi-app-update-state", listener);
		return () => ipcRenderer.removeListener("pi-app-update-state", listener);
	},
	openExtensionPath: (request) => ipcRenderer.invoke("pi-extension-open-path", { clientId: request.clientId, cwd: request.cwd, id: request.id }),
	openWikiFile: (request) => ipcRenderer.invoke("pi-wiki-open-file", { clientId: request.clientId, cwd: request.cwd, path: request.path }),
	windowAction: (action) => {
		if (["minimize", "toggle-maximize", "close"].includes(action)) {
			return ipcRenderer.invoke("pi-window-action", action);
		}
	},
	onWindowState: (callback) => {
		let active = true;
		const normalize = (state) => ({
			maximized: !!state.maximized,
			fullscreen: !!state.fullscreen,
			visible: !!state.visible,
			fullscreenSettling: !!state.fullscreenSettling,
		});
		const listener = (_event, state) => { if (active) callback(normalize(state)); };
		ipcRenderer.on("pi-window-state", listener);
		ipcRenderer.invoke("pi-window-state-read").then((state) => {
			if (active && state) callback(normalize(state));
		});
		return () => {
			active = false;
			ipcRenderer.removeListener("pi-window-state", listener);
		};
	},
	versions: {
		node: process.versions.node,
		electron: process.versions.electron,
		chrome: process.versions.chrome,
	},
});
