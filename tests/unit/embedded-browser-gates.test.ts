import { Script } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Main-process gate contract of the desktop browser tool. The real Electron
 * window cannot run inside vitest, so WebContentsView is replaced by a fake
 * whose page world answers canned results; the gating logic under test
 * (snapshot requirement, token rotation, stale recovery, confirmations) is
 * the real one from electron/embedded-browser.mjs.
 */
const mocks = vi.hoisted(() => ({
	handlers: new Map<string, (event: unknown, action: string, value?: unknown) => Promise<unknown>>(),
	contents: [] as any[],
	inspect: { label: "Details", confirm: false },
	page: (_action: string, _wc: any): { value?: unknown; error?: string } => ({ value: true }),
}));

vi.mock("electron", () => {
	class FakeWebContents {
		static nextId = 1;
		id = FakeWebContents.nextId++;
		url = "about:blank";
		title = "";
		loading = false;
		zoom = 1;
		calls: string[] = [];
		handlers = new Map<string, ((...args: any[]) => void)[]>();
		session = { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {} } };
		navigationHistory = { canGoBack: () => false, canGoForward: () => false };
		constructor() { mocks.contents.push(this); }
		on(event: string, fn: (...args: any[]) => void) {
			const list = this.handlers.get(event) ?? [];
			list.push(fn);
			this.handlers.set(event, list);
		}
		once(event: string, fn: (...args: any[]) => void) {
			const wrap = (...args: any[]) => { this.off(event, wrap); fn(...args); };
			this.on(event, wrap);
		}
		off(event: string, fn: (...args: any[]) => void) {
			const list = this.handlers.get(event) ?? [];
			const index = list.indexOf(fn);
			if (index >= 0) list.splice(index, 1);
		}
		emit(event: string, ...args: any[]) { for (const fn of [...(this.handlers.get(event) ?? [])]) fn(...args); }
		getURL() { return this.url; }
		getTitle() { return this.title; }
		isLoadingMainFrame() { return this.loading; }
		isDestroyed() { return false; }
		setZoomFactor(value: number) { this.zoom = value; }
		getZoomFactor() { return this.zoom; }
		setWindowOpenHandler() {}
		focus() {}
		close() { this.emit("destroyed"); }
		sendInputEvent() {}
		async insertText() {}
		async executeJavaScript() { return 0; }
		async executeJavaScriptInIsolatedWorld(_world: number, [{ code }]: [{ code: string }]) {
			// Electron parses the entire call, even when the action needs no snapshot.
			new Script(code);
			const at = code.lastIndexOf('})("');
			const action = JSON.parse(code.slice(at + 3, code.indexOf('"', at + 4) + 1));
			this.calls.push(action);
			return mocks.page(action, this);
		}
		loadURL(target: string) {
			this.url = target;
			this.title = "Example";
			this.emit("did-start-navigation", { url: target, isMainFrame: true });
			this.loading = false;
			this.emit("did-finish-load");
			return Promise.resolve();
		}
	}
	return {
		WebContentsView: class { webContents = new FakeWebContents(); setBounds() {} setBorderRadius() {} },
		ipcMain: { handle: (channel: string, fn: any) => { mocks.handlers.set(channel, fn); } },
		nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
	};
});

// @ts-expect-error -- plain ESM Electron module without type declarations
const { installEmbeddedBrowser } = await import("../../electron/embedded-browser.mjs");

interface Reply { result?: any; error?: string }

function setup() {
	mocks.handlers.clear();
	mocks.contents.length = 0;
	mocks.inspect = { label: "Details", confirm: false };
	mocks.page = (action, wc) => {
		if (action === "read") return { value: { title: wc.title, url: wc.url, excerpt: "Example", hasForm: true, textTruncated: false, elementsTruncated: false, frames: [], framesTruncated: false, text: "Example body with Details", elements: [{ id: 1, frame: 0, role: "button", label: "Details" }, { id: 2, frame: 0, role: "button", label: "Save" }] } };
		if (action === "find") return { value: { matches: ["Details"], frames: [], framesTruncated: false } };
		if (action === "inspect") return { value: mocks.inspect };
		return { value: true };
	};
	const sent: { channel: string; payload: any }[] = [];
	const win: any = {
		isDestroyed: () => false,
		isVisible: () => true,
		focus() {},
		webContents: { isDestroyed: () => false, send: (channel: string, payload: unknown) => sent.push({ channel, payload }), getZoomFactor: () => 1, mainFrame: { url: "http://127.0.0.1:8787/" } },
		contentView: { addChildView() {}, removeChildView() {} },
	};
	const browser = installEmbeddedBrowser(() => win, () => "http://127.0.0.1:8787", () => "client-1");
	const pending = new Map<string, (reply: Reply) => void>();
	let message: ((msg: unknown) => void) | undefined;
	const child = {
		connected: true,
		on(event: string, fn: (msg: unknown) => void) { if (event === "message") message = fn; },
		once() {},
		send(msg: any, done?: () => void) { done?.(); pending.get(msg.id)?.(msg); },
	};
	browser.attach(child);
	const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
	const ipc = (action: string, value?: unknown) => mocks.handlers.get("embedded-browser")!(event, action, value);
	let counter = 0;
	const request = async (args: Record<string, unknown>, global = true): Promise<Reply> => {
		// The real server waits for the IPC reply before sending the next call; give the
		// previous request's cleanup microtasks a turn so the busy guard is not hit.
		await new Promise(resolve => setTimeout(resolve, 0));
		const id = `request-${++counter}`;
		const reply = new Promise<Reply>(resolve => pending.set(id, resolve));
		message!({ type: "embedded-browser", id, client: "client-1", owner: "conversation-1", global, args });
		return reply;
	};
	const lastState = () => sent.filter(entry => entry.channel === "embedded-browser-state").at(-1)?.payload;
	const stateWithConfirmation = async () => {
		for (let i = 0; i < 400; i++) {
			const state = lastState();
			if (state?.confirmation) return state;
			await new Promise(resolve => setTimeout(resolve, 5));
		}
		throw new Error("no confirmation was published");
	};
	return { browser, ipc, request, sent, lastState, stateWithConfirmation };
}

async function openPanel() {
	const context = setup();
	await context.ipc("open", "conversation-1");
	await context.ipc("bounds", { x: 0, y: 0, width: 800, height: 600 });
	await context.ipc("go", "https://example.com/");
	return context;
}

describe("embedded_browser main-process gates", () => {
	let context: ReturnType<typeof setup>;
	beforeEach(async () => { context = await openPanel(); });

	it("ignores a delayed icon from the previous page and keeps icons out of model results", async () => {
		const wc = mocks.contents[0];
		let finishPrevious!: (image: string) => void;
		const previous = new Promise<string>(resolve => { finishPrevious = resolve; });
		const current = "data:image/png;base64,Y3VycmVudA==";
		wc.executeJavaScriptInIsolatedWorld = vi.fn().mockReturnValueOnce(previous).mockResolvedValueOnce(current);
		wc.emit("page-favicon-updated", {}, ["https://example.com/first.png"]);
		wc.emit("did-navigate");
		wc.emit("page-favicon-updated", {}, ["https://example.com/second.png"]);
		await Promise.resolve();
		expect(context.lastState().tabs[0].favicon).toBe(current);
		finishPrevious("data:image/png;base64,b2xk");
		await previous;
		expect(context.lastState().tabs[0].favicon).toBe(current);
		const { result } = await context.request({ action: "tabs" });
		expect(result.tabs[0]).not.toHaveProperty("favicon");
	});

	it("runs URL-only actions without a snapshot", async () => {
		await expect(context.request({ action: "navigate", url: "https://example.com/next" })).resolves.toMatchObject({ result: "Navigated" });
		await expect(context.request({ action: "openTab", url: "https://example.com/other" })).resolves.toMatchObject({ result: "Tab opened" });
		const tabs = await context.request({ action: "tabs" });
		expect(tabs.result.tabs).toHaveLength(2);
		await expect(context.request({ action: "selectTab", tab: tabs.result.tabs[0].id })).resolves.toMatchObject({ result: "Tab selected" });
	});

	it("still requires a snapshot for element actions", async () => {
		await expect(context.request({ action: "fill", element: 1, text: "x" })).resolves.toMatchObject({ error: expect.stringMatching(/^Missing snapshot\./) });
		await expect(context.request({ action: "click", element: 1, snapshot: "   " })).resolves.toMatchObject({ error: expect.stringMatching(/^Missing snapshot\./) });
	});

	it("can find text before the first read and immediately after a click consumes the snapshot", async () => {
		const find = async () => {
			const reply = await context.request({ action: "find", text: "Details" });
			expect(reply).toMatchObject({ result: { matches: ["Details"] } });
			expect(reply.result.snapshot).toBeUndefined();
		};
		await find();
		const { result } = await context.request({ action: "read" });
		await expect(context.request({ action: "click", element: 1, snapshot: result.snapshot })).resolves.toMatchObject({ result: "Done" });
		await find();
	});

	it("keeps the read snapshot usable across find and tabs and rotates it on read", async () => {
		const read = await context.request({ action: "read" });
		const token = read.result.snapshot;
		expect((await context.request({ action: "find", query: "Details" })).result.snapshot).toBe(token);
		expect((await context.request({ action: "tabs" })).result.snapshot).toBe(token);
		await expect(context.request({ action: "click", element: 1, snapshot: token })).resolves.toMatchObject({ result: "Done" });
		const next = await context.request({ action: "read" });
		expect(next.result.snapshot).not.toBe(token);
	});

	it("returns a fresh snapshot with a stale reply", async () => {
		await context.request({ action: "read" });
		const stale = await context.request({ action: "click", element: 1, snapshot: "outdated" });
		expect(stale.result.status).toBe("stale_snapshot");
		expect(stale.result.snapshot).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
		expect(stale.result.elements).toHaveLength(2);
		expect(stale.result.text).toBeUndefined();
		expect(stale.result.hint).toMatch(/view/);
		await expect(context.request({ action: "click", element: 1, snapshot: stale.result.snapshot })).resolves.toMatchObject({ result: "Done" });
	});

	it("does not confirm for purpose alone but still confirms a consequential target", async () => {
		const read = await context.request({ action: "read" });
		await expect(context.request({ action: "fill", element: 1, text: "x", snapshot: read.result.snapshot, purpose: "Fill the field" })).resolves.toMatchObject({ result: "Done" });
		expect(context.sent.some(entry => entry.payload?.confirmation)).toBe(false);

		mocks.inspect = { label: "Save", confirm: true };
		const second = await context.request({ action: "read" });
		const accepted = context.request({ action: "click", element: 2, snapshot: second.result.snapshot, purpose: "Save the record" });
		const state = await context.stateWithConfirmation();
		expect(state.confirmation.purpose).toBe("Save the record");
		await context.ipc("answer", { id: state.confirmation.id, accept: true });
		await expect(accepted).resolves.toMatchObject({ result: "Done" });
	});

	it("explains how to recover when the panel is not visible", async () => {
		context.browser.hide();
		const read = await context.request({ action: "read" });
		expect(read.result.snapshot).toBeTruthy();
		await expect(context.request({ action: "fill", element: 1, text: "hidden", snapshot: read.result.snapshot })).resolves.toMatchObject({
			error: expect.stringContaining("Ask the user to open the Web panel in this conversation, then retry."),
		});
		await expect(context.request({ action: "navigate", url: "https://example.com/background" })).resolves.toMatchObject({ result: "Navigated" });
	});
});
