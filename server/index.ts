import { VERSION as piVersion } from "@earendil-works/pi-coding-agent";
import { closeModels, type ChatModelSource } from "./pi/models.js";
import { ConversationIndex } from "./pi/catalog.js";
import { piPath } from "./pi/storage-path.js";
import { PiWorkbench } from "./pi/workbench.js";
import { pruneTelemetryDir } from "./pi/request-telemetry-store.js";
import { ClientStateStore } from "./client-state.js";
import { clientIdleMsFromEnv } from "./client-eviction.js";
import { configureRemoteConnections } from "./remote-context.js";
import { installRemoteRoutes } from "./remote-routes.js";
import { scmOperation } from "./scm-operation.js";
import { scmReview } from "./scm-review.js";
import { installNoteAssets } from "./note-assets.js";
import { installLinkPreview } from "./link-preview.js";
import { installKnowledgeLibraryRoutes } from "./knowledge-library.js";
import { installWikiRoutes } from "./wiki-routes.js";
import { WikiService } from "./wiki-service.js";

/**
 * pi-harness server entry.
 *
 * - Serves the built frontend (web/dist) in production; in dev, Vite serves it
 *   on :5173 and proxies /ws to this server.
 * - Exposes /api/health and a WebSocket endpoint at /ws carrying the chat
 *   protocol defined in protocol.ts.
 *
 * Env:
 *   PORT            HTTP port (default 8787)
 *   PI_WEB_CWD      workspace the agent operates in (default: process.cwd())
 *   PI_WEB_DATA_DIR   workbench state and Pi workbench index
 *   PI_CODING_AGENT_DIR   official Pi agent directory
 *   PI_WEB_PRESERVE_PATH=1   keep the supplied PATH without platform additions
 */
import { createReadStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { createConnection } from "node:net";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { ensureMacosShellPath } from "./shell-path.js";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import express from "express";
import compression from "compression";
import { WebSocket, WebSocketServer } from "ws";
import { PROTOCOL_VERSION } from "./protocol-version.js";
import { appVersion } from "./app-version.js";
import { workspacePath, isRealPathInWorkspace } from "./files-service.js";
import { previewKind } from "./text-sniff.js";
import { startControlServer } from "./control-socket.js";
import { readSqlitePreview } from "./sqlite-preview.js";
import { saveMarkdownImage } from "./markdown-images.js";
import { scheduleUploadCleanup } from "./uploads.js";
import { ensureWindowsBash, windowsBashDir } from "./ensure-bash.js";
import { isValidClientId } from "./client-id.js";
import { securityHeaders } from "./security-headers.js";
import { needsTokenCookie, tokenCookie, tokenMatches } from "./token-auth.js";
import { installNotesRoutes } from "./notes.js";
import { PlaygroundChat } from "./playground-chat.js";
import { installPlaygroundRoutes } from "./playground.js";
import { createOriginPolicy } from "./origin-policy.js";
import { PluginManager, resolvePluginClientFile } from "./plugins.js";

import { ProjectWorkspaceStore } from "./project-workspaces.js";
import { NodeWorkbench } from "./node-workbench.js";
import type { ClientMessage, ServerMessage } from "./protocol.js";

const PORT = Number(process.env.PORT ?? 8787);
const CWD = resolve(process.env.PI_WEB_CWD ?? process.cwd());
const DATA_DIR = piPath(process.env.PI_WEB_DATA_DIR ?? join(homedir(), ".pi-web"));
pruneTelemetryDir(DATA_DIR);
const sharedWiki = new WikiService(join(DATA_DIR, "wiki"));

/** Bind address. Default is loopback ONLY — the service is a local personal
 *  tool and should not be reachable from the network unless explicitly asked
 *  (e.g. PI_WEB_HOST=0.0.0.0 for LAN access / Docker port mapping). */
const HOST = process.env.PI_WEB_HOST ?? "127.0.0.1";
/** Optional strict hostname allowlist (comma-separated) — only used when set.
 *  Origin / Host same-authority matching happens regardless. */
const ALLOW_HOSTS = (process.env.PI_WEB_ALLOW_HOSTS ?? "")
	.split(",")
	.map((s) => s.trim().toLowerCase())
	.filter(Boolean);
/** Optional extra Origins allowed through the same-authority check (comma-
 *  separated, e.g. reverse-proxy setups where the browser origin differs
 *  from the Host the backend sees). */
const ALLOW_ORIGINS = (process.env.PI_WEB_ALLOW_ORIGINS ?? "")
	.split(",")
	.map((s) => s.trim().toLowerCase())
	.filter(Boolean);
/** 可选共享口令（PI_WEB_TOKEN）：设置后所有 HTTP/WS 请求必须携带——
 *  Authorization: Bearer / X-PI-Token 头、?token= 查询参数或 pi_web_token cookie
 *  任一匹配即可；供 0.0.0.0 / 反代等暴露场景兜底，未设置则行为不变。 */
const AUTH_TOKEN = process.env.PI_WEB_TOKEN?.trim() ?? "";
// The token authenticates browsers to this server. Terminals, the agent's bash tool and
// worker processes inherit process.env, so leaving it there would hand the secret to
// anything the agent runs (and into model context via `env`). Nothing re-reads it.
delete process.env.PI_WEB_TOKEN;
// Managed installations can supply a fixed tool search path. Leave it
// untouched and skip installation of additional shell tools in that case.
const preservePath = process.env.PI_WEB_PRESERVE_PATH === "1";
// Windows 轻量 bash 兜底：把 <home>/.pi-web/bin 前置到 PATH（SDK 的 bash 工具经
// findBashOnPath 会找到其中的 bash.exe），并在无 Git Bash 时后台下载 busybox-w32。
// 终端面板的 shell 探测链也已包含该目录（见 terminals.ts resolveShell）。
if (process.platform === "win32" && !preservePath) {
	process.env.PATH = `${windowsBashDir()}${delimiter}${process.env.PATH ?? ""}`;
	if (process.env.PI_OFFLINE !== "1") void ensureWindowsBash();
}

// macOS 从 Dock / Spotlight / launchd 启动时不经过登录 shell，`~/.zprofile` 里的
// `brew shellenv` 不会执行，PATH 只剩 /usr/bin:/bin:/usr/sbin:/sbin。于是桌面版
// 终端里 npm / node / git 全是 command not found。这里追加系统标准目录（不前置、
// 不猜 nvm 等版本管理器），见 shell-path.ts。
if (!preservePath) ensureMacosShellPath();

const app = express();
app.use("/api/wiki", express.json({ limit: "68mb" }));
app.use(express.json({ limit: "10mb" }));
app.use(securityHeaders);

/** 从请求中提取候选 token：头 / 查询参数 / cookie（浏览器导航场景靠 cookie 续命）。 */
function requestTokens(req: { headers: IncomingMessage["headers"]; url?: string }): string[] {
	const out: string[] = [];
	const auth = req.headers.authorization;
	if (typeof auth === "string" && auth.startsWith("Bearer ")) out.push(auth.slice(7).trim());
	const header = req.headers["x-pi-token"];
	if (typeof header === "string") out.push(header.trim());
	try {
		const q = new URL(req.url ?? "/", "http://localhost").searchParams.get("token");
		if (q) out.push(q.trim());
	} catch {
		/* ignore malformed url */
	}
	const cookie = req.headers.cookie;
	if (typeof cookie === "string") {
		for (const part of cookie.split(";")) {
			const [k, ...rest] = part.trim().split("=");
			if (k === "pi_web_token") out.push(rest.join("=").trim());
		}
	}
	return out.filter(Boolean);
}

function tokenOk(req: Parameters<typeof requestTokens>[0]): boolean {
	return tokenMatches(requestTokens(req), AUTH_TOKEN);
}

if (AUTH_TOKEN) {
	// /api/health 保持开放：无敏感信息，容器/监控探针需要它
	app.use((req, res, next) => {
		const authenticated = tokenOk(req);
		if (authenticated || req.path === "/api/health") {
			// 浏览器经 ?token= 首次进入后下发 HttpOnly cookie，后续导航/资源请求免带参数。
			// 只发给已认证的请求：匿名健康检查拿到 cookie 就等于拿到口令。
			if (authenticated && needsTokenCookie(req.headers.cookie, AUTH_TOKEN)) {
				const https = (req.socket as { encrypted?: boolean }).encrypted === true || req.headers["x-forwarded-proto"] === "https";
				res.setHeader("Set-Cookie", tokenCookie(AUTH_TOKEN, https));
			}
			next();
			return;
		}
		res.status(401).send("unauthorized: PI_WEB_TOKEN required (?token=…)");
	});
}

installNoteAssets(app, join(DATA_DIR, "notes", "assets"), originAllowed);
installLinkPreview(app, originAllowed);
installNotesRoutes(app, join(DATA_DIR, "notes"), originAllowed);
// Before the compression middleware below: gzip would buffer the event stream.
const playgrounds = new Map<string, PlaygroundChat>();
const stopPlayground = installPlaygroundRoutes(app, { dataDir: DATA_DIR, allowed: originAllowed });
const knowledgeLibrary = installKnowledgeLibraryRoutes(app, DATA_DIR, originAllowed);
const closeNotebooks = installWikiRoutes(app, () => ({ get: id => clientsById.get(id), quiesceInfo: () => service.quiesceInfo() }), join(DATA_DIR, "wiki"), originAllowed, () => projectWorkspaces.read(), sharedWiki);

app.get("/api/health", (_req, res) => {
	res.json({ ok: true, piVersion, pid: process.pid });
});

app.get("/api/sqlite", async (req, res) => {
	res.setHeader("Cache-Control", "no-store");
	if (!originAllowed(req)) { res.status(403).json({ error: "Forbidden" }); return; }
	const { clientId, cwd, path, requestId, table, offset = "0" } = req.query;
	if (![clientId, cwd, path, requestId, offset].every((value) => typeof value === "string") || (table !== undefined && typeof table !== "string")) {
		res.status(400).json({ error: "Invalid request" }); return;
	}
	const cs = workspaceClient(clientId as string);
	const identity = { requestId, cwd, path };
	if (!cs || cs.switchingWorkspace || cs.cwd !== cwd) { res.status(409).json({ ...identity, error: "Workspace unavailable" }); return; }
	const controller = new AbortController();
	res.once("close", () => controller.abort());
	try {
		const data = await readSqlitePreview({ cwd: cwd as string, path: path as string, table: table as string | undefined, offset: Number(offset) }, controller.signal);
		if (controller.signal.aborted) return;
		if (cs.switchingWorkspace || cs.cwd !== cwd) { res.status(409).json({ ...identity, error: "Workspace changed" }); return; }
		res.json({ ...identity, data });
	} catch (error) {
		if (!controller.signal.aborted) res.status(400).json({ ...identity, error: (error as Error).message });
	}
});

app.post(["/api/scm-operation", "/api/scm-review"], async (req, res) => {
	if (!originAllowed(req) || !req.is("application/json")) { res.status(403).json({ error: "Forbidden" }); return; }
	const { clientId, cwd, conversationId, action, branch } = req.body ?? {};
	if (![clientId, cwd, conversationId, action].every(value => typeof value === "string")) { res.status(400).json({ error: "Invalid request" }); return; }
	const cs = workspaceClient(clientId);
	const admit = () => !!cs && !cs.switchingWorkspace && cs.cwd === cwd && cs.conversationId === conversationId && !service.quiesceInfo().quiesced;
	if (!admit()) { res.status(409).json({ error: "Workspace unavailable" }); return; }
	try {
		if (req.path === "/api/scm-review") {
			const result = await scmReview(cwd, req.body, () => admit() && !res.destroyed && workspaceClient(clientId) === cs);
			res.status(result.error ? 400 : 200).json({ cwd, conversationId, ...result });
		} else {
			const text = await scmOperation(cwd, action, branch, admit);
			res.json({ cwd, conversationId, text });
		}
	}
	catch (error) { res.status(400).json({ cwd, conversationId, error: (error as Error).message }); }
});

app.post("/api/markdown-image", (req, res) => {
	if (!originAllowed(req) || !req.is("application/json")) { res.status(403).json({ error: "Forbidden" }); return; }
	const { clientId, cwd, path, data } = req.body ?? {};
	if (![clientId, cwd, path, data].every((value) => typeof value === "string")) { res.status(400).json({ error: "Invalid request" }); return; }
	const cs = workspaceClient(clientId);
	if (!cs || cs.switchingWorkspace || cs.cwd !== cwd || service.quiesceInfo().quiesced) { res.status(409).json({ error: "Workspace unavailable" }); return; }
	try { res.json({ path: saveMarkdownImage(cwd, path, data) }); }
	catch (error) { res.status(400).json({ error: (error as Error).message }); }
});

/**
 * Stream a workspace file over HTTP.
 *
 * Media preview (no download param): only image/video kinds are served —
 * text goes over the WebSocket, and exe/jar/etc. are never exposed here.
 * express's sendFile handles Range requests, so video seeking works.
 *
 * Download (?download=1): any file kind is served with
 * Content-Disposition: attachment so the browser saves it instead of
 * rendering. Path is validated against the workspace root either way.
 */
app.get(["/api/tool-output", "/api/tool-output-list"], async (req, res) => {
	if (!originAllowed(req)) { res.sendStatus(403); return; }
	const { clientId, conversationId, toolCallId, resultId, outputId } = req.query;
	if (typeof clientId !== "string" || typeof conversationId !== "string" || typeof toolCallId !== "string" || resultId !== undefined && typeof resultId !== "string") { res.sendStatus(400); return; }
	const client = workspaceClient(clientId);
	if (!client || client.conversationId !== conversationId) { res.sendStatus(403); return; }
	try {
		const output = await client.toolOutput(conversationId, toolCallId, resultId);
		if (client.conversationId !== conversationId) { res.sendStatus(409); return; }
		res.setHeader("Cache-Control", "no-store");
		if (req.path.endsWith("-list")) res.json([{ id: "text", name: "tool-output.txt", default: true }]);
		else if (outputId && outputId !== "text") res.sendStatus(404);
		else res.attachment("tool-output.txt").type("text/plain").send(output);
	} catch { res.sendStatus(404); }
});

app.get("/api/job-output", (req, res) => {
	if (!originAllowed(req)) { res.sendStatus(403); return; }
	const { clientId, conversationId, jobId } = req.query;
	if (typeof clientId !== "string" || typeof conversationId !== "string" || typeof jobId !== "string") { res.sendStatus(400); return; }
	const client = workspaceClient(clientId);
	if (!client || client.conversationId !== conversationId) { res.sendStatus(403); return; }
	try {
		const output = client.jobOutput(jobId);
		res.setHeader("Cache-Control", "no-store");
		res.attachment("job-" + jobId + ".log").type("text/plain").send(output);
	} catch { res.sendStatus(404); }
});

app.get("/api/requests", (req, res) => {
	if (!originAllowed(req)) { res.sendStatus(403); return; }
	const { clientId, conversationId, since } = req.query;
	if (typeof clientId !== "string" || typeof conversationId !== "string" || (since !== undefined && (typeof since !== "string" || !/^\d+$/.test(since)))) {
		res.sendStatus(400);
		return;
	}
	const client = workspaceClient(clientId);
	if (!client || client.conversationId !== conversationId) { res.sendStatus(403); return; }
	try {
		const snapshot = client.requestMonitor(conversationId, since !== undefined ? Number(since) : undefined);
		if (client.conversationId !== conversationId) { res.sendStatus(409); return; }
		res.setHeader("Cache-Control", "no-store");
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.json(snapshot);
	} catch { res.sendStatus(404); }
});

app.get("/api/request-export", (req, res) => {
	if (!originAllowed(req)) { res.sendStatus(403); return; }
	const { clientId, conversationId } = req.query;
	if (typeof clientId !== "string" || typeof conversationId !== "string") { res.sendStatus(400); return; }
	const client = workspaceClient(clientId);
	if (!client || client.conversationId !== conversationId) { res.sendStatus(403); return; }
	try {
		const bundle = client.exportRequestMonitor(conversationId);
		if (client.conversationId !== conversationId) { res.sendStatus(409); return; }
		const safeId = conversationId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "session";
		res.setHeader("Cache-Control", "no-store");
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.attachment(`pi-requests-${safeId}.json`).type("application/json").send(JSON.stringify(bundle, null, 2));
	} catch { res.sendStatus(404); }
});

app.get("/api/request-detail", async (req, res) => {
	if (!originAllowed(req)) { res.sendStatus(403); return; }
	const { clientId, conversationId, seq } = req.query;
	if (typeof clientId !== "string" || typeof conversationId !== "string" || typeof seq !== "string" || !/^[1-9]\d*$/.test(seq)) {
		res.sendStatus(400);
		return;
	}
	const client = workspaceClient(clientId);
	if (!client || client.conversationId !== conversationId) { res.sendStatus(403); return; }
	try {
		const detail = await client.requestDetail(conversationId, Number(seq));
		if (client.conversationId !== conversationId) { res.sendStatus(409); return; }
		if (!detail) { res.sendStatus(404); return; }
		res.setHeader("Cache-Control", "no-store");
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.json(detail);
	} catch { res.sendStatus(404); }
});

app.post("/api/requests-clear", (req, res) => {
	if (!originAllowed(req) || !req.is("application/json")) { res.status(403).json({ error: "Forbidden" }); return; }
	const { clientId, conversationId } = req.body ?? {};
	if (typeof clientId !== "string" || typeof conversationId !== "string") { res.status(400).json({ error: "Invalid request" }); return; }
	const cs = workspaceClient(clientId);
	if (!cs || cs.switchingWorkspace || cs.conversationId !== conversationId || service.quiesceInfo().quiesced) {
		res.status(409).json({ error: "Workspace unavailable" });
		return;
	}
	try {
		cs.clearRequestMonitor(conversationId);
		res.setHeader("Cache-Control", "no-store");
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.json({ ok: true });
	} catch { res.status(404).json({ error: "Not found" }); }
});

app.get("/api/session-export", async (req, res) => {
	if (!originAllowed(req)) { res.status(403).end("Forbidden"); return; }
	const { clientId, conversationId, sessionId, token } = req.query;
	if (![clientId, conversationId, sessionId, token].every(value => typeof value === "string")) { res.status(400).end("Invalid request"); return; }
	const cs = service.get(clientId as string);
	const download = cs?.conversationId === conversationId ? cs?.downloads.consume(conversationId as string, sessionId as string, token as string) : undefined;
	if (!cs || cs.conversationId !== conversationId || !download) { res.status(404).end("Export download expired or unavailable"); return; }
	res.attachment(download.name);
	res.setHeader("X-Content-Type-Options", "nosniff");
	res.setHeader("Cache-Control", "no-store");
	const stream = createReadStream(download.path);
	const cleanup = () => { void cs.downloads.finish(download.token); };
	res.once("finish", cleanup);
	res.once("close", cleanup);
	stream.once("error", () => res.destroy());
	req.setTimeout(120_000, () => res.destroy());
	stream.pipe(res);
});

app.get("/api/file", async (req, res) => {
	if (!originAllowed(req)) { res.status(403).end("Forbidden"); return; }
	try {
		const raw = typeof req.query.path === "string" ? req.query.path : "";
		// Resolve against the requesting client's workspace (the opened
		// project), not the server's startup cwd — they can differ when the
		// client switched projects or restored a previous workspace. Fall
		// back to the server cwd for requests without a known client.
		const cid =
			typeof req.query.clientId === "string" ? req.query.clientId : "";
		const cs = cid ? workspaceClient(cid) : undefined;
		// No anonymous fallback to the server cwd: a request must belong to a live client.
		if (!cs) { res.status(403).end("unknown client"); return; }
		if (req.query.cwd && (cs.switchingWorkspace || req.query.cwd !== cs.cwd)) { res.status(409).end("workspace changed"); return; }
		const wp = workspacePath(cs.cwd, raw);
		if (!wp) {
			res.status(400).end("path outside workspace");
			return;
		}
		const abs = wp.abs;
		if (!isRealPathInWorkspace(cs.cwd, abs)) {
			res.status(400).end("path outside workspace");
			return;
		}
		const name = basename(abs);
		const kind = previewKind(name);
		const isDownload = req.query.download === "1";
		if (!isDownload && kind !== "image" && kind !== "video") {
			res.status(400).end("not a previewable media file");
			return;
		}
		const st = await stat(abs);
		if (!st.isFile()) {
			res.status(400).end("not a file");
			return;
		}
		if (isDownload) {
			// res.download sets Content-Disposition: attachment and RFC 5987
			// filename* encoding for non-ASCII names.
			res.download(abs, name);
		} else {
			res.sendFile(abs);
		}
	} catch {
		res.status(404).end("not found");
	}
});

// Production: serve the built frontend from web/dist. Resolve relative to this
// module so it works when installed as a package (global/npx/Docker), not just
// from the repo root. In dev, Vite serves the UI on :5173 and proxies /ws.
const here = dirname(fileURLToPath(import.meta.url)); // <pkg>/dist/server or <pkg>/server
// Resolve the package root robustly: dev runs from <repo>/server (tsx), prod
// from <pkg>/dist/server — the ancestor that actually has package.json wins.
function resolvePkgRoot(): string {
	// PI_WEB_PKG_ROOT: Electron 桌面版打包后，server 子进程从 extraResources 目录
	//（process.resourcesPath）加载 web/dist 和 themes。通过这个 env var 告诉
	// server 去哪里找 pkgRoot，避免 resolvePkgRoot 的候选路径找不到 package.json。
	if (process.env.PI_WEB_PKG_ROOT) return process.env.PI_WEB_PKG_ROOT;
	const candidates = [
		resolve(here, ".."),
		resolve(here, "..", ".."),
		resolve(here, "..", "..", ".."),
	];
	for (const c of candidates) {
		if (existsSync(join(c, "package.json"))) return c;
	}
	return candidates[0];
}
const pkgRoot = resolvePkgRoot();
const APP_VERSION = appVersion(pkgRoot);
// Plugin client bundles: <dataDir>/plugins/<id>/client/* served at
// /plugins/<id>/client/* so the frontend can import() plugin views. Only the
// client/ subtree is exposed — manifest.json and the server-side index.mjs
// (which may hold credentials) never leave the machine. Registered BEFORE the
// SPA catch-all below.
const PLUGINS_DIR = join(DATA_DIR, "plugins");
// 插件 HTTP 路由挂载点：host.route("GET", "/inbox") 实际暴露为
// /plugins-api/<id>/inbox。PI_WEB_TOKEN 鉴权（上方 app.use）自动覆盖；
// 响应已在前面过了 express.json。注意不要在此 catch-all 里消费 body。
app.all(["/plugins-api/:id/*", "/plugins-api/:id"], (req, res) => {
	const rest = String((req.params as unknown as Record<string, string | undefined>)[0] ?? "");
	pluginMgr.handleHttp(String(req.params.id ?? ""), req.method, rest, req, res);
});
app.get("/plugins/:id/client/*", (req, res) => {
	// express 4 的通配参数在运行时落在 params[0]，但类型声明里没有 —— 显式取
	const rest = String((req.params as unknown as Record<string, string | undefined>)[0] ?? "");
	const abs = resolvePluginClientFile(PLUGINS_DIR, req.params.id, rest);
	if (!abs) {
		res.status(404).end("plugin not found");
		return;
	}
	// .mjs 常不在老 mime 表里，手动定 Content-Type 保证 import() 可用
	if (/\.(mjs|js)$/.test(abs)) {
		res.setHeader("Content-Type", "text/javascript; charset=utf-8");
	}
	res.setHeader("Cache-Control", "no-cache"); // 开发期改文件即生效
	res.sendFile(abs, (err) => {
		if (err && !res.headersSent)
			res.status((err as NodeJS.ErrnoException & { statusCode?: number }).statusCode === 404 ? 404 : 500).end("not found");
	});
});
/** Set in the env of the replacement child spawned by a self-update restart. */
const RESTART_CHILD_ENV = "PI_WEB_RESTART_CHILD";
const webDist = join(pkgRoot, "web", "dist");
if (existsSync(webDist)) {
	// gzip/deflate 响应压缩：前端 bundle ~1MB，局域网/反代场景传输量降到 ~1/4；
	// 对 API JSON 同样生效，WS 升级不受影响
	app.use(compression());
	app.use(
		express.static(webDist, {
			// Vite 产物文件名带内容 hash，可永久强缓存——业务发版后 hash 变化自然失效。
			// 其余文件（index.html 及任何未带 hash 的静态文件）必须每次回源校验：
			// 浏览器若沿用旧 index.html，它会继续引用旧 hash 的 JS/CSS，构建了却看不到新版。
			setHeaders(res, filePath) {
				if (/\.html?$/i.test(filePath)) {
					res.setHeader("Cache-Control", "no-store");
				} else if (filePath.includes(`${sep}assets${sep}`)) {
					res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
				} else {
					res.setHeader("Cache-Control", "no-cache");
				}
			},
		}),
	);
	app.get(/^\/(?!api\/|ws).*/, (_req, res) => {
		// The SPA entry point must revalidate on every load, for the same reason:
		// a stale copy pins the browser to the previous build's asset hashes.
		res.setHeader("Cache-Control", "no-store");
		// Callback form: a failed stat here (npm i -g is mid-replacement of the
		// package dir) responds 503 instead of crashing the request pipeline
		// with an unhandled ENOENT stack trace.
		res.sendFile(join(webDist, "index.html"), (err) => {
			if (err && !res.headersSent) {
				res.status(503).send("正在更新 pi-harness，请稍后刷新…");
			}
		});
	});
} else if (process.env[RESTART_CHILD_ENV]) {
	// Auto-restart replacement of a self-update whose npm install did not
	// complete (Windows: locked files / rollback can leave the global package
	// without web/dist). Fail loudly with a repair hint instead of serving a
	// UI-less 404 with no explanation.
	console.error(
		"✖ 更新后的安装不完整（缺少 web/dist/index.html）。\n" +
			"  请手动执行 npm i -g @youweichen/pi-harness@latest 修复后重新启动。",
	);
	process.exit(1);
}

const httpServer = createServer(app);
const wss = new WebSocketServer({
	noServer: true,
	// Per-message deflate: big-session snapshots serialize to multi-MB JSON
	// strings; wire-level compression cuts that several-fold. threshold keeps
	// tiny messages (notices/heartbeats) uncompressed to save CPU.
	perMessageDeflate: { threshold: 16 * 1024 },
});

// ---------------------------------------------------------------------------
// Origin / Host admission for WebSocket upgrades.
//
// Browsers attach an Origin header; non-browser clients (curl, ws scripts)
// usually don't — they're admitted by the network layer / reverse proxy.
// Policy lives in origin-policy.ts: Host allowlist (loopback by default when
// bound to loopback, against DNS rebinding), then same-authority Origin match.
//
// Dev-mode note: the Vite dev server (:5173) proxies /ws to the backend on
// :8788, so their authorities differ — the dev:server script sets
// PI_WEB_ALLOW_ORIGINS=http://localhost:5173,http://127.0.0.1:5173 for that.
// LAN / reverse-proxy setups add their own origin the same way.
// ---------------------------------------------------------------------------

const originPolicy = createOriginPolicy({ bindHost: HOST, allowHosts: ALLOW_HOSTS, allowOrigins: ALLOW_ORIGINS });

function originAllowed(req: IncomingMessage): boolean {
	return originPolicy(req.headers);
}

httpServer.on("upgrade", (req, socket, head) => {
	let pathname = "/";
	try {
		pathname = new URL(req.url ?? "/", "http://localhost").pathname;
	} catch {
		/* fall through to the path check below */
	}
	if (pathname !== "/ws") {
		socket.destroy();
		return;
	}
	if (!originAllowed(req)) {
		// Reject cross-origin browser pages outright. The browser sees a failed
		// WS connect; the page's own reconnect loop then backs off and retries.
		socket.write(
			"HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
		);
		socket.destroy();
		return;
	}
	if (AUTH_TOKEN && !tokenOk(req)) {
		socket.write(
			"HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
		);
		socket.destroy();
		return;
	}
	wss.handleUpgrade(req, socket, head, (ws) => {
		wss.emit("connection", ws, req);
	});
});

// Heartbeat: lets clients detect half-open connections (server killed without
// closing sockets, sleep/wake, network partitions). Idle connections otherwise
// carry no traffic and TCP keepalive defaults are far too slow (~2h).
const heartbeatTimer = setInterval(() => {
	for (const ws of wss.clients) {
		if (ws.readyState === WebSocket.OPEN) {
			ws.send(JSON.stringify({ type: "heartbeat" } satisfies ServerMessage));
		}
	}
}, 10_000);

class QuiesceRejectedError extends Error {}
let quiescedSince: number | undefined;
const service = {
	get: (id: string) => clientsById.get(id),
	quiesceInfo: () => ({ quiesced: quiescedSince !== undefined, quiescedSince }),
	quiesce() { quiescedSince ??= Date.now(); },
	unquiesce() { quiescedSince = undefined; },
	serviceStatus() {
		const clients = [...clientsById.values()];
		return { pid: process.pid, version: APP_VERSION, cwd: CWD, ...this.quiesceInfo(), connectedClients: wss.clients.size, clientSessions: clients.length,
			activeConversations: clients.reduce((n, c) => n + c.activeCount, 0) + nodeWorkbench.activeAgents() + [...playgrounds.values()].filter(chat => chat.busy).length,
			pendingMessages: clients.reduce((n, c) => n + c.queuedCount, 0) };
	},
};

const clientsById = new Map<string, PiWorkbench>();
// Each new window has a fresh client ID. Take a single server-side snapshot of
// its opener's selection, even when several Chat windows are open at once.
const wikiOpeners = new Map<string, { source: ChatModelSource; expires: number }>();
function takeWikiModel(clientId: string) {
	const pending = wikiOpeners.get(clientId);
	wikiOpeners.delete(clientId);
	return pending && pending.expires > Date.now() ? pending.source : undefined;
}
// An evicted workbench owns its sessions until the old RPC processes exit.
// Only reconnects for the same client need to wait for that shutdown.
const closingClients = new Map<string, Promise<void>>();
let shuttingDown = false;
if (existsSync(join(DATA_DIR, "pi", "workbench.sqlite"))) {
	const index = new ConversationIndex(piPath(join(DATA_DIR, "pi"), DATA_DIR));
	try { index.jobs.recover(); index.plans.recover(); } finally { index.close(); }
}
const clientPreferences = new ClientStateStore(join(DATA_DIR, "client-state.json"));
const clientIdleMs = clientIdleMsFromEnv(process.env.PI_WEB_CLIENT_IDLE_MINUTES);
const clientReaper = setInterval(() => {
	const now = Date.now();
	for (const [id, client] of clientsById) {
		if (playgrounds.get(id)?.busy || !client.evictable(now, clientIdleMs)) {
			void client.reapIdle().catch(() => {});
			continue;
		}
		clientsById.delete(id);
		const playground = playgrounds.get(id);
		playgrounds.delete(id);
		const closing = Promise.all([client.close(), playground?.close()]).then(() => {})
			.catch(error => console.error("Pi client shutdown failed:", error.message))
			.finally(() => closingClients.delete(id));
		closingClients.set(id, closing);
	}
}, clientIdleMs > 0 ? Math.min(60_000, Math.max(1000, clientIdleMs)) : 60_000);
clientReaper.unref();
const workspaceClient = (id: string) => clientsById.get(id);

const nodeWorkbench = new NodeWorkbench(DATA_DIR);
configureRemoteConnections(nodeWorkbench);
installRemoteRoutes(app, service, nodeWorkbench, originAllowed);
// The desktop app points this at the CLI's file so both list the same workspaces.
const localWorkspacesFile = join(DATA_DIR, "project-workspaces.json");
const workspacesFile = resolve(process.env.PI_WEB_WORKSPACES_FILE || localWorkspacesFile);
const projectWorkspaces = new ProjectWorkspaceStore(workspacesFile);
if (workspacesFile !== localWorkspacesFile) {
	try { projectWorkspaces.importFrom(localWorkspacesFile); }
	catch (error) { console.warn(`[workspaces] could not merge ${localWorkspacesFile}:`, error); }
}
const workspaceSubscribers = new Set<(message: ServerMessage) => void>();
projectWorkspaces.watch((catalog) => {
	for (const subscriber of workspaceSubscribers) subscriber({ type: "project_workspaces", catalog });
});

// Optional UI plugins (<dataDir>/plugins/<id>/): scanned on every client
// attach so freshly dropped plugins appear without a server restart.
const pluginMgr = new PluginManager(DATA_DIR, CWD);

// ---------------------------------------------------------------------------
// Self-update
// ---------------------------------------------------------------------------
// In-app updates now run `npm i -g @youweichen/pi-harness@latest` in a visible terminal
// tab (frontend-initiated); after it finishes the user restarts via
// `pi-harness server restart`. The PI_WEB_RESTART_CHILD port-wait handshake
// below stays: an externally orchestrated replacement child still needs it.

function scheduleQuit(): boolean {
	const isLaunchd = process.platform === "darwin" && process.ppid === 1;
	const isSystemd = process.platform === "linux" && !!process.env.INVOCATION_ID;
	const inDocker = existsSync("/.dockerenv");
	if (isLaunchd || isSystemd || inDocker) {
		setTimeout(() => {
			console.log("pi-harness:quit — shutting down (supervisor will restart)…");
			if (isSystemd) process.exit(3);
			void shutdown();
		}, 300);
		return true;
	}
	setTimeout(() => {
		console.log("pi-harness:quit — shutting down (restart to reload)…");
		void shutdown();
	}, 300);
	return true;
}


/** 背压相对倍数：socket 未发送积压超过「最近一份 snapshot 大小 × 此倍数」时丢弃
 *  （issue #11 及其评论区的自适应建议）。固定 1MB 阈值在长会话下单份 snapshot 可达
 *  ~10MB——连半份都没发完就丢，前端频繁跳帧；短会话又太迟钝。相对阈值语义稳定在
 *  「缓冲堆了约 N 份快照」，不随会话长短漂移。 */
const SNAPSHOT_BACKPRESSURE_FACTOR = 3;
/** 背压绝对下限：低于此积压永不丢快照（小会话的相对阈值只有几 KB，会被
 *  正常的消息突发误伤，见 send() 内注释）。 */
const SNAPSHOT_BACKPRESSURE_MIN_BYTES = 262_144;
/** 背压丢弃后的延迟重发间隔。 */
const SNAPSHOT_RETRY_MS = 250;

/**
 * Multi-tab serialization sharing: emit() hands the SAME message object to
 * every socket of a client, but each send() used to JSON.stringify it
 * separately — N open tabs serialized the same multi-MB snapshot N times per
 * push. Keyed by object identity (WeakMap): a new snapshot is a new object,
 * so the cache self-invalidates and never grows.
 */
const serializedCache = new WeakMap<ServerMessage, string>();
function serializeShared(msg: ServerMessage): string {
	let s = serializedCache.get(msg);
	if (s === undefined) {
		s = JSON.stringify(msg);
		serializedCache.set(msg, s);
	}
	return s;
}

/** Async handlers are fired with `void`; a rejection there is a bug in one request,
 *  not a reason to exit. Log with the stack so it can still be found. */
process.on("unhandledRejection", (reason) => {
	console.error("[server] unhandled rejection:", reason instanceof Error ? reason.stack ?? reason.message : reason);
});

function reportBadMessage(type: unknown, err: unknown): void {
	console.error(`[ws] handler for "${String(type)}" threw:`, err instanceof Error ? err.stack ?? err.message : err);
}

wss.on("connection", (ws) => {
	// Count attached sockets (the control socket reports REAL sockets, not
	// cached client-session objects).

	let clientId: string | null = null;
	let closed = false;
	let removePluginSender: (() => void) | undefined;
	let phase: "hello" | "blocked" | "attaching" | "attached" = "hello";
	/** 最近一份全量 snapshot 的估算字节数（UTF-16 ×2），供背压相对阈值用（issue #11）。 */
	let lastSnapshotBytes = 0;
	/** Commands received while the session is still being created — replayed after attach. */
	let pending: ClientMessage[] = [];
	/** 背压丢快照后的延迟重发定时器（去重：一次只排一个）。 */
	let snapshotRetryTimer: ReturnType<typeof setTimeout> | null = null;

	// 协议层错误（非法帧/未 masked 帧等）：不注册 handler 会作为 uncaught
	// exception 打崩整个进程（issue #11 附带发现）。记日志并按坏连接关闭。
	ws.on("error", (err) => {
		console.error(`[ws] socket error${clientId ? ` (${clientId})` : ""}:`, err.message);
		try {
			ws.close();
		} catch {
			/* already closing */
		}
	});

	const send = (msg: ServerMessage): void => {
		if (closed || ws.readyState !== WebSocket.OPEN) return;
		// A dropped revision invalidates all following deltas on this socket,
		// including those produced after its kernel buffer has drained. Only a
		// full snapshot can establish a new base.
		if (snapshotRetryTimer && msg.type === "snapshot_delta") return;
		// 发送背压（issue #11）：socket 消费不过来时（前端慢/网络差），堆里会堆积
		// 每份可达 ~10MB 的全量 snapshot 字符串，低内存主机直接 OOM。snapshot 是全量
		// 幂等的且稍后必有更新的一份，可以安全丢弃——在序列化之前丢，连
		// stringify 的分配都省掉。ready/notice/error/tool_delta 等消息必须送达。
		// 阈值相对化（评论区建议）：用「最近一份 snapshot 的字节数 × 倍数」做基准，
		// 首份无基准不丢（首次必达）。wire.length 是 UTF-16 字符数，×2 估算字节。
		// 下限保护（小会话误伤修复）：小会话一份 snapshot 才 ~1KB，相对阈值只有几
		// KB——前面一批 settings_state/slash_commands 的正常突发就能把 bufferedAmount
		// 抬过阈值，把紧随其后的 snapshot_delta 静默丢掉；而丢弃后若无后续事件就
		// 再也没有快照，客户端永远停在旧状态（前端靠 rev 缺口 get_state 自愈，
		// 协议测试则直接卡死）。绝对下限保证小会话永不触发背压。
		if (
			(msg.type === "snapshot" || msg.type === "snapshot_delta") &&
			lastSnapshotBytes > 0 &&
			ws.bufferedAmount > Math.max(SNAPSHOT_BACKPRESSURE_MIN_BYTES, SNAPSHOT_BACKPRESSURE_FACTOR * lastSnapshotBytes)
		) {
			// 真正的慢客户端：丢弃是安全的，但不能「丢完就没了」——安排一次延迟
			// 重发，等缓冲排空后快照最终必达（否则若此后再无事件，客户端将永久
			// 停留在旧快照）。重发仍走 flushSnapshot：缓冲未排空则再次顺延。
			const dropped = clientId ? service.get(clientId)?.timings : undefined;
			if (dropped?.enabled) dropped.count(`snapshot_dropped:${msg.type}`);
			if (!snapshotRetryTimer) {
				snapshotRetryTimer = setTimeout(() => {
					snapshotRetryTimer = null;
					workspaceClient(clientId ?? "")?.flushSnapshot(true);
				}, SNAPSHOT_RETRY_MS);
			}
			return;
		}
		// Send-side sampling. Cold = this socket actually stringified; hit =
		// another tab already did (multi-tab share). Byte scans are detail-only.
		const attached = clientId ? service.get(clientId) : undefined;
		const timings = attached?.timings;
		const sampled = timings?.enabled ? timings : undefined;
		const detailed = timings?.detailed ? timings : undefined;
		const bufferedBefore = sampled ? ws.bufferedAmount : 0;
		const ts = sampled ? performance.now() : 0;
		const cold = sampled ? !serializedCache.has(msg) : false;
		const wire = serializeShared(msg);
		if (sampled && ts) {
			sampled.add(cold ? "ws_serialize_cold" : "ws_serialize_hit", performance.now() - ts);
			sampled.count(cold ? "ws_serialize_cache_miss" : "ws_serialize_cache_hit");
			sampled.count("ws_buffered_amount_total", bufferedBefore);
			sampled.count(`snapshot_kind:${msg.type}`);
		}
		const tb = detailed ? performance.now() : 0;
		const wireBytes = detailed ? Buffer.byteLength(wire, "utf8") : 0;
		if (detailed && tb) {
			detailed.add("ws_byte_length", performance.now() - tb);
			// Uncompressed JSON bytes offered to ws, not compressed network traffic.
			detailed.count("snapshot_wire_bytes", wireBytes);
			detailed.count("uncompressed_json_bytes", wireBytes);
			detailed.addBytes(msg.type, wireBytes);
		}
		if (msg.type === "snapshot") {
			if (snapshotRetryTimer) clearTimeout(snapshotRetryTimer);
			snapshotRetryTimer = null;
			lastSnapshotBytes = wire.length * 2;
		}
		const tsend = sampled ? performance.now() : 0;
		ws.send(wire);
		if (sampled && tsend) {
			sampled.add("ws_send", performance.now() - tsend);
			sampled.count(`snapshot_sent:${msg.type}`);
		}
	};

	// Plugins broadcast to every open socket; unregister on close below. The
	// cid getter lets plugins target THIS socket via host.sendTo(clientId).

	let unsubscribePlayground: (() => void) | undefined;
	let detachNodes: (() => void) | undefined;

	/** One malformed or unexpected message must never take the whole server (and every
	 *  client's running agent) down: report it to this client and keep going. */
	const dispatch = (msg: ClientMessage): void => {
		try {
			dispatchUnsafe(msg);
		} catch (err) {
			reportBadMessage(msg?.type, err);
			send({ type: "notice", level: "error", text: `请求处理失败（${String(msg?.type)}）：${(err as Error).message}` });
		}
	};

	const dispatchUnsafe = (msg: ClientMessage): void => {
		if (!clientId || phase !== "attached") return;
		switch (msg.type) {
			case "prepare_wiki": {
				const opener = clientsById.get(clientId);
				if (!opener || opener.conversationId !== msg.conversationId || !isValidClientId(msg.wikiClientId) || clientsById.has(msg.wikiClientId)) return;
				const source = opener.chatModelSource;
				if (!source) return;
				const now = Date.now();
				for (const [id, entry] of wikiOpeners) if (entry.expires <= now || wikiOpeners.size >= 64) wikiOpeners.delete(id);
				wikiOpeners.set(msg.wikiClientId, { source, expires: now + 30_000 });
				return;
			}
			case "playground_chat": {
				if (service.quiesceInfo().quiesced && !["open", "receipt", "stop"].includes(msg.action)) { send({ type: "playground_chat_error", requestId: msg.requestId, error: "Service paused" }); return; }
				const playground = playgrounds.get(clientId) ?? new PlaygroundChat(DATA_DIR, clientId);
				playgrounds.set(clientId, playground);
				unsubscribePlayground ??= playground.subscribe(send);
				void playground.handle(clientId, msg, send, clientsById.get(clientId)?.chatModelSource);
				return;
			}
			case "node_request":
				if (service.quiesceInfo().quiesced && ["connect", "trust", "credential_test", "xshell_unlock", "agent_start", "agent_prompt", "agent_new", "agent_model"].includes(msg.action)) {
					send({ type: "node_event", event: "failure", requestId: msg.requestId, nodeId: msg.nodeId, conversationId: msg.conversationId, data: { action: msg.action, message: "服务暂停接收新操作。" } });
					return;
				}
				void nodeWorkbench.handle(clientId, msg);
				return;
			case "list_project_workspaces":
				workspaceSubscribers.add(send);
				send({ type: "project_workspaces", catalog: projectWorkspaces.read() });
				return;
			case "project_workspace_action": {
				if (typeof msg.requestId !== "string" || !msg.requestId || msg.requestId.length > 200) throw new Error("Invalid request ID");
				try {
					const result = projectWorkspaces.apply(msg.revision, msg.action);
					workspaceSubscribers.add(send);
					for (const subscriber of workspaceSubscribers) subscriber({ type: "project_workspaces", catalog: result.catalog });
					send({ type: "project_workspace_result", requestId: msg.requestId, ok: true, workspaceId: result.workspaceId });
				} catch (error) {
					try { send({ type: "project_workspaces", catalog: projectWorkspaces.read() }); } catch { /* preserve corrupt catalog for recovery */ }
					send({ type: "project_workspace_result", requestId: msg.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
				}
				return;
			}
			case "plugin_message":
				pluginMgr.handleMessage(msg.pluginId, msg.payload, clientId ?? undefined);
				return;
			case "plugin_settings": {
				const r = pluginMgr.savePluginSettings(msg.pluginId, msg.values ?? {});
				if (r.error) {
					send({ type: "notice", level: "error", text: "插件设置保存失败：" + r.error });
				} else {
					send({ type: "notice", level: "info", text: "插件设置已保存" });
				}
				return;
			}
			case "plugins_reload":
				void pluginMgr.reload().then(() => pluginMgr.pushToAll());
				return;

			}
		void clientsById.get(clientId)?.handle(msg, send);
	};

	ws.on("message", (data) => {
		let msg: ClientMessage;
		try {
			msg = JSON.parse(data.toString()) as ClientMessage;
		} catch {
			return;
		}

		if (!msg || typeof msg !== "object" || typeof msg.type !== "string" || phase === "blocked") return;
		if (msg.type === "hello") {
			if (msg.wikiWindow !== undefined && msg.wikiWindow !== true) { ws.close(4400, "invalid Wiki entry"); return; }
			if (msg.wikiCwd !== undefined && (typeof msg.wikiCwd !== "string" || !msg.wikiCwd.trim())) { ws.close(4400, "invalid Wiki workspace"); return; }
			const wikiWindow = msg.wikiWindow === true || msg.wikiCwd !== undefined;
			if (msg.clientId !== undefined && msg.clientId !== "" && !isValidClientId(msg.clientId)) {
				ws.close(4400, "invalid clientId");
				return;
			}
			const cid = msg.clientId || randomUUID();
			if (clientId && clientId !== cid) { ws.close(4400, "client identity changed"); return; }
			if (phase !== "hello") return;
			// Older pages use ready to display the refresh banner. Keep heartbeats
			// alive, but never register an incompatible socket with any broadcaster.
			send({ type: "ready", clientId: cid, serverVersion: APP_VERSION, protocolVersion: PROTOCOL_VERSION });
			if (msg.protocolVersion !== PROTOCOL_VERSION) {
				phase = "blocked";
				return;
			}
			phase = "attaching";
			clientId = cid;
			const attach = async () => {
				const closing = closingClients.get(cid);
				if (closing) await closing;
				if (closed || shuttingDown || ws.readyState !== WebSocket.OPEN) return;
				let client = clientsById.get(cid);
				if (!client) {
					if (service.quiesceInfo().quiesced) throw new QuiesceRejectedError("service paused");
					let cwd = msg.wikiCwd ?? CWD;
					if (wikiWindow && !msg.wikiCwd) {
						const library = knowledgeLibrary.read();
						if (library.available && library.cwd) cwd = library.cwd;
						else {
							cwd = join(DATA_DIR, "pi", "wiki-welcome");
							mkdirSync(cwd, { recursive: true, mode: 0o700 });
						}
					}
					client = new PiWorkbench(cid, cwd, clientPreferences, () => service.quiesceInfo().quiesced, sharedWiki, wikiWindow, event => pluginMgr.emitToolEvent(event), cwd => pluginMgr.notifyCwd(cwd), (group, path) => projectWorkspaces.read().workspaces.some(w => w.id === group && w.paths.includes(path)), async sessionId => { for (const [otherId, other] of clientsById) if (otherId !== cid) await other.releaseDisconnectedChat(sessionId); }, async workspace => { for (const [otherId, other] of clientsById) if (otherId !== cid) await other.reclaimIdleWiki(workspace); }, wikiWindow ? takeWikiModel(cid) : undefined);
					client.onSharedModelsSaved = () => {
						nodeWorkbench.refreshModels();
						for (const [id, other] of clientsById) if (id !== cid) other.modelsChanged();
					};
					clientsById.set(cid, client);
				}
				if (client.wikiWindow !== wikiWindow) throw Error("Client entry type mismatch");
				removePluginSender = pluginMgr.addSender(send, () => clientId);
				client.attach(send);
				void client.initialize().catch(error => send({ type: "notice", level: "error", text: (error as Error).message }));
				return client;
			};
			void attach()
				.then((cs) => {
					if (!cs || closed) return;
					detachNodes?.();
					detachNodes = nodeWorkbench.attach(cid, send);
					phase = "attached";
					cs.flushSnapshot();
					// Plugin catalog: re-scan + activate new dirs on every attach so
					// freshly dropped plugins show up without a server restart.
					pluginMgr
						.ensureLoaded()
						.then((plugins) => {
							send({ type: "plugins", plugins, epoch: pluginMgr.epoch });
							// 让各插件向新接入的客户端推送自身初始状态（onAttach 钩子）——
							// 插件不要依赖客户端挂载后自己拉（见 plugins.ts onAttach 注释）。
							pluginMgr.notifyAttach(cid);
							// 插件命令可能在本客户端 attach 过程中才注册（首载竞态）——
							// 重推一次目录，保证选择器完整。

						})
						.catch(() => {});
					// Replay anything that arrived while the session was starting.
					const queued = pending;
					pending = [];
					for (const m of queued) dispatch(m);
				})
				.catch((err: unknown) => {
					// Admission refused (quiesce): close the socket so the browser
					// reconnect loop keeps retrying until admission reopens. Do NOT
					// leave a half-alive connection that can only show an error.
					if (err instanceof QuiesceRejectedError) {
						closed = true;
						if (ws.readyState === WebSocket.OPEN) {
							ws.close(4403, "quiesced");
						}
						return;
					}
					// Real init failure (bad agent dir etc.) — keep the connection
					// open so the user can see the error and fix it.
					send({
						type: "notice",
						level: "error",
						text: `会话初始化失败：${(err as Error).message}`,
					});
				});
			return;
		}

		if (phase === "attached") dispatch(msg);
		else if (phase === "attaching" && pending.length < 128) pending.push(msg);
	});

	ws.on("close", () => {


		closed = true;
		pending = [];
		removePluginSender?.();
		workspaceSubscribers.delete(send);
		detachNodes?.();
		unsubscribePlayground?.();
		if (snapshotRetryTimer) {
			clearTimeout(snapshotRetryTimer);
			snapshotRetryTimer = null;
		}
		if (clientId) clientsById.get(clientId)?.detach(send);
	});
});

// When spawned by the old process as an auto-restart replacement, wait for
// the old instance to release the port before binding (it exits right after
// spawning us). Probe by attempting a connection: refused = free.
if (process.env[RESTART_CHILD_ENV] === "1") {
	const deadline = Date.now() + 20_000;
	const portFree = () =>
		new Promise<boolean>((resolve) => {
			const sock = createConnection({ port: PORT, host: "127.0.0.1" });
			sock.once("connect", () => {
				sock.destroy();
				resolve(false); // busy — old instance still up
			});
			sock.once("error", () => resolve(true)); // refused → free
			sock.setTimeout(500, () => {
				sock.destroy();
				resolve(false);
			});
		});
	while (Date.now() < deadline) {
		if (await portFree()) break;
		await new Promise((r) => setTimeout(r, 300));
	}
}

httpServer.listen(PORT, HOST, () => {
	console.log("");
	console.log("  ⚡ pi-harness — Pi workbench");
	console.log(`    http://localhost:${PORT}`);
	console.log(`    workspace   : ${CWD}`);
	console.log(`    session index : ${join(DATA_DIR, "pi")}`);
	console.log(`    Pi runtime : v${piVersion}`);
	// 泄漏排查：被 PI_WEB_PKG_ROOT 重定向时，这里一眼就能看出伺服的是哪份前端。
	console.log(`    web dist    : ${webDist}${existsSync(webDist) ? "" : " (missing)"}`);
	console.log(`    bind        : ${HOST}:${PORT}`);
	console.log("");
});

// 上传文件保留期清理：启动扫一次 + 每 6 小时一次（best-effort，见 uploads.ts）
scheduleUploadCleanup();

// Local control socket (status / quiesce / unquiesce) — same data dir the
// CLI uses, so `pi-harness server status|quiesce|unquiesce` just works.
const stopControl = startControlServer({ service, dataDir: DATA_DIR, port: PORT });

async function shutdown(): Promise<void> {
	if (shuttingDown) return;
	shuttingDown = true;
	console.log("\nshutting down…");
	clearInterval(heartbeatTimer);
	clearInterval(clientReaper);
	stopControl();
	await closeNotebooks();

	await Promise.allSettled([...playgrounds.values()].map(chat => chat.close()));
	await stopPlayground();
	await nodeWorkbench.dispose();
	pluginMgr.dispose();

	// Optional timing dump (PI_SNAPSHOT_TIMINGS_OUT): written here because
	// process.on("exit") cannot await the async teardown and disposeAll() would
	// have dropped the client sessions this data belongs to.
	const timingsOut = process.env.PI_SNAPSHOT_TIMINGS_OUT;
	if (timingsOut) {
		try {
			writeFileSync(timingsOut, JSON.stringify({ clients: Object.fromEntries([...clientsById].map(([id, client]) => [id, client.timings.report()])) }));
		} catch (err) {
			console.error("[server] failed to write snapshot timings:", err instanceof Error ? err.message : err);
		}
	}

	await Promise.allSettled([...closingClients.values(), ...[...clientsById.values()].map(client => client.close())]);
	await closeModels();
	wss.close();
	httpServer.close();
	process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
