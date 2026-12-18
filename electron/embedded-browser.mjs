import { WebContentsView, ipcMain, nativeImage } from "electron";
import { trackBrowserNavigation } from "./browser-navigation.mjs";
import { randomUUID } from "node:crypto";

function staleSnapshot(message) {
	return Object.assign(new Error(message), { name: "StaleBrowserSnapshot" });
}

// Load the site's icon in the guest, using its own image policies. Only a small
// raster crosses into the workbench, never a page-supplied URL or SVG.
async function renderTabIcon(source) {
	const image = new Image();
	image.referrerPolicy = "no-referrer";
	image.crossOrigin = "anonymous";
	image.src = source;
	await image.decode();
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = 32;
	const scale = 32 / Math.max(image.naturalWidth, image.naturalHeight);
	const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
	canvas.getContext("2d").drawImage(image, (32 - width) / 2, (32 - height) / 2, width, height);
	return canvas.toDataURL("image/png");
}

// Runs in an isolated world. The caller supplies data, never executable source.
function pageAction(action, args, token, staleSnapshot) {
	const visible = el => {
		if (!el.checkVisibility() || !el.getClientRects().length) return false;
		let doc = el.ownerDocument;
		while (doc !== document) {
			const frame = doc.defaultView?.frameElement;
			if (!frame?.isConnected || !frame.checkVisibility() || !frame.getClientRects().length) return false;
			doc = frame.ownerDocument;
		}
		return true;
	};
	const documents = [{ doc: document, frame: 0 }], frames = [];
	let framesTruncated = false;
	if (action === "read" || action === "find") {
		for (let i = 0; i < documents.length; i++) {
			for (const el of documents[i].doc.querySelectorAll("iframe,frame")) {
				if (!visible(el)) continue;
				if (frames.length >= 64) { framesTruncated = true; break; }
				const item = { id: frames.length + 1, parent: documents[i].frame, url: "", status: "unread" };
				try { const u = new URL(el.src || "about:blank", documents[i].doc.baseURI); item.url = u.origin === "null" ? u.protocol : u.origin + u.pathname; } catch {}
				frames.push(item);
				try {
					const doc = el.contentDocument;
					if (doc?.body) { item.status = "read"; documents.push({ doc, frame: item.id }); }
				} catch {}
			}
		}
	}
	const unread = frames.filter(frame => frame.status !== "read").length;
	const frameHint = unread ? `${unread} nested frames could not be read (cross-origin or unavailable). Inspect frame URLs or use view; an empty result does not mean the page is empty.` : "";
	if (action === "find") {
		const body = documents.map(({ doc }) => doc.body?.innerText ?? "").join("\n");
		const matches = [];
		const query = args.query;
		const haystack = body.toLowerCase(), needle = query.toLowerCase();
		for (let i = haystack.indexOf(needle); i >= 0 && matches.length < 20; i = haystack.indexOf(needle, i + needle.length))
			matches.push(body.slice(Math.max(0, i - 120), i + needle.length + 120));
		return { matches, frames, framesTruncated, ...(frameHint ? { hint: frameHint } : {}) };
	}
	function labelFor(el) {
		const ids = (el.getAttribute("aria-labelledby") || "").trim().split(/\s+/);
		const referenced = ids.map(id => id && el.ownerDocument.getElementById(id)?.textContent).filter(Boolean).join(" ");
		const buttonValue = el.matches("input[type=button],input[type=submit]") ? el.value : "";
		const labels = [referenced, el.getAttribute("aria-label"), el.labels?.[0]?.innerText, el.innerText,
			el.alt, el.querySelector("img[alt]")?.alt, el.querySelector("svg title")?.textContent,
			el.placeholder, el.title, buttonValue, el.textContent];
		const label = labels.find(value => typeof value === "string" && value.trim());
		if (label) return label.trim().slice(0, 200);
		return el.matches("a[href]") && /^https?:$/.test(el.protocol) ? (el.origin + el.pathname).slice(0, 200) : "";
	}
	if (action === "read") {
		const visibleElements = documents.flatMap(({ doc }) => Array.from(doc.querySelectorAll("a[href],summary,button,input,select,textarea,[contenteditable=true],[role=button]")))
			.filter(visible);
		const elements = visibleElements.slice(0, 180);
		const text = documents.map(({ doc }) => doc.body?.innerText ?? "").join("\n");
		const main = document.querySelector("main, [role=main]") || document.body;
		const intro = [];
		for (const el of main.querySelectorAll("h1, p")) {
			if (!visible(el)) continue;
			const line = el.innerText?.trim();
			if (line) intro.push(line.slice(0, 240));
			if (intro.length === 2) break;
		}
		globalThis.piBrowserElements = elements;
		globalThis.piBrowserSnapshot = token;
		const items = elements.map((el, index) => ({ id: index + 1, frame: documents.find(item => item.doc === el.ownerDocument).frame, role: el.getAttribute("role") || el.tagName.toLowerCase(), label: labelFor(el) }));
		return {
			frames, framesTruncated,
			title: document.title,
			url: location.origin + location.pathname,
			excerpt: intro.join(" · ").slice(0, 240),
			hasForm: document.forms.length > 0,
			textTruncated: text.length > 24000,
			elementsTruncated: visibleElements.length > elements.length,
			text: text.slice(0, 24000),
			elements: items,
			...((frameHint || items.some(item => !item.label)) ? { hint: [frameHint, items.some(item => !item.label) ? "For unnamed controls use view, then clickAt with the snapshot from view." : ""].filter(Boolean).join(" ") } : {}),
		};
	}
	function describe(el) {
		if (!el) return { label: "?", confirm: true };
		if (!el.isConnected || !visible(el)) throw staleSnapshot("Element changed. Read again.");
		const buttonValue = el.matches("input[type=button],input[type=submit]") ? el.value : "";
		const actionLabel = (el.innerText || el.getAttribute("aria-label") || buttonValue || el.getAttribute("placeholder") || el.title || el.tagName).trim().slice(0, 160);
		const label = labelFor(el) || actionLabel;
		const navigation = el.matches("a[href]") && /^https?:$/.test(el.protocol) && !el.matches("[download],[onclick],[role=button]") && el.getAttribute("href") !== "#";
		const browse = /^(search|next|previous|more|expand|搜索|查询|下一页|上一页|展开|加载更多)$/i.test(actionLabel);
		const consequential = /submit|send|delete|remove|purchase|order now|confirm|save|提交|发送|删除|购买|下单|确认|保存/i.test([actionLabel, label, el.getAttribute("href")].join(" "));
		const input = el.matches("textarea,input[type=text],input[type=search],input:not([type]),[contenteditable=true]");
		return { label, href: el.href, confirm: consequential || (!input && !navigation && !browse && !el.matches("summary,[aria-expanded]")) };
	}
	function controlState(el) {
		const fields = Array.from(el?.form?.elements || []);
		return JSON.stringify(fields.map(field => [field.name, field.value, field.checked, field.disabled]));
	}
	if (action === "rememberFocus") {
		const element = document.activeElement;
		globalThis.piBrowserFocus = { element, fields: controlState(element) };
		return element?.getAttribute("aria-label") || element?.getAttribute("name") || element?.tagName || "";
	}
	if (action === "checkFocus") {
		const saved = globalThis.piBrowserFocus;
		return saved?.element === document.activeElement && saved.fields === controlState(saved.element);
	}
	if (action === "inspectPoint" || action === "checkPoint") {
		const node = document.elementFromPoint(args.fractionX * innerWidth, args.fractionY * innerHeight);
		const element = node?.closest("a[href],button,summary,[role=button],input,textarea,[aria-expanded]") || node;
		if (action === "checkPoint") {
			const saved = globalThis.piBrowserPoint;
			return saved?.element === element && saved.fields === controlState(element) && saved.description === JSON.stringify(describe(element));
		}
		const description = describe(element);
		globalThis.piBrowserPoint = { element, fields: controlState(element), description: JSON.stringify(description) };
		return description;
	}
	if (args.snapshot !== globalThis.piBrowserSnapshot) throw staleSnapshot("Page changed. Read again.");
	if (action === "inspect") {
		const el = globalThis.piBrowserElements?.[args.element - 1];
		globalThis.piBrowserFields = controlState(el);
		return describe(el);
	}
	globalThis.piBrowserSnapshot = undefined;
	if (action === "scroll") {
		window.scrollBy(0, args.direction === "up" ? -innerHeight : innerHeight);
		return true;
	}
	const el = globalThis.piBrowserElements?.[args.element - 1];
	if (!el?.isConnected || !visible(el) || el.matches(":disabled")) throw staleSnapshot("Element changed. Read the page again.");
	if (action === "click") {
		if (globalThis.piBrowserFields !== controlState(el) || JSON.stringify(describe(el)) !== JSON.stringify(args.expected)) throw staleSnapshot("Element changed. Read again.");
		el.click();
		return true;
	}
	if (
		action === "fill" &&
		(el.tagName === "TEXTAREA" ||
			(el.tagName === "INPUT" && ["search", "text", "url", "email", "tel", "number"].includes(el.type))) &&
		!el.readOnly
	) {
		const prototype = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
		Object.getOwnPropertyDescriptor(prototype, "value").set.call(el, args.text);
		el.dispatchEvent(new Event("input", { bubbles: true }));
		el.dispatchEvent(new Event("change", { bubbles: true }));
		return true;
	}
	if (action === "fill" && el.isContentEditable) {
		el.focus();
		const range = el.ownerDocument.createRange();
		range.selectNodeContents(el);
		const selection = el.ownerDocument.defaultView.getSelection();
		selection.removeAllRanges();
		selection.addRange(range);
		if (el.ownerDocument.execCommand("insertText", false, args.text)) return true;
	}
	throw Error("Unsupported field.");
}

export function installEmbeddedBrowser(getWindow, getOrigin, getClient) {
	const tabs = new Map();
	const navigation = new WeakMap();
	const icons = new WeakMap();
	let active, shown, bounds, owner, snapshot, snapshotOwner, attached, visual, confirmation;
	let frameRevision = 0, stateRevision = 0;
	const requests = new Map();
	const current = () => tabs.get(active)?.webContents;
	const invalidate = () => {
		frameRevision++;
		snapshot = undefined;
		snapshotOwner = undefined;
		visual = undefined;
		confirmation?.finish(false);
	};
	const state = () => ({
		// IPC replies and pushed page events can reach React out of order.
		revision: ++stateRevision,
		active,
		owner,
		confirmation: confirmation?.display,
		tabs: [...tabs].map(([id, view]) => ({
			id,
			title: view.webContents.getTitle(),
			favicon: icons.get(view.webContents)?.image,
			url: view.webContents.getURL(),
			loading: view.webContents.isLoadingMainFrame(),
			failure: navigation.get(view.webContents)?.failure,
			back: view.webContents.navigationHistory.canGoBack(),
			forward: view.webContents.navigationHistory.canGoForward(),
		})),
	});
	const publish = () => {
		const win = getWindow();
		if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send("embedded-browser-state", state());
	};
	let fitRequest = 0;
	let fittedWidth, fittedView;
	function layout(refit = false) {
		const win = getWindow();
		const target =
			win && shown && bounds && current()?.getURL() && current().getURL() !== "about:blank" ? tabs.get(active) : undefined;
		if (attached !== target) {
			if (attached && win && !win.isDestroyed()) win.contentView.removeChildView(attached);
			attached = target;
			if (attached) win.contentView.addChildView(attached);
		}
		if (attached) attached.setBounds(bounds);
		const width = attached && bounds.width;
		if (!refit && fittedWidth === width && fittedView === attached) return;
		fittedWidth = width;
		fittedView = attached;
		const request = ++fitRequest;
		if (!attached || !width) return;
		const wc = attached.webContents;
		wc.setZoomFactor(1);
		void wc.executeJavaScript("Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth || 0)").then(contentWidth => {
			if (request !== fitRequest || wc.isDestroyed() || !Number.isFinite(contentWidth) || contentWidth <= width + 1) return;
			wc.setZoomFactor(Math.max(0.25, width / contentWidth));
			invalidate();
		}).catch(() => {});
	}
	function url(value) {
		const u = new URL(value);
		if (!["https:", "http:"].includes(u.protocol) || u.username || u.password || u.origin === getOrigin())
			throw Error("Unsupported URL");
		return u.href;
	}
	function select(id) {
		if (!tabs.has(id)) throw Error("Tab closed");
		active = id;
		invalidate();
		layout();
		publish();
	}
	function add(options = {}) {
		const view = new WebContentsView({
			...options,
			webPreferences: {
				...options.webPreferences,
				preload: undefined,
				partition: "persist:pi-browser",
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
			},
		});
		const wc = view.webContents;
		// Native content is composited above the renderer's rounded frame.
		view.setBorderRadius(10);
		wc.session.setPermissionRequestHandler((_wc, _perm, reply) => reply(false));
		wc.session.setPermissionCheckHandler(() => false);
		const session = wc.session;
		session.webRequest.onBeforeRequest((details, reply) => {
			const u = new URL(details.url);
			reply({
				cancel:
					["http:", "https:", "ws:", "wss:"].includes(u.protocol) &&
					u.port === new URL(getOrigin()).port &&
					["localhost", "127.0.0.1", "[::1]"].includes(u.hostname),
			});
		});
		tabs.set(wc.id, view);
		const nav = trackBrowserNavigation(wc, url, publish);
		navigation.set(wc, nav);
		wc.on("did-navigate", () => icons.delete(wc));
		wc.on("page-favicon-updated", async (_event, urls) => {
			const source = urls.find(value => value.length <= 65536 && /^(https?:\/\/|data:image\/)/i.test(value));
			if (!source || icons.get(wc)?.source === source) return;
			const icon = { source };
			icons.set(wc, icon);
			try {
				if (!source.startsWith("data:")) url(source);
				const image = await wc.executeJavaScriptInIsolatedWorld(1002, [{
					code: `(${renderTabIcon.toString()})(${JSON.stringify(source)})`,
				}]);
				if (wc.isDestroyed() || icons.get(wc) !== icon || !tabs.has(wc.id)) return;
				icon.image = image;
				publish();
			} catch { /* No usable icon for this page. Keep the globe. */ }
		});
		function guardNavigation(event) {
			try { url(event.url); }
			catch {
				event.preventDefault();
				if (event.isMainFrame) nav.block(event.url);
			}
		}
		wc.on("will-navigate", guardNavigation);
		wc.on("will-redirect", guardNavigation);
		wc.setWindowOpenHandler(({ url: target }) => {
			if (!shown || current() !== wc) return { action: "deny" };
			if (target && target !== "about:blank") {
				try {
					url(target);
				} catch {
					return { action: "deny" };
				}
			}
			return { action: "allow", createWindow: options => add(options) };
		});
		const manualInput = () => { if (active === wc.id) invalidate(); };
		wc.on("before-input-event", manualInput);
		wc.on("before-mouse-event", (_event, input) => {
			if (["mouseDown", "mouseWheel", "touchStart"].includes(input.type)) manualInput();
		});
		wc.on("did-start-navigation", () => {
			if (wc.id === active) invalidate();
		});
		// A page title can be visible while snapshots still refer to the
		// previous document. Keep the renderer in sync with the capture gate.
		wc.on("did-start-loading", publish);
		wc.on("did-finish-load", publish);
		for (const event of ["did-navigate", "did-navigate-in-page", "page-title-updated", "did-stop-loading"])
			wc.on(event, () => {
				if (event !== "page-title-updated") layout(event === "did-stop-loading" && wc.id === active);
				publish();
			});
		const id = wc.id;
		wc.once("destroyed", () => {
			if (!tabs.delete(id) || active !== id) return;
			if (tabs.size) select([...tabs.keys()].pop());
			else {
				active = undefined;
				invalidate();
				layout();
				publish();
			}
		});
		select(id);
		return wc;
	}
	function hide() {
		shown = false;
		owner = undefined;
		invalidate();
		bounds = undefined;
		layout();
	}
	async function capture(wc, check) {
		const native = await wc.capturePage();
		check();
		const img = nativeImage.createFromBuffer(native.toPNG({ scaleFactor: 1 }));
		if (img.isEmpty()) throw Error("Empty browser screenshot.");
		return img.getSize().width > 1440 ? img.resize({ width: 1440 }) : img;
	}
	ipcMain.handle("embedded-browser", async (event, action, value) => {
		const win = getWindow();
		if (
			!win ||
			win.isDestroyed() ||
			event.sender !== win.webContents ||
			event.senderFrame !== win.webContents.mainFrame ||
			new URL(event.senderFrame.url).origin !== getOrigin()
		)
			throw Error("Unavailable");
		if (action === "capture" && !shown) throw Error("Browser not visible");
		if (action === "open") {
			if (typeof value !== "string" || !value) throw Error("Missing browser conversation.");
			if (value !== owner) invalidate();
			owner = value;
			shown = true;
			if (!current()) add();
		} else if (action === "hide") hide();
		else if (shown) {
			const wc = current();
			switch (action) {
				// A user-initiated draft attachment must not rotate the model's
				// action snapshot or be included in published browser state.
				case "capture": {
					const revision = frameRevision;
					const check = () => {
						if (!wc || wc.isDestroyed() || wc !== current() || !shown || !bounds || !win.isVisible() ||
							!owner || value?.owner !== owner || value?.tab !== active || value?.url !== wc.getURL() ||
							revision !== frameRevision || confirmation || wc.isLoadingMainFrame() || attached?.webContents !== wc)
							throw Error("Page unavailable or changed");
						url(wc.getURL());
					};
					check();
					const frame = await capture(wc, check);
					return frame.toJPEG(90);
				}
				case "answer": {
					if (value?.id === confirmation?.display.id && confirmation) confirmation.finish(value.accept === true);
					break;
				}
				case "bounds": {
					if (value) {
						const scale = win.webContents.getZoomFactor();
						const next = {
							x: Math.round(value.x * scale),
							y: Math.round(value.y * scale),
							width: Math.round(value.width * scale),
							height: Math.round(value.height * scale),
						};
						if ((visual || confirmation) && JSON.stringify(next) !== JSON.stringify(bounds)) invalidate();
						bounds = next;
					} else {
						bounds = undefined;
						invalidate();
					}
					layout();
					break;
				}
				case "add":
					add();
					break;
				case "select":
					select(value);
					break;
				case "close": {
					const closed = tabs.get(value);
					if (!closed) break;
					tabs.delete(value);
					if (value === active) {
						if (tabs.size) select([...tabs.keys()].pop());
						else add();
					}
					closed.webContents.close();
					break;
				}
				case "go":
					await navigation.get(wc).go(value);
					break;
				case "retry":
					if (value === active) await navigation.get(wc).retry();
					break;
				case "back":
					wc.navigationHistory.goBack();
					break;
				case "forward":
					wc.navigationHistory.goForward();
					break;
				case "reload":
					wc.reload();
					break;
			}
		}
		return state();
	});
	/** After a stale failure, hand back a fresh read so the model can retry without another round trip. */
	async function freshObservation(msg) {
		const wc = current();
		if (msg.client !== getClient() || !msg.owner || !wc) return undefined;
		const permitted = () => owner === msg.owner && shown && bounds && getWindow()?.isVisible() &&
			msg.client === getClient() && !requests.get(msg.id)?.signal.aborted && current() === wc;
		if (!permitted()) return undefined;
		if (wc.isLoadingMainFrame()) return undefined;
		const page = wc.getURL();
		if (!page || page === "about:blank") return undefined;
		try { url(page); } catch { return undefined; }
		const token = randomUUID();
		const args = ["read", "{}", token].map(value => JSON.stringify(value)).join(",");
		const response = await wc.executeJavaScriptInIsolatedWorld(1001, [{
			code: `(() => { try { return { value: (${pageAction.toString()})(${args},${staleSnapshot.toString()}) }; }
				catch (error) { return { error: String(error.message || error), stale: error.name === "StaleBrowserSnapshot" }; } })()`,
		}]);
		if (response.error || !permitted()) return undefined;
		invalidate();
		snapshot = token;
		snapshotOwner = msg.owner;
		const { text, ...observation } = response.value;
		return { snapshot: token, ...observation, hint: [observation.hint, "Fresh snapshot attached; retry with it. Screenshot input (clickAt, scrollAt, type, key) still needs view."].filter(Boolean).join(" ") };
	}
	async function execute(msg) {
		let wc = current();
		const a = msg.args.action === "find" ? { ...msg.args, query: (msg.args.query ?? msg.args.text)?.trim() } : msg.args;
		const global = msg.global === true;
		const background = global && ["read", "find", "tabs", "navigate", "openTab", "selectTab"].includes(a.action);
		if (msg.client !== getClient() || !msg.owner) throw Error("Browser control is inactive.");
		if (background && !wc) {
			add();
			wc = current();
		}
		// Global text and navigation access never grants input or screenshots
		// in another conversation's visible panel, even during a handoff.
		const visible = () => !!(owner === msg.owner && shown && bounds && getWindow()?.isVisible() && wc);
		if (!wc || (!global && !visible()))
			throw Error("Browser control is inactive. Ask the user to open the Web panel in this conversation, then retry.");
		if (global && !background && !visible()) throw Error("The Web panel must be visible for screenshots, element input and confirmed actions. Ask the user to open the Web panel in this conversation, then retry.");
		if (a.action === "find" && !a.query) throw Error("Provide text to find using query (or text).");
		if (["fill", "type"].includes(a.action) && typeof a.text !== "string") throw Error("Missing input text.");
		if (a.action === "key" && !["Enter", "Tab", "Escape", "ArrowDown", "ArrowUp"].includes(a.key)) throw Error("Unsupported key.");
		if (wc.isLoadingMainFrame()) throw Error("Page is loading. Read again.");
		const blank = !wc.getURL() || wc.getURL() === "about:blank";
		if (!blank) url(wc.getURL());
		const signal = requests.get(msg.id).signal;
		const observe = ["read", "view", "find", "tabs"].includes(a.action);
		// URL-only actions never reference page elements. find and tabs do not change the
		// page either, so they keep the current token instead of invalidating it.
		const urlOnly = ["openTab", "navigate", "selectTab"].includes(a.action);
		const rotate = a.action === "read" || a.action === "view";
		if (!observe && !urlOnly && !a.snapshot?.trim()) throw Error("Missing snapshot. Pass the exact snapshot returned by the latest read or view.");
		if (!observe && !urlOnly && (a.snapshot !== snapshot || snapshotOwner !== msg.owner)) throw staleSnapshot("Page changed. Read the active tab again. For screenshot input, use view again and pass its snapshot.");
		const token = rotate ? randomUUID() : snapshot;
		if (rotate) {
			invalidate();
			snapshot = token;
			snapshotOwner = msg.owner;
		}
		const check = () => {
			if (signal.aborted || msg.client !== getClient()) throw Error("Browser control cancelled or inactive.");
			if (!background && !visible()) throw Error("Browser control cancelled or inactive.");
			if (snapshot !== token || current() !== wc) throw staleSnapshot("Page changed. Read or view the active tab again.");
		};
		async function run(action, data = a) {
			// find is valid without a snapshot. An undefined argument would leave
			// an empty slot between commas in the isolated-world call.
			const args = [action, data, token ?? null].map(value => JSON.stringify(value)).join(",");
			const response = await wc.executeJavaScriptInIsolatedWorld(1001, [{
				code: `(() => { try { return { value: (${pageAction.toString()})(${args},${staleSnapshot.toString()}) }; }
					catch (error) { return { error: String(error.message || error), stale: error.name === "StaleBrowserSnapshot" }; } })()`,
			}]);
			if (response.error) throw response.stale ? staleSnapshot(response.error) : Error(response.error);
			return response.value;
		}
		async function approve(target) {
			if (!visible()) throw Error("The Web panel must be visible to confirm this action. Ask the user to open the Web panel in this conversation, then retry.");
			check();
			const accepted = await new Promise(resolve => {
				const cancel = () => confirmation?.finish(false);
				confirmation = {
					display: { id: randomUUID(), site: blank ? "about:blank" : new URL(wc.getURL()).host, target, purpose: a.purpose },
					finish(answer) {
						confirmation = undefined;
						signal.removeEventListener("abort", cancel);
						publish();
						resolve(answer);
					},
				};
				signal.addEventListener("abort", cancel, { once: true });
				publish();
			});
			if (!accepted) {
				if (snapshot === token) invalidate();
				throw Error("Action cancelled. Do not retry.");
			}
			check();
		}
		if (a.action === "tabs") return { snapshot: snapshotOwner === msg.owner ? token : undefined, active, tabs: state().tabs.map(({ id, title }) => ({ id, title })) };
		if (a.action === "selectTab") {
			select(a.tab);
			return "Tab selected";
		}
		if (a.action === "openTab") {
			let destination;
			try { destination = a.url && url(a.url); }
			catch { return { ok: false, code: "UNSUPPORTED_URL", url: "", canRetry: false }; }
			const tab = add();
			if (destination) {
				const result = await navigation.get(tab).go(destination, signal);
				if (!result.ok) return result;
			}
			return "Tab opened";
		}
		if (a.action === "navigate") {
			const result = await navigation.get(wc).go(a.url, signal);
			return result.ok ? "Navigated" : result;
		}
		if (blank && a.action === "read") return { snapshot: token, text: "New tab", elements: [] };
		if (blank) throw Error("Navigate to a web page first.");
		if (a.action === "view") {
			const viewport = { ...bounds };
			const zoom = wc.getZoomFactor();
			const focus = await run("rememberFocus");
			const frame = await capture(wc, check);
			check();
			if (bounds.width !== viewport.width || bounds.height !== viewport.height || wc.getZoomFactor() !== zoom) throw staleSnapshot("Viewport changed. View again.");
			visual = { ...frame.getSize(), frame, focus, zoom };
			return { snapshot: token, ...frame.getSize(), image: frame.toJPEG(80).toString("base64") };
		}
		if (["clickAt", "scrollAt", "type", "key"].includes(a.action)) {
			const shot = visual;
			if (!shot) throw Error("Pass the snapshot returned by view for screenshot input.");
			if (shot.zoom !== wc.getZoomFactor()) throw staleSnapshot("Page zoom changed. View again.");
			const pointer = a.action === "clickAt" || a.action === "scrollAt";
			if (pointer && !(Number.isInteger(a.x) && a.x >= 0 && a.x < shot.width && Number.isInteger(a.y) && a.y >= 0 && a.y < shot.height))
				throw Error("Coordinates outside screenshot.");
			const location = { fractionX: a.x / shot.width, fractionY: a.y / shot.height };
			const target = a.action === "clickAt" ? await run("inspectPoint", location) : undefined;
			check();
			if (target?.confirm || a.key === "Enter")
				await approve(target ? `${target.label} (${a.x}, ${a.y})` : [a.key || a.action, shot.focus].filter(Boolean).join(" · "));
			getWindow().focus();
			if (pointer) {
				const frame = await capture(wc, check);
				const x = Math.max(0, a.x - 24), y = Math.max(0, a.y - 24);
				const region = { x, y, width: Math.min(49, shot.width - x), height: Math.min(49, shot.height - y) };
				if (!frame.crop(region).toBitmap().equals(shot.frame.crop(region).toBitmap()) ||
					(target && !await run("checkPoint", location))) throw staleSnapshot("Screenshot target changed. View again.");
			} else if (!await run("checkFocus")) throw staleSnapshot("Focused field changed. View again.");
			check();
			if (shot.zoom !== wc.getZoomFactor()) throw staleSnapshot("Page zoom changed. View again.");
			const point = pointer ? { x: Math.floor(a.x * bounds.width / shot.width), y: Math.floor(a.y * bounds.height / shot.height) } : undefined;
			invalidate();
			wc.focus();
			if (a.action === "clickAt") {
				for (const type of ["mouseDown", "mouseUp"]) wc.sendInputEvent({ type, ...point, button: "left", clickCount: 1 });
			} else if (a.action === "scrollAt") wc.sendInputEvent({ type: "mouseWheel", ...point, deltaX: 0, deltaY: (a.direction === "up" ? 1 : -1) * Math.round(bounds.height * .8) });
			else if (a.action === "type") await wc.insertText(a.text);
			else {
				wc.sendInputEvent({ type: "keyDown", keyCode: a.key });
				if (a.key === "Enter") wc.sendInputEvent({ type: "char", keyCode: "\r" });
				wc.sendInputEvent({ type: "keyUp", keyCode: a.key });
			}
			return "Done";
		}
		let data = a;
		if (a.action === "click") {
			const target = await run("inspect");
			check();
			if (target.confirm) await approve(target.label);
			data = { ...a, expected: target };
		}
		const result = await run(a.action, data);
		if (observe) {
			check();
			return { snapshot: snapshotOwner === msg.owner ? token : undefined, ...result };
		}
		invalidate();
		return "Done";
	}
	return {
		hide,
		reset() {
			hide();
			publish();
		},
		attach(child) {
			child.once("disconnect", () => { for (const request of requests.values()) request.abort(); });
			child.on("message", msg => {
				if (msg?.type === "embedded-browser-cancel") { requests.get(msg.id)?.abort(); return; }
				if (msg?.type !== "embedded-browser") return;
				const reply = body => {
					if (child.connected) child.send({ type: msg.type, id: msg.id, ...body }, () => {});
				};
				if (requests.size) {
					reply({ error: "Browser is busy. Wait for the current action." });
					return;
				}
				requests.set(msg.id, new AbortController());
				execute(msg).then(
					result => reply({ result }),
					async err => {
						if (err.name !== "StaleBrowserSnapshot") return reply({ error: err.message });
						const fresh = await freshObservation(msg).catch(() => undefined);
						reply({ result: { status: "stale_snapshot", message: err.message, ...(fresh ?? {}) } });
					},
				).finally(() => requests.delete(msg.id));
			});
		},
	};
}
