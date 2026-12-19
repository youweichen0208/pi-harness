/**
 * 插件能力门控 + 受限工作区文件访问 单测（零依赖、毫秒级）。
 *
 * 强制边界（诚实声明）：Node 的静态 import 无法拦截——强制点在宿主自控 API
 * （registerAgentTool / route / host.fs）；对依赖包的原始 fs/net 调用只能
 * 靠 manifest 声明「知情」。兼容语义：
 *   - manifest 写了 permissions          → 严格模式，按声明族强制执行
 *   - 未写且 apiVersion < 2              → 旧全权模式（放行 + 每激活期警告一次）
 *   - 未写且 apiVersion >= 2             → 默认拒绝（未来语义预演）
 */
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginManager, type PluginHost } from "../../server/plugins.js";

let dir: string;
let mgr: PluginManager;

function makePlugin(id: string, code: string, manifest?: Record<string, unknown>): void {
	const pdir = join(dir, "plugins", id);
	mkdirSync(pdir, { recursive: true });
	writeFileSync(join(pdir, "manifest.json"), JSON.stringify({ name: id, ...(manifest ?? {}) }));
	writeFileSync(join(pdir, "index.mjs"), code);
}

async function activate(id: string, manifest?: Record<string, unknown>): Promise<PluginHost> {
	makePlugin(id, `export default { activate(h) { (globalThis.__hosts ??= {})["${id}"] = h; } };`, manifest);
	await mgr.ensureLoaded();
	const h = (globalThis as unknown as { __hosts: Record<string, PluginHost> }).__hosts[id]!;
	expect(h).toBeTruthy();
	return h;
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "plugin-perm-test-"));
	mgr = new PluginManager(dir, dir);
});

afterEach(() => {
	vi.restoreAllMocks();
	mgr.dispose();
	rmSync(dir, { recursive: true, force: true });
});

describe("严格权限门控（默认拒绝）", () => {
	it("未声明 permissions 的插件默认拒绝 fs 与 http 能力", async () => {
		const h = await activate("legacy-none");
		await expect(h.fs.read("x")).rejects.toThrow(/"fs"/);
		await expect(h.fs.write("x", "y")).rejects.toThrow(/"fs"/);
		await expect(h.fs.list()).rejects.toThrow(/"fs"/);
		let hit = false;
		h.route("GET", "/secret", () => { hit = true; });
		let statusCode = 0;
		const res = {
			headersSent: false,
			status(code: number) { statusCode = code; return this; },
			end() { return this; },
		};
		mgr.handleHttp("legacy-none", "GET", "/secret", {} as never, res as never);
		expect(statusCode).toBe(404);
		expect(hit).toBe(false);
	});

	it("声明 http 的插件异步路由抛错返回 500 且不触发 unhandledRejection", async () => {
		const h = await activate("async-http", { permissions: ["http"] });
		h.route("GET", "/async-boom", async () => {
			await Promise.resolve();
			throw new Error("async route failed");
		});
		let unhandled = false;
		const onUnhandled = () => { unhandled = true; };
		process.once("unhandledRejection", onUnhandled);
		try {
			let statusCode = 0;
			const done = new Promise<void>((resolve) => {
				const res = {
					headersSent: false,
					status(code: number) { statusCode = code; return this; },
					end() { resolve(); return this; },
				};
				mgr.handleHttp("async-http", "GET", "/async-boom", {} as never, res as never);
			});
			await done;
			await new Promise((r) => setTimeout(r, 20));
			expect(statusCode).toBe(500);
			expect(unhandled).toBe(false);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});
});

describe("host.fs 受限文件访问", () => {
	it("读写往返 + 自动补父目录 + list 形状", async () => {
		const h = await activate("fsy", { permissions: ["fs"] });
		await h.fs.write("notes/a.md", "# hi");
		expect(await h.fs.readText("notes/a.md")).toBe("# hi");
		expect(await h.fs.list("notes")).toEqual([{ name: "a.md", type: "file" }]);
	});

	it("越界路径拒绝（../ 与绝对外部路径）", async () => {
		const h = await activate("fsy2", { permissions: ["fs"] });
		await expect(h.fs.read("../evil.txt")).rejects.toThrow(/越界/);
		await expect(h.fs.write("..%2Ftop.txt".replace("%2F", "/"), "x")).rejects.toThrow(/越界/);
		await expect(h.fs.remove("/etc/passwd")).rejects.toThrow();
	});

	it("根随 set_cwd 移动：notifyCwd 后写入落在新项目根", async () => {
		const h = await activate("fsmove", { permissions: ["fs"] });
		const projB = join(dir, "proj-b");
		mkdirSync(projB, { recursive: true });
		mgr.notifyCwd(projB);
		await h.fs.write("from-plugin.txt", "in-b");
		expect(readFileSync(join(projB, "from-plugin.txt"), "utf8")).toBe("in-b");
	});

	it("未声明 fs → 一切调用 rejects（NO_FS_PROMISE 不产生未处理 rejection）", async () => {
		await activate("nofs", { permissions: ["net"] });
		const h = hostOf("nofs");
		await expect(h.fs.read("x")).rejects.toThrow(/"fs"/);
		await expect(h.fs.write("x", "y")).rejects.toThrow(/"fs"/);
		await expect(h.fs.list()).rejects.toThrow(/"fs"/);
	});

	it("禁止删除工作区根目录且阻断符号链接逃逸", async () => {
		const ws = join(dir, "ws");
		const outside = join(dir, "outside");
		mkdirSync(ws, { recursive: true });
		mkdirSync(outside, { recursive: true });
		writeFileSync(join(outside, "secret.txt"), "top-secret");
		mgr.notifyCwd(ws);
		const h = await activate("fs-safe", { permissions: ["fs"] });
		await expect(h.fs.remove("")).rejects.toThrow(/根目录|越界/);
		await expect(h.fs.remove(".")).rejects.toThrow(/根目录|越界/);
		expect(existsSync(ws)).toBe(true);
		if (process.platform !== "win32") {
			symlinkSync(outside, join(ws, "escape-dir"));
			symlinkSync(join(outside, "secret.txt"), join(ws, "escape-file"));
			await expect(h.fs.read("escape-file")).rejects.toThrow(/越界/);
			await expect(h.fs.list("escape-dir")).rejects.toThrow(/越界/);
			await expect(h.fs.write("escape-dir/pwn.txt", "bad")).rejects.toThrow(/越界/);
			await expect(h.fs.write("escape-file", "bad")).rejects.toThrow(/越界/);
			expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("top-secret");
			expect(existsSync(join(outside, "pwn.txt"))).toBe(false);
		}
	});
});

/** 取回已激活插件的宿主对象。 */
function hostOf(id: string): PluginHost {
	return (globalThis as unknown as { __hosts: Record<string, PluginHost> }).__hosts[id]!;
}
