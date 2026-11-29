import { readFileSync } from "node:fs";
import vm from "node:vm";
import { expect, it, vi } from "vitest";

it("ignores a stale initial window-state reply after its subscriber unsubscribes", async () => {
	const pending: Array<(state: unknown) => void> = [];
	const listeners = new Set<(...args: unknown[]) => void>();
	let api: { onWindowState: (callback: (state: unknown) => void) => () => void };
	const contextBridge = { exposeInMainWorld: (_name: string, value: typeof api) => { api = value; } };
	const ipcRenderer = {
		on: (_channel: string, listener: (...args: unknown[]) => void) => { listeners.add(listener); },
		removeListener: (_channel: string, listener: (...args: unknown[]) => void) => { listeners.delete(listener); },
		invoke: (channel: string) => channel === "pi-window-state-read" ? new Promise(resolve => pending.push(resolve)) : Promise.resolve(),
		send: () => {},
	};
	vm.runInNewContext(readFileSync(new URL("../../electron/preload.cjs", import.meta.url), "utf8"), {
		require: (name: string) => { if (name !== "electron") throw Error(`Unexpected module: ${name}`); return { contextBridge, ipcRenderer }; },
		process: { platform: "darwin", argv: [], versions: {} },
	});
	const first = vi.fn(), second = vi.fn();
	const unsubscribeFirst = api!.onWindowState(first);
	unsubscribeFirst();
	const unsubscribeSecond = api!.onWindowState(second);
	pending[0]({ visible: false, maximized: true });
	pending[1]({ visible: true, fullscreenSettling: true });
	await Promise.resolve();
	expect(first).not.toHaveBeenCalled();
	expect(second).toHaveBeenCalledTimes(1);
	expect(second).toHaveBeenCalledWith({ visible: true, maximized: false, fullscreen: false, fullscreenSettling: true });
	for (const listener of listeners) listener({}, { visible: false });
	expect(second).toHaveBeenCalledTimes(2);
	unsubscribeSecond();
	expect(listeners.size).toBe(0);
});
