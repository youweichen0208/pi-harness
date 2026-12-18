import { companionSocket, serveCompanion, reachHost, launchApp, wikiTargetKey, preferenceKeys } from "./wiki-companion.mjs";
import { createAppUpdater } from "./app-updater.mjs";
import { piPath } from "../dist/server/pi/storage-path.js";
/**
 * pi-harness Electron 桌面版主进程。
 *
 * 架构：
 *   - 主进程 fork 一个隐藏子进程跑 server（ELECTRON_RUN_AS_NODE=1），
 *     server 使用 Electron 内置的 Node 运行时，node-pty 等原生模块
 *     在 electron-builder 打包时自动 rebuild 为 Electron ABI。
 *   - BrowserWindow 加载 http://127.0.0.1:{PORT}（server 就绪后）。
 *   - 托盘：关闭窗口 → 最小化到托盘；Quit → 真正退出（杀 server 子进程）。
 *   - 自动更新：electron-updater + GitHub Releases；设置页发起下载，用户确认后重启安装。
 *
 * 开发模式（npm run dev:electron）：
 *   先构建 web + server（npm run build），然后 electron . 即可。
 *   如有 Vite dev server (:5173)，优先加载它获取 HMR。
 *
 * 与当前 server/index.ts 的耦合点（重构时请对照检查）：
 *   - 就绪标记：server 启动后 stdout 打印 "⚡ pi-harness"（见 server/index.ts
 *     httpServer.listen 回调），本文件靠这行判断 server 已就绪。
 *   - PI_WEB_PKG_ROOT：告诉 server 去哪找 web/dist（resolvePkgRoot()），
 *     打包后指向 process.resourcesPath（electron-builder extraResources）。
 *   - PI_WEB_DATA_DIR：桌面版单独用 <home>/.pi-web-desktop，与命令行版
 *     的 <home>/.pi-web 分开，避免两边同时跑互相抢 client-state.json /
 *     terminals 等运行时状态。Pi 会话和索引保存在各自数据目录中。
 */

import { installEmbeddedBrowser } from "./embedded-browser.mjs";
import { app, BrowserWindow, Tray, Menu, nativeImage, dialog, ipcMain, shell, screen } from "electron";
import { randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { desktopClientId } from "./client-identity.mjs";
import { agentRuntimeEnvironment, desktopPythonEnvironment, desktopServerExecutable } from "./agent-runtime-env.mjs";
import { bearerHeaders, desktopServerToken, desktopWindowUrl } from "./server-auth.mjs";
// electron-updater 是 CJS 包，Node ESM 下不能直接 named import，
// 得走默认导出再解构（Node 的 CJS→ESM 互操作不会自动分析 named exports）。
import electronUpdaterPkg from "electron-updater";
const { autoUpdater } = electronUpdaterPkg;

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const dataDir = piPath(process.env.PI_WEB_DATA_DIR || join(process.env.HOME || process.env.USERPROFILE || app.getPath("home"), ".pi-web-desktop"));
const explicitUserData = app.commandLine.getSwitchValue("user-data-dir");
if (explicitUserData) app.setPath("userData", piPath(explicitUserData, dataDir));
const isWikiCompanion = process.env.PI_WIKI_COMPANION === "1";
if (isWikiCompanion) {
	app.setName("pi 知识库");
	app.setPath("userData", piPath(join(dataDir, "wiki-browser"), dataDir));
}
const isDev = !app.isPackaged || !!process.env.DEV;

// ── 状态 ──
/** @type {BrowserWindow | null} */
let mainWindow = null;
/** Wiki 独立窗口（ADR-0003）：同一时刻只保留一个，重复进入导航到它。 */
/** @type {BrowserWindow | null} */
let wikiWindow = null;
const assistantWindows = new Map();
/** 全部 app 窗口（主窗口 + wiki 窗口），IPC 归属校验用。 */
/** @type {Set<BrowserWindow>} */
const windows = new Set();
// macOS animates into page fullscreen; leaving before enter-full-screen strands the page in fullscreen (#89).
/** @type {Map<BrowserWindow, boolean>} */
const fullscreenSettling = new Map();
/** 每窗口的关闭守卫握手状态（pi-window-close-ready / -result）。 */
/** @type {Map<BrowserWindow, { ready: boolean; approved: boolean; pending: { id: string; timer: NodeJS.Timeout } | null }>} */
const closeGuards = new Map();
/** @type {Tray | null} */
let tray = null;
/** @type {import("node:child_process").ChildProcess | null} */
let serverProcess = null;
let isQuitting = false;
let serverPort = 0;
// One secret per launch, kept across server restarts so the open window stays authorized.
let serverToken = desktopServerToken();
let companionPeer = null;
let pendingWikiUrl = null;
let companionPreferences = {};
let quitApproved = false;
let quitPending = null;
let targetPending = false;
const frozenWindows = new Set();
let quitLeaseTimer;
let clientId;
const embeddedBrowser = installEmbeddedBrowser(() => mainWindow, () => `http://127.0.0.1:${serverPort}`, () => clientId);


// ── 路径 ──

// asar 关掉之后（见 electron-builder.yml 里的长注释），打包后的目录结构跟开发
// 时是同构的：__dirname 是 <app>/electron，ROOT 就是 <app>——开发时是仓库根，
// 打包后是 Resources/app。dist / web/dist / node_modules 全都平铺
// 在 ROOT 下面，所以这两个函数不再需要分打包和开发两种情况。

/** server 入口：<root>/dist/server/index.js */
function getServerPath() {
	return join(ROOT, "dist", "server", "index.js");
}

/** server 找 web/dist 的根目录 */
function getPkgRoot() {
	return ROOT;
}

// ── 端口 ──

/** 找一个随机空闲端口（防止端口冲突） */
async function findFreePort() {
	return new Promise((resolve, reject) => {
		const srv = createServer();
		srv.listen(0, "127.0.0.1", () => {
			const port = /** @type {import("node:net").AddressInfo} */ (srv.address()).port;
			srv.close(() => resolve(port));
		});
		srv.on("error", reject);
	});
}

// ── 启动 Server 子进程 ──

async function startServer(reusePort) {
	serverPort = reusePort || await findFreePort();
	const serverPath = getServerPath();

	if (!existsSync(serverPath)) {
		dialog.showErrorBox(
			"pi 启动失败",
			`找不到 server 入口：${serverPath}\n\n请先执行 npm run build，然后重试。`,
		);
		app.quit();
		return;
	}

	// 桌面版数据目录与命令行版分开（见文件头注释），确保存在
	mkdirSync(dataDir, { recursive: true, mode: 0o700 });

	const serverExecutable = app.isPackaged ? desktopServerExecutable() : process.execPath;
	serverProcess = fork(serverPath, [], {
		execPath: serverExecutable,
		windowsHide: true,
		env: {
			...agentRuntimeEnvironment(getPkgRoot(), dataDir, serverExecutable),
			...(app.isPackaged ? desktopPythonEnvironment(process.resourcesPath) : {}),
			PORT: String(serverPort),
			PI_WEB_HOST: "127.0.0.1",
			PI_WEB_TOKEN: serverToken,
			PI_WEB_DATA_DIR: dataDir,
			// Workspace 列表与命令行版共用 ~/.pi-web 里的同一份；测试指定数据目录时保持隔离
			...(process.env.PI_WEB_DATA_DIR ? {} : { PI_WEB_WORKSPACES_FILE: join(process.env.HOME || process.env.USERPROFILE || "~", ".pi-web", "project-workspaces.json") }),
			PI_EMBEDDED_BROWSER: "1",
			PI_WEB_DESKTOP_CLIENT_ID: clientId,
			PI_WEB_NO_BROWSER: "1", // 不要自动打开浏览器（本身也不会打开，桌面版有自己的窗口）
			PI_WEB_PKG_ROOT: getPkgRoot(), // 告诉 server 去哪找 web/dist
			ELECTRON_RUN_AS_NODE: "1", // 以 Node.js 模式运行（非 Electron）
		},
		stdio: ["ignore", "pipe", "pipe", "ipc"],
		serialization: "json",
	});

	embeddedBrowser.attach(serverProcess);
	serverProcess.once("exit", () => embeddedBrowser.reset());

	// 收集 stdout/stderr 用于调试
	let serverOut = "";
	serverProcess.stdout?.on("data", (chunk) => {
		const text = chunk.toString();
		serverOut = (serverOut + text).slice(-64 * 1024);
		process.stdout.write(`[server] ${text}`);
	});
	serverProcess.stderr?.on("data", (chunk) => {
		const text = chunk.toString();
		serverOut = (serverOut + text).slice(-64 * 1024);
		process.stderr.write(`[server:err] ${text}`);
	});

	// 等待 server 就绪：监听 stdout 中的 "⚡ pi-harness" 标记（见 server/index.ts）
	await new Promise((resolvePromise, rejectPromise) => {
		const timeout = setTimeout(() => {
			rejectPromise(
				new Error(`Server 启动超时（30s）。最后输出：\n${serverOut.slice(-500)}`),
			);
		}, 30_000);

		const checkOutput = (chunk) => {
			const text = chunk.toString();
			if (text.includes("⚡ pi-harness") || text.includes("http://localhost")) {
				clearTimeout(timeout);
				serverProcess.stdout?.removeListener("data", checkOutput);
				resolvePromise(undefined);
			}
		};

		serverProcess.stdout?.on("data", checkOutput);
		serverProcess.on("error", (err) => {
			clearTimeout(timeout);
			rejectPromise(err);
		});
		serverProcess.on("exit", (code) => {
			clearTimeout(timeout);
			if (code !== 0) {
				// 把 server 自己最后的输出带上。只报一个 exit code=1 的话，用户在
				// 弹窗里看到的就只有「启动失败」四个字，真正的原因（模块缺失、
				// 端口被占、配置读不了）全留在没人看得到的 stdout 里——超时那条
				// 分支早就是这么做的，退出这条漏了。
				const tail = serverOut.trim().slice(-800);
				rejectPromise(
					new Error(
						`Server 退出了 (exit code=${code})` +
							(tail ? `\n\n最后输出：\n${tail}` : ""),
					),
				);
			}
		});
	});

	console.log(`[electron] server 就绪，端口 ${serverPort}`);
}

/** Keep the window's URL stable so its WebSocket can reconnect after a crash. */
function watchServerExit() {
	const child = serverProcess;
	child?.once("exit", () => {
		if (isQuitting || serverProcess !== child) return;
		serverProcess = null;
		void recoverServer();
	});
}

async function recoverServer() {
	const port = serverPort;
	let lastError;
	for (const delay of [1000, 2000, 4000]) {
		await new Promise((resolvePromise) => setTimeout(resolvePromise, delay));
		if (isQuitting) return;
		try {
			await startServer(port);
			watchServerExit();
			return;
		} catch (error) {
			lastError = error;
			// A failed startup can leave a child alive until its own timeout fires.
			serverProcess?.kill("SIGTERM");
			serverProcess = null;
		}
	}
	if (!isQuitting) dialog.showErrorBox(
		"pi 服务已断开",
		`服务重启失败，请重新打开应用。\n\n${lastError instanceof Error ? lastError.message : String(lastError)}`,
	);
}

// ── 窗口 ──

const serverOrigin = () => `http://127.0.0.1:${serverPort}`;

/** 同源且带 ?wiki-window=1 的 URL = Wiki 独立窗口请求（ADR-0003）。 */
function isWikiWindowUrl(target) {
	try {
		const parsed = new URL(target);
		return parsed.origin === serverOrigin() && parsed.pathname === "/" && parsed.searchParams.get("wiki-window") === "1";
	} catch {
		return false;
	}
}

// Web links belong in the system browser, never a new privileged app window.
function openExternal(target) {
	try {
		const parsed = new URL(target);
		if (!["http:", "https:"].includes(parsed.protocol)) return;
		void shell.openExternal(parsed.href).catch(error => console.error("Unable to open browser:", error.message));
	} catch { /* Invalid navigation targets are blocked. */ }
}

/** 窗口外壳选项：主窗口与 Wiki 窗口共用（无边框 + 沙箱 preload）。 */
function windowShellOptions(overrides = {}) {
	return {
		width: 1200,
		height: 800,
		minWidth: 800,
		minHeight: 600,
		title: "pi-harness",
		backgroundColor: "#FFFFFF",
		show: false,
		...(process.platform === "darwin"
			? { titleBarStyle: "hidden", trafficLightPosition: { x: 18, y: 17 } }
			: { frame: false }),
		webPreferences: {
			preload: join(__dirname, "preload.cjs"),
			nodeIntegration: false,
			contextIsolation: true,
			additionalArguments: [`--pi-desktop-client-id=${clientId}`],
		},
		icon: join(ROOT, "web", "dist", "apple-touch-icon.png"),
		...overrides,
	};
}

/**
 * 每个 app 窗口的公共接线：窗口状态发布、外链拦截、导航守卫、未保存离开确认、
 * 关闭守卫。hideOnClose=true（主窗口）关闭时隐藏到托盘；false（Wiki 窗口）真正关闭。
 */
function wireAppWindow(win, { hideOnClose }) {
	windows.add(win);
	closeGuards.set(win, { ready: false, approved: false, pending: null });
	// A hidden fullscreen window can leave an empty macOS Space behind. Keep
	// it visible until AppKit finishes leaving, including a close during entry.
	let hideAfterFullscreen = false;
	win.on("enter-full-screen", () => {
		if (hideAfterFullscreen && !isQuitting) win.setFullScreen(false);
	});
	win.on("leave-full-screen", () => {
		if (!hideAfterFullscreen) return;
		hideAfterFullscreen = false;
		// Let the rest of the fullscreen state listeners run before hiding.
		setImmediate(() => { if (!win.isDestroyed() && !isQuitting) win.hide(); });
	});


	const publishWindowState = () => {
		if (!win.isDestroyed()) win.webContents.send("pi-window-state", windowState(win));
	};
	// AppKit reports entry before the new Space has finished appearing.
	// During that gap isVisible() stays true. An immediate HTML exit can
	// interrupt the transition and make AppKit drop the next request.
	let spaceHidden = false;
	let entered = false;
	let settleTimer;
	const settle = () => {
		clearTimeout(settleTimer);
		if (!entered || spaceHidden || !fullscreenSettling.get(win)) return;
		if (process.platform !== "darwin") {
			fullscreenSettling.set(win, false);
			return;
		}
		// Even on a 120 Hz display two paints can precede AppKit's completion.
		// Require a short quiet period after both the native enter and reveal.
		settleTimer = setTimeout(() => {
			fullscreenSettling.set(win, false);
			publishWindowState();
		}, 100);
	};
	win.on("enter-html-full-screen", () => {
		clearTimeout(settleTimer);
		entered = win.isFullScreen();
		fullscreenSettling.set(win, !entered);
	});
	if (process.platform === "darwin") {
		win.on("hide", () => { spaceHidden = true; clearTimeout(settleTimer); });
		win.on("show", () => { spaceHidden = false; settle(); });
	}
	win.on("enter-full-screen", () => { entered = true; settle(); });
	win.on("leave-full-screen", () => {
		clearTimeout(settleTimer);
		entered = false;
		fullscreenSettling.set(win, false);
	});
	for (const event of ["maximize", "unmaximize", "enter-full-screen", "leave-full-screen", "enter-html-full-screen", "leave-html-full-screen", "restore", "show", "hide"]) {
		win.on(event, publishWindowState);
	}
	win.webContents.on("did-finish-load", publishWindowState);
	win.webContents.on("will-prevent-unload", (event) => {
		const zh = app.getLocale().startsWith("zh");
		const choice = dialog.showMessageBoxSync(win, {
			type: "warning",
			message: zh ? "文件有未保存的修改，确定放弃并离开？" : "Discard unsaved file changes and leave?",
			buttons: zh ? ["取消", "放弃修改"] : ["Cancel", "Discard changes"],
			defaultId: 0,
			cancelId: 0,
		});
		// Electron allows unloading only when this event is prevented.
		if (choice === 1) event.preventDefault();
		else { isQuitting = false; quitApproved = false; }
	});

	win.webContents.setWindowOpenHandler(({ url: target, frameName }) => {
		if (win === wikiWindow && target === "about:blank" && frameName === "pi-wiki-assistant") {
			return { action: "allow", overrideBrowserWindowOptions: {
				width: 375, height: 820, minWidth: 360, minHeight: 420,
				// Do not inherit the Wiki opener's fullscreen Space on macOS.
				fullscreen: false, fullscreenable: false,
				frame: false, title: "pi-harness", autoHideMenuBar: true,
				webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false },
			} };
		}

		if (isWikiWindowUrl(target)) {
			openWikiAppWindow(target);
			return { action: "deny" };
		}
		openExternal(target);
		return { action: "deny" };
	});
	win.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
		if (mainFrame && !inPlace) {
			const child = assistantWindows.get(win);
			if (child && !child.isDestroyed()) child.destroy();
		}
	});
	win.webContents.on("did-create-window", child => {
		// The blank assistant only hosts DOM owned by its Wiki opener.
		assistantWindows.set(win, child);
		child.on("close", event => {
			if (!win.isDestroyed() && !isQuitting) { event.preventDefault(); child.hide(); win.webContents.send("pi-assistant-hidden"); }
		});
		child.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: "deny" }; });
		child.webContents.on("will-navigate", event => event.preventDefault());
		const dispose = () => { if (!child.isDestroyed()) child.destroy(); };
		win.once("closed", dispose);
		child.once("closed", () => { assistantWindows.delete(win); win.removeListener("closed", dispose); });
	});
	const guardNavigation = (event, target) => {
		try { if (new URL(target).origin === serverOrigin()) return; } catch { /* fall through */ }
		event.preventDefault();
		openExternal(target);
	};
	win.webContents.on("will-navigate", guardNavigation);
	win.webContents.on("will-redirect", guardNavigation);

	// Give the editor a chance to flush before hiding or quitting. Keep the server
	// alive until the matching main-frame acknowledgement; failure cancels closing.
	win.on("close", (event) => {
		if (hideAfterFullscreen && !isQuitting) { event.preventDefault(); return; }
		const guard = closeGuards.get(win);
		if (!quitApproved && guard?.ready && !guard.approved) {
			event.preventDefault();
			if (!guard.pending) {
				const id = randomUUID();
				guard.pending = { id, timer: setTimeout(() => { guard.pending = null; isQuitting = false; win.show(); }, 30000) };
				win.webContents.send("pi-window-before-close", id);
			}
			return;
		}
		if (guard) guard.approved = false;
		if (hideOnClose && !isQuitting) {
			event.preventDefault();
			if (process.platform === "darwin" && win.isFullScreen()) {
				hideAfterFullscreen = true;
				win.setFullScreen(false);
			} else win.hide();
		}
	});

	win.on("closed", () => {
		windows.delete(win);
		const guard = closeGuards.get(win);
		if (guard?.pending?.resolve) guard.pending.resolve(false);
		if (guard?.pending) clearTimeout(guard.pending.timer);
		closeGuards.delete(win);
		clearTimeout(settleTimer);
		fullscreenSettling.delete(win);
		if (win === mainWindow) mainWindow = null;
		if (win === wikiWindow) wikiWindow = null;
	});
}

function createWindow() {
	// Electron 的工作区尺寸使用逻辑像素，已排除系统菜单栏与任务栏。
	const area = screen.getPrimaryDisplay().workArea;
	const width = Math.min(1585, Math.max(1, area.width - 32));
	const height = Math.min(1060, Math.max(1, area.height - 32));
	mainWindow = new BrowserWindow(windowShellOptions({
		width,
		height,
		minWidth: Math.min(800, width),
		minHeight: Math.min(600, height),
		x: area.x + Math.floor((area.width - width) / 2),
		y: area.y + Math.floor((area.height - height) / 2),
	}));
	mainWindow.on("hide", () => embeddedBrowser.reset());
	mainWindow.webContents.on("did-start-navigation", (_e, _url, inPlace, main) => { if (main && !inPlace) embeddedBrowser.hide(); });
	wireAppWindow(mainWindow, { hideOnClose: true });
	// 加载 localhost 上的 server
	mainWindow.loadURL(desktopWindowUrl(serverPort, serverToken));

	mainWindow.once("ready-to-show", () => {
		if (process.env.PI_WIKI_HOST_BACKGROUND !== "1") mainWindow.show();
	});

	// 开发模式打开 DevTools
	if (isDev) {
		mainWindow.webContents.openDevTools({ mode: "detach" });
	}
}

/**
 * Wiki 独立窗口（ADR-0003）：渲染进程 window.open 一个 ?wiki-window=1 的同源
 * URL 时由这里创建/复用。同一时刻只有一个 Wiki 窗口，重复进入导航到新文档并聚焦。
 */
async function openWikiAppWindow(url) {
	if (process.platform === "darwin" && app.isPackaged && !isWikiCompanion) {
		try {
			if (companionPeer?.connected) await companionPeer.call("open", url);
			else { pendingWikiUrl = url; await launchApp(join(process.resourcesPath, "..", "Helpers", "pi 知识库.app")); }
		} catch (error) { companionPeer = null; dialog.showErrorBox("知识库打开失败", error.message); }
		return;
	}
	if (targetPending) return;

	if (wikiWindow && !wikiWindow.isDestroyed()) {
		if (!isWikiCompanion) { void wikiWindow.loadURL(url); wikiWindow.show(); wikiWindow.focus(); return; }
		const target = new URL(url);
		if (target.searchParams.get("knowledge-library") === "1" && !target.searchParams.get("cwd")) {
			const response = await fetch(`${serverOrigin()}/api/knowledge-library`, {
				method: "POST", headers: { "Content-Type": "application/json", ...bearerHeaders(serverToken) }, body: JSON.stringify({ action: "read" }),
			});
			if (!response.ok) throw Error("Unable to read knowledge library");
			const config = await response.json();
			if (config.cwd) target.searchParams.set("cwd", config.cwd);
			if (config.path) target.searchParams.set("doc", config.path);
			url = target.href;
		}
		if (wikiTargetKey(wikiWindow.webContents.getURL()) !== wikiTargetKey(url)) {
			targetPending = true;
			try {
				if (!await prepareWindow(wikiWindow)) return;
				await wikiWindow.loadURL(url);
			} finally { targetPending = false; }
		}
		if (wikiWindow.isMinimized()) wikiWindow.restore();
		wikiWindow.show();
		wikiWindow.focus();
		return;
	}
	wikiWindow = new BrowserWindow(windowShellOptions({
		width: 1100,
		height: 800,
		minWidth: 720,
		minHeight: 480,
		title: "pi wiki",
	}));
	wireAppWindow(wikiWindow, { hideOnClose: false });
	if (isWikiCompanion) {
		// Seed only fixed preferences and authentication before application scripts run.
		await wikiWindow.webContents.session.cookies.set({ url: serverOrigin(), name: "pi_web_token", value: serverToken, httpOnly: true, sameSite: "strict" });
		await wikiWindow.loadURL(serverOrigin() + "/api/health");
		await wikiWindow.webContents.executeJavaScript(`localStorage.setItem("pi-harness:token", ${JSON.stringify(serverToken)});`);
		await wikiWindow.webContents.executeJavaScript(`(() => { const values = ${JSON.stringify(companionPreferences)}; for (const [key, value] of Object.entries(values)) if (value !== null && localStorage.getItem(key) === null) localStorage.setItem(key, value); })()`);
	}
	await wikiWindow.loadURL(url);
	wikiWindow?.show();
}

/** Resolve the app window that sent an IPC event; foreign webContents get nothing. */
function windowOf(event) {
	const win = BrowserWindow.fromWebContents(event.sender);
	return win && windows.has(win) ? win : null;
}

ipcMain.handle("pi-assistant-visibility", (event, visible) => {
	const owner = windowOf(event);
	if (!owner || event.senderFrame !== owner.webContents.mainFrame) return;
	const child = assistantWindows.get(owner);
	if (!child || child.isDestroyed()) return;
	if (visible === true) { child.show(); child.focus(); } else child.hide();
});

ipcMain.on("pi-window-close-ready", (event, ready) => {
	const win = windowOf(event);
	const guard = win && closeGuards.get(win);
	if (guard && event.senderFrame === win.webContents.mainFrame) guard.ready = ready === true;
});
ipcMain.on("pi-window-close-result", async (event, result) => {
	const win = windowOf(event);
	if (!win || event.senderFrame !== win.webContents.mainFrame) return;
	const guard = closeGuards.get(win);
	if (!guard?.pending || result?.id !== guard.pending.id) return;
	if (result.allow === true) await rememberWikiPreferences(win);
	if (!guard.pending || result?.id !== guard.pending.id) return;
	if (guard.pending.resolve) { guard.pending.resolve(result.allow === true); return; }
	clearTimeout(guard.pending.timer); guard.pending = null;
	if (result.allow !== true) { isQuitting = false; win.show(); win.focus(); return; }
	guard.approved = true;
	if (isQuitting) app.quit(); else win.close();
});

// Only the app's own windows may control themselves. The renderer receives
// fixed operations, never an arbitrary Electron method or channel.
ipcMain.handle("pi-window-action", (event, action) => {
	const win = windowOf(event);
	if (!win || win.isDestroyed()) return;
	switch (action) {
		case "minimize": win.minimize(); break;
		case "toggle-maximize":
			if (win.isFullScreen()) win.setFullScreen(false);
			else if (win.isMaximized()) win.unmaximize();
			else win.maximize();
			break;
		case "close": win.close(); break;
	}
});
// The renderer supplies workspace identity, never an arbitrary executable path.
// Ask our authenticated server to resolve the active workspace's file first.
ipcMain.handle("pi-wiki-open-file", async (event, request) => {
	const win = windowOf(event);
	if (!win || win.isDestroyed() || event.senderFrame !== win.webContents.mainFrame) throw new Error("Forbidden");
	if (!request || ![request.clientId, request.cwd, request.path].every(value => typeof value === "string")) throw new Error("Invalid file request");
	const response = await fetch(`http://127.0.0.1:${serverPort}/api/wiki`, {
		method: "POST", headers: { "Content-Type": "application/json", ...bearerHeaders(serverToken) },
		body: JSON.stringify({ clientId: request.clientId, cwd: request.cwd, path: request.path, action: "open-info" }),
	});
	const result = await response.json();
	if (!response.ok || typeof result.absolute !== "string") throw new Error(result.error || "Unable to open file");
	const error = await shell.openPath(result.absolute);
	if (error) throw new Error(error);
});
ipcMain.handle("pi-extension-open-path", async (event, request) => {
	const win = windowOf(event);
	if (!win || win.isDestroyed() || event.senderFrame !== win.webContents.mainFrame) throw new Error("Forbidden");
	if (!request || ![request.clientId, request.cwd, request.id].every(value => typeof value === "string")) throw new Error("Invalid package request");
	const response = await fetch(`http://127.0.0.1:${serverPort}/api/extensions`, {
		method: "POST", headers: { "Content-Type": "application/json", ...bearerHeaders(serverToken) },
		body: JSON.stringify({ clientId: request.clientId, cwd: request.cwd, id: request.id, action: "open-info" }),
	});
	const result = await response.json();
	if (!response.ok || typeof result.absolute !== "string") throw new Error(result.error || "Installed path unavailable");
	if (request.id === "extensions:user") {
		const error = await shell.openPath(result.absolute);
		if (error) throw new Error(error);
	} else shell.showItemInFolder(result.absolute);
});
ipcMain.handle("pi-window-state-read", (event) => {
	const win = windowOf(event);
	if (!win || win.isDestroyed()) return null;
	return windowState(win);
});
function windowState(win) {
	return { maximized: win.isMaximized(), fullscreen: win.isFullScreen(), visible: win.isVisible(), fullscreenSettling: fullscreenSettling.get(win) ?? false };
}

async function rememberWikiPreferences(win) {
	if (!isWikiCompanion || win !== wikiWindow || win.isDestroyed()) return;
	try {
		const values = await win.webContents.executeJavaScript(`Object.fromEntries(${JSON.stringify(preferenceKeys)}.map(key => [key, localStorage.getItem(key)]))`);
		const path = join(app.getPath("userData"), "wiki-preferences.json");
		writeFileSync(path + ".tmp", JSON.stringify(values), { mode: 0o600 });
		renameSync(path + ".tmp", path);
	} catch { /* Preferences cannot veto successfully saved documents. */ }
}

/** Prepare without destroying windows: a later veto leaves both applications alive. */
function prepareWindow(win) {
	const guard = closeGuards.get(win);
	if (!guard || win.isDestroyed()) return Promise.resolve(true);
	if (!guard.ready || guard.pending) { win.show(); win.focus(); return Promise.resolve(false); }
	return new Promise(resolve => {
		const id = randomUUID();
		const finish = allow => {
			clearTimeout(guard.pending?.timer);
			guard.pending = null;
			if (!allow && !win.isDestroyed()) { win.show(); win.focus(); }
			resolve(allow);
		};
		guard.pending = { id, resolve: finish, timer: setTimeout(() => finish(false), 30_000) };
		win.webContents.send("pi-window-before-close", id);
	});
}

function releasePreparedWindows() {
	clearTimeout(quitLeaseTimer);
	for (const win of frozenWindows) if (!win.isDestroyed()) win.setEnabled(true);
	frozenWindows.clear();
}

async function prepareLocalWindows() {
	for (const win of windows) {
		if (!await prepareWindow(win)) { releasePreparedWindows(); return false; }
		if (!win.isDestroyed()) { win.setEnabled(false); frozenWindows.add(win); }
	}
	// A missing commit (including a crashed host) cannot strand an inert editor.
	clearTimeout(quitLeaseTimer);
	quitLeaseTimer = setTimeout(releasePreparedWindows, 40_000);
	return true;
}

async function prepareApplicationQuit() {
	if (quitPending) return quitPending;
	quitPending = (async () => {
		isQuitting = false;
		if (!await prepareLocalWindows()) return false;
		if (companionPeer?.connected && !isWikiCompanion) {
			try {
				if (!await companionPeer.call("prepareQuit")) return false;
				await companionPeer.call("commitQuit");
				const deadline = Date.now() + 5000;
				while (companionPeer.connected && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
				if (companionPeer.connected) return false;
			} catch { mainWindow?.show(); return false; }
		}
		quitApproved = true;
		isQuitting = true;
		return true;
	})();
	try { return await quitPending; } finally {
		quitPending = null;
		if (!quitApproved) {
			releasePreparedWindows();
			if (!isWikiCompanion && companionPeer?.connected) void companionPeer.call("cancelQuit").catch(() => {});
		}
	}
}

// ── 托盘 ──

function createTray() {
	const iconPath = join(ROOT, "web", "dist", "apple-touch-icon.png");
	const icon = existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
	tray = new Tray(icon.isEmpty() ? icon : icon.resize({ width: 16, height: 16 }));
	tray.setToolTip("pi");

	const contextMenu = Menu.buildFromTemplate([
		{
			label: "显示窗口",
			click: () => {
				if (mainWindow) {
					mainWindow.show();
					mainWindow.focus();
				}
			},
		},
		{ type: "separator" },
		{
			label: "关于 pi",
			click: () => {
				dialog.showMessageBox({
					type: "info",
					title: "关于 pi",
					message: `pi v${app.getVersion()}`,
					detail: "Web chat interface for the pi coding agent.",
				});
			},
		},
		{ type: "separator" },
		{
			label: "退出",
			click: () => {
				isQuitting = true;
				app.quit();
			},
		},
	]);

	tray.setContextMenu(contextMenu);

	// 点击托盘图标 → 显示/隐藏窗口
	tray.on("click", () => {
		if (mainWindow) {
			if (mainWindow.isVisible()) {
				mainWindow.hide();
			} else {
				mainWindow.show();
				mainWindow.focus();
			}
		}
	});
}

// ── 菜单 ──

function createAppMenu() {
	const template = [
		{
			label: isWikiCompanion ? "pi 知识库" : "pi",
			submenu: [
				{
					label: "关于 pi",
					click: () => {
						dialog.showMessageBox({
							type: "info",
							title: "关于 pi",
							message: `pi v${app.getVersion()}`,
							detail: "Web chat interface for the pi coding agent.",
						});
					},
				},
				{ type: "separator" },
				{ role: "hide" },
				{ role: "hideOthers" },
				{ role: "unhide" },
				{ type: "separator" },
				{
					label: "退出",
					accelerator: "CmdOrCtrl+Q",
					click: () => {
						isQuitting = true;
						app.quit();
					},
				},
			],
		},
		{
			label: "编辑",
			submenu: [
				{ role: "undo" },
				{ role: "redo" },
				{ type: "separator" },
				{ role: "cut" },
				{ role: "copy" },
				{ role: "paste" },
				{ role: "selectAll" },
			],
		},
		{
			label: "视图",
			submenu: [
				{ role: "reload" },
				{ role: "forceReload" },
				{ role: "toggleDevTools" },
				{ type: "separator" },
				{ role: "resetZoom" },
				{ role: "zoomIn" },
				{ role: "zoomOut" },
				{ type: "separator" },
				{ role: "togglefullscreen" },
			],
		},
		{
			label: "窗口",
			submenu: [{ role: "minimize" }, { role: "close" }],
		},
	];

	// macOS 需要第一个菜单项是应用名
	const menu = Menu.buildFromTemplate(template);
	Menu.setApplicationMenu(menu);
}

// ── 自动更新 ──

function setupAutoUpdater() {
	const appUpdater = createAppUpdater({
		updater: autoUpdater, version: app.getVersion(), supported: !isDev,
		publish: state => {
			if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("pi-app-update-state", state);
		},
		confirmInstall: async () => {
			if (!mainWindow || mainWindow.isDestroyed()) return false;
			const zh = app.getLocale().startsWith("zh");
			const result = await dialog.showMessageBox(mainWindow, {
				type: "question",
				message: zh ? "重启应用并安装更新？请先保存正在编辑的文件。" : "Restart to install the update? Save your open files first.",
				buttons: zh ? ["稍后", "重启并安装"] : ["Later", "Restart and install"], defaultId: 0, cancelId: 0,
			});
			return result.response === 1 && (!(process.platform === "darwin" && app.isPackaged) || await prepareApplicationQuit());
		},
	});
	ipcMain.handle("pi-app-update", (event, action) => {
		const win = windowOf(event);
		if (!win || win.isDestroyed() || event.senderFrame !== win.webContents.mainFrame) throw Error("Forbidden");
		return appUpdater.run(action);
	});
	// Offline startup must not contact the release service. A previously
	// downloaded update can still be installed explicitly.
	if (!isDev && process.env.PI_OFFLINE !== "1") setTimeout(() => void appUpdater.run("check"), 5000);
}

// ── 应用生命周期 ──

// 字体栅格化对齐：macOS(Core Text) 用灰度抗锯齿且不做 hinting；Windows 的
// DirectWrite 默认走 ClearType 次像素抗锯齿 + hinting，同一份 woff2 在两侧的
// 笔画粗细和字宽会有肉眼可见差异。这两条开关让 Skia 在 Windows/Linux 上按与
// macOS 相同的灰度、无 hinting 方式渲染，必须早于 app ready 设置。
if (process.platform !== "darwin") {
	app.commandLine.appendSwitch("disable-lcd-text");
	app.commandLine.appendSwitch("font-render-hinting", "none");
}

app.setAppUserModelId(isWikiCompanion ? "com.youweichen.pi-harness.wiki" : "com.youweichen.pi-harness");

// 确保只有一个实例
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
	app.quit();
} else {
	app.on("second-instance", () => {
		if (isWikiCompanion && wikiWindow) { wikiWindow.restore(); wikiWindow.show(); wikiWindow.focus(); }
		if (mainWindow) {
			if (mainWindow.isMinimized()) mainWindow.restore();
			mainWindow.show();
			mainWindow.focus();
		}
	});
}

app.whenReady().then(async () => {
	if (!gotLock) return;
	if (isWikiCompanion) {
		try {
			app.dock?.setIcon(join(process.resourcesPath, "wiki-icon.png"));
			clientId = randomUUID();
			companionPeer = await reachHost(companionSocket(dataDir), resolve(process.resourcesPath, "../../../../.."), {
				open: async url => { if (!isWikiWindowUrl(url)) throw Error("Invalid Wiki target"); await openWikiAppWindow(url); return true; },
				prepareQuit: prepareLocalWindows,
			cancelQuit: () => { releasePreparedWindows(); return true; },
				commitQuit: () => { quitApproved = true; isQuitting = true; setTimeout(() => app.quit(), 50); return true; },
			});
			const connection = await companionPeer.call("connect");
			serverPort = connection.port; serverToken = connection.token;
			companionPreferences = connection.preferences;
			try {
				const saved = JSON.parse(readFileSync(join(app.getPath("userData"), "wiki-preferences.json"), "utf8"));
				companionPreferences = Object.fromEntries(preferenceKeys.map(key => [key, typeof saved[key] === "string" ? saved[key] : null]));
			} catch { /* First launch inherits the host preferences. */ }
			createAppMenu();
			await openWikiAppWindow(connection.url || `${serverOrigin()}/?wiki-window=1&knowledge-library=1&client=${clientId}`);
			app.on("activate", () => { if (wikiWindow) { if (wikiWindow.isMinimized()) wikiWindow.restore(); wikiWindow.show(); wikiWindow.focus(); } });
		} catch (error) { dialog.showErrorBox("知识库启动失败", error.message); quitApproved = true; app.quit(); }
		return;
	}
	try {
		clientId = desktopClientId(dataDir);
		await startServer();
		watchServerExit();
	} catch (err) {
		dialog.showErrorBox("pi 启动失败", err instanceof Error ? err.message : String(err));
		app.quit();
		return;
	}

	createAppMenu();
	createWindow();
	createTray();
	setupAutoUpdater();
	if (process.platform === "darwin" && app.isPackaged) {
		await serveCompanion(companionSocket(dataDir), {
			connect: async () => {
				const preferences = await mainWindow.webContents.executeJavaScript(`Object.fromEntries(${JSON.stringify(preferenceKeys)}.map(key => [key, localStorage.getItem(key)]))`);
				const url = pendingWikiUrl; pendingWikiUrl = null;
				return { port: serverPort, token: serverToken, url, preferences };
			},
		}, peer => { companionPeer = peer; });
	}

	app.on("activate", () => {
		if (!mainWindow) createWindow();
		if (mainWindow) {
			if (mainWindow.isMinimized()) mainWindow.restore();
			mainWindow.show();
			mainWindow.focus();
		}
	});
});

app.on("window-all-closed", () => {
	// macOS 不退出（dock 图标还在）
	// 其他平台退出
	if (isWikiCompanion || process.platform !== "darwin") {
		isQuitting = true;
		app.quit();
	}
});

app.on("before-quit", event => {
	if (!(process.platform === "darwin" && app.isPackaged)) { isQuitting = true; return; }
	if (quitApproved || !windows.size) { isQuitting = true; return; }
	event.preventDefault();
	void prepareApplicationQuit().then(allow => { if (allow) app.quit(); });
});

app.on("will-quit", () => {
	// 杀 server 子进程
	if (serverProcess) {
		try {
			serverProcess.kill("SIGTERM");
		} catch {
			// 可能已经退出
		}
		serverProcess = null;
	}
	if (tray) {
		tray.destroy();
		tray = null;
	}
});
