// UI projection tests replace only WS snapshots. No prompt is forwarded.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { initialActivity } from "../../dist/server/pi/chat.js";
import { CHROME_PATH } from "./chrome.mjs";
import { startIsolatedHarness } from "./isolated-server.mjs";
import { profileEnv } from "./pi-profile.mjs";
import { testEnv } from "./test-env.mjs";

// The cold connection has the harness startup budget. Interaction and
// animation checks keep their shorter timeouts after the first snapshot.
export async function waitForFirstSnapshot(ready, label) {
	const timer = setTimeout(() => ready.reject(Error("No snapshot for " + label)), 20000);
	try { await ready.promise; } finally { clearTimeout(timer); }
}

export function projectedPi(state, activity = {}) {
	return {
		runtime: { ...state.runtime, ready: true, needsModel: false },
		activity: { ...initialActivity(), ...activity },
	};
}

export const shells = [["web", 1400, "zh", "warm"], ["darwin", 900, "zh", "graphite"], ["win32", 900, "en", "warm"], ["web", 390, "en", "warm"]];

export async function withSnapshotBrowser(layouts, run, setup) {
	const root = await mkdtemp(join(tmpdir(), "pi-view-"));
	const env = testEnv({ PI_WEB_CWD: root, ...profileEnv(join(root, "data"), { home: join(root, "home"), models: { providers: {} } }) });
	let browser, harness;
	try {
		Object.assign(env, await setup?.(root));
		harness = await startIsolatedHarness({ env });
		browser = await chromium.launch({ executablePath: CHROME_PATH || undefined });
		for (const [platform, width, lang, theme = "warm", deviceScaleFactor = 1] of layouts) {
			const page = await browser.newPage({ viewport: { width, height: 950 }, deviceScaleFactor, reducedMotion: "reduce" });
			page.setDefaultTimeout(6500);
			const errors = [], sent = [];
			const ready = Promise.withResolvers();
			let socket, base, revision = 0;
			const responses = new Map();
			const respond = (type, handler) => responses.set(type, handler);
			const projected = new Set();
			page.on("pageerror", e => errors.push(e.message));
			page.on("console", m => { if (m.type() === "error" && /same key|unique.*key/i.test(m.text())) errors.push(m.text()); });
			const emit = message => socket.send(JSON.stringify(message));
			const pin = message => { projected.add(message.type); emit(message); };
			const snapshot = (changes = {}, activity = {}) => emit({ type: "snapshot", state: {
				...base, messages: [], streamingMessage: null, isStreaming: false,
				...projectedPi(base, activity), ...changes, rev: ++revision,
			} });
			await page.routeWebSocket("**/ws", route => {
				socket = route;
				const upstream = route.connectToServer();
				route.onMessage(raw => {
					const msg = JSON.parse(String(raw));
					sent.push(msg);
					if (responses.has(msg.type)) { responses.get(msg.type)(msg, emit); return; }
					if (!["prompt", "abort", "clear_queue", "pi_activity", "dialog_response"].includes(msg.type)) upstream.send(raw);
				});
				upstream.onMessage(raw => {
					const msg = JSON.parse(String(raw));
					if (projected.has(msg.type)) return;
					if (msg.type === "snapshot" && !base) {
						base = { ...msg.state, runtime: { ...msg.state.runtime, ready: true, needsModel: false } };
						revision = base.rev;
						snapshot();
						ready.resolve();
					} else if (!["snapshot", "snapshot_delta"].includes(msg.type)) route.send(raw);
				});
			});
			await page.addInitScript(({ platform, lang, theme }) => {
				if (platform !== "web") window.electronAPI = { platform, windowAction() {}, onWindowState() { return () => {}; } };
				localStorage.setItem("pi-left-collapsed", "true");
				localStorage.setItem("pi-harness:lang", lang);
				localStorage.setItem("pi-harness:theme", theme);
			}, { platform, lang, theme });
			await page.goto("http://127.0.0.1:" + harness.port);
			await page.locator(".inputbar textarea").waitFor();
			await waitForFirstSnapshot(ready, platform + " at " + width + "px");
			await run({ page, base, snapshot, emit, pin, respond, sent, width, lang, platform, theme });
			assert.deepEqual(errors, [], "Browser exception or duplicate keys");
			await page.close();
		}
	} finally {
		try { await browser?.close(); }
		finally {
			try { await harness?.stop(); }
			finally { await rm(root, { recursive: true, force: true, maxRetries: 8 }); }
		}
	}
}
