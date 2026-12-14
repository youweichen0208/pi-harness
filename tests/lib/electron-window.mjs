import { setTimeout as sleep } from "node:timers/promises";

// firstWindow() can resolve before the server is ready or point at the splash.
export async function electronWindow(app, fragment = "http://127.0.0.1:") {
	const deadline = Date.now() + 30000;
	do {
		const page = app.windows().find(window => window.url().includes(fragment));
		if (page) {
			page.setDefaultTimeout(12000);
			return page;
		}
		await sleep(100);
	} while (Date.now() < deadline);
	throw Error("Electron window did not load: " + fragment);
}

// Cleanup for tests whose assertions are complete. Close/save behavior has
// its own integration test, which always exercises the native close guards.
export async function disposeElectronFixture(app) {
	if (!app) return;
	const child = app.process();
	let forced = false;
	const timer = setTimeout(() => {
		if (child.exitCode === null && child.signalCode === null) forced = child.kill("SIGKILL");
	}, 15000);
	try {
		await app.evaluate(({ BrowserWindow }) => {
			for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.destroy();
		});
		await app.close();
	} finally {
		clearTimeout(timer);
	}
	if (forced) throw Error("Electron fixture did not exit within 15 seconds");
}
