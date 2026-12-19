import { PROTOCOL_VERSION } from "../dist/server/protocol-version.js";
/**
 * 插件 HTTP 路由协议测试（零 token、自包含）。
 *
 * host.route("GET"/"POST", path, handler) 实际暴露为 /plugins-api/<id><path>：
 * 覆盖 GET/POST 命中、未知插件 404、未注册路径 404、handler 抛错 500、
 * 注销后路由消失。
 *
 * 运行：先 npm run build:server，再 node tests/plugin-http-test.mjs
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/pi-profile.mjs";


let proc = null;
const dataDir = mkdtempSync(join(tmpdir(), "pi-web-http-plugin-"));

const plugDir = join(dataDir, "plugins", "api");
mkdirSync(plugDir, { recursive: true });
writeFileSync(join(plugDir, "manifest.json"), JSON.stringify({ name: "api", version: "0.1.0", permissions: ["http"] }));
writeFileSync(
	join(plugDir, "index.mjs"),
	`export default {
	activate(host) {
		host.route("GET", "/ping", (req, res) => {
			res.type("application/json").send({ pong: true, q: req.query?.echo ?? "" });
		});
		host.route("POST", "/submit", (req, res) => {
			res.json({ got: req.body ?? null });
		});
		const off = host.route("GET", "/gone", (_req, res) => res.send("bye"));
		off(); // 注册即注销 → 应 404
		host.route("GET", "/boom", () => { throw new Error("炸了"); });
		host.route("GET", "/async-boom", async () => { await Promise.resolve(); throw new Error("异步炸了"); });
	},
};`,
);

// 未声明 http 权限的插件注册路由应被默认拒绝（返回 404）
const deniedDir = join(dataDir, "plugins", "no-http");
mkdirSync(deniedDir, { recursive: true });
writeFileSync(join(deniedDir, "manifest.json"), JSON.stringify({ name: "no-http", version: "0.1.0" }));
writeFileSync(
	join(deniedDir, "index.mjs"),
	`export default { activate(host) { host.route("GET", "/secret", (_req, res) => res.send("nope")); } };`,
);

function fail(msg) {
	console.error(`✗ ${msg}`);
	process.exitCode = 1;
}

async function connectWs() {
	return new Promise((resolve2, reject) => {
		const sock = new WebSocket(`ws://127.0.0.1:${proc.port}/ws`);
		const timer = setTimeout(() => reject(new Error("ws connect timeout")), 15_000);
		sock.on("open", () => sock.send(JSON.stringify({ type: "hello", protocolVersion: PROTOCOL_VERSION, clientId: "http-test" })));
		sock.on("message", (raw) => {
			if (JSON.parse(raw.toString()).type === "ready") {
				clearTimeout(timer);
				resolve2(sock);
			}
		});
		sock.on("error", (err) => {
			clearTimeout(timer);
			reject(err);
		});
	});
}

try {
	proc = await startIsolatedHarness({ env: { ...profileEnv(dataDir), PI_WEB_TOKEN: "", PI_WEB_CWD: dataDir } });
	const BASE = "http://127.0.0.1:" + proc.port;

	// WS attach 触发插件激活（路由随之挂载）
	const sock = await connectWs();
	await new Promise((r) => setTimeout(r, 800));

	// -- GET 命中 + query ------------------------------------------------------
	let r = await fetch(`${BASE}/plugins-api/api/ping?echo=hi`);
	if (r.status !== 200 || (await r.json()).pong !== true) fail(`GET /ping 异常：${r.status}`);
	else console.log('✓ GET /plugins-api/api/ping → {"pong":true}');

	// -- POST + express.json body ---------------------------------------------
	r = await fetch(`${BASE}/plugins-api/api/submit`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ x: 42 }),
	});
	if (r.status !== 200 || (await r.json()).got?.x !== 42) fail(`POST /submit 异常：${r.status}`);
	else console.log("✓ POST body 解析并透传 handler");

	// -- 未注册路径 404 / 注销后的路由 404 --------------------------------------
	r = await fetch(`${BASE}/plugins-api/api/nope`);
	if (r.status !== 404) fail(`未注册路径应 404，实际 ${r.status}`);
	r = await fetch(`${BASE}/plugins-api/api/gone`);
	if (r.status !== 404) fail(`注销后的路由应 404，实际 ${r.status}`);
	console.log("✓ 未注册/已注销路由 → 404");

	// -- 未知插件 404 / handler 抛错 500 ----------------------------------------
	r = await fetch(`${BASE}/plugins-api/nosuch/ping`);
	if (r.status !== 404) fail(`未知插件应 404，实际 ${r.status}`);
	r = await fetch(`${BASE}/plugins-api/api/boom`);
	if (r.status !== 500) fail(`handler 抛错应 500，实际 ${r.status}`);
	r = await fetch(`${BASE}/plugins-api/api/async-boom`);
	if (r.status !== 500) fail(`async handler 抛错应 500，实际 ${r.status}`);
	r = await fetch(`${BASE}/plugins-api/no-http/secret`);
	if (r.status !== 404) fail(`未声明 http 权限的插件路由应 404，实际 ${r.status}`);
	console.log("✓ 未知插件 → 404；同步/异步 handler 抛错 → 500；未声明 http 权限 → 404");

	sock.close();
} catch (err) {
	fail(err?.stack ?? String(err));
} finally {
	await proc?.stop();
	rmSync(dataDir, { recursive: true, force: true, maxRetries: 10 });
}
if (!process.exitCode) console.log("\nall ok");
