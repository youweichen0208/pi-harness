import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, readdirSync, rmSync } from "node:fs";
import { get } from "node:http";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { profileEnv } from "../../../tests/lib/pi-profile.mjs";
import { startIsolatedHarness } from "../../../tests/lib/isolated-server.mjs";
import { testEnv } from "../../../tests/lib/test-env.mjs";
import { createMux } from "../container/mux.mjs";
import { root, defaultImage, localBuild } from "./build.mjs";

const exec = promisify(execFile);
const cli = "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js";
const dockerEnv = () => testEnv({ DOCKER_CLI_HINTS: "false" });
const dockerCommand = args => exec("docker", args, { env: dockerEnv(), timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
export function sandboxArgs({ cpus = 2, memory = "2g", pids = 256, tmp = "1g" } = {}) {
	if (!(cpus > 0 && Number.isFinite(cpus)) || !Number.isSafeInteger(pids) || pids <= 0 || ![memory, tmp].every(x => /^[1-9]\d*[kmg]$/.test(x))) throw Error("Invalid container quota");
	return ["--network", "none", "--init", "--cap-drop", "ALL", "--security-opt=no-new-privileges", "--read-only",
		"--cpus", String(cpus), "--memory", memory, "--memory-swap", memory, "--pids-limit", String(pids),
		"--tmpfs", "/tmp:rw,nosuid,nodev,mode=1777,size=" + tmp, "--log-driver", "none"];
}
export function bindMount(src, dst, readonly = false) {
	if (src.includes(",") || src.includes("\n")) throw Error("Unsupported bind mount path");
	return ["--mount", "type=bind,src=" + realpathSync(src) + ",dst=" + dst + (readonly ? ",readonly" : "")];
}
export async function endChild(child, ms = 15000) {
	if (!child || child.exitCode !== null || child.signalCode !== null) return;
	const ended = once(child, "close");
	const timer = setTimeout(() => child.kill("SIGKILL"), ms);
	child.stdin?.end();
	try { await ended; } finally { clearTimeout(timer); }
}

function handshake(child, socketPath) {
	return new Promise((resolve, reject) => {
		const timeout = setTimeout(() => reject(Error("Container bridge timeout")), 35000);
		const ready = msg => {
			clearTimeout(timeout);
			if (!(msg?.port >= 8900 && msg.port <= 65535)) return reject(Error("Invalid container port"));
			resolve(msg.port);
		};
		let diagnostics = "";
		child.stderr.on("data", b => { diagnostics = (diagnostics + b).slice(-2000); });
		child.once("close", () => { clearTimeout(timeout); reject(Error("Container bridge stopped " + diagnostics)); });
		child.once("error", reject);
		if (socketPath) createMux(child.stdout, child.stdin, () => createConnection(socketPath), ready);
		else createInterface({ input: child.stdout }).once("line", line => {
			try { ready(JSON.parse(line)); } catch (e) { reject(e); }
		});
	});
}
function controlSocket(guest, port, path) {
	const clients = new Set();
	const server = createServer(client => {
		const child = guest(["node", "container/bridge.mjs", "control", String(port)]);
		clients.add(client);
		client.on("error", () => client.destroy());
		client.on("close", () => { clients.delete(client); child.stdin.end(); });
		child.once("error", () => client.destroy());
		child.once("close", () => client.destroy());
		child.stderr.resume();
		client.pipe(child.stdin);
		child.stdout.pipe(client);
	});
	server.listen(path);
	return { ready: once(server, "listening"), close() { for (const c of clients) c.destroy(); server.close(); } };
}
const initProfile = `const fs=require("node:fs");
let raw="";
process.stdin.on("data", b=>raw+=b).on("end", ()=>{
	const {agent,data,mirror,sessions,models,settings}=JSON.parse(raw);
	for (const d of [agent,data,mirror,sessions]) fs.mkdirSync(d,{recursive:true,mode:0o700});
	for(const [f,value] of [[agent+"/models.json",models],[agent+"/settings.json",settings],
		[data+"/document-extensions.json",{desktopDefaultEnabled:false,browserGlobalEnabled:false}]])
		fs.writeFileSync(f,JSON.stringify(value),{mode:0o600,flag:"wx"});
	fs.writeFileSync(mirror+"/events.jsonl","");
});`;
async function readControl({ socketPath, port }, path) {
	return new Promise((resolve, reject) => {
		get({ host: "127.0.0.1", socketPath, port, path, headers: { Host: "127.0.0.1:" + port },
			agent: false, signal: AbortSignal.timeout(12000) }, res => {
			const bytes = [];
			res.on("error", reject);
			res.on("data", b => bytes.push(b));
			res.on("end", () => resolve(res.statusCode === 200 ? Buffer.concat(bytes) : JSON.stringify({ httpStatus: res.statusCode })));
		}).on("error", reject);
	});
}

/** One isolated HOME + agentDir + lease for the entire natural track. */
export async function startTarget({
	docker, cwd, relay, arm, model, thinkingLevel = "high", contextWindow = 262144,
	reserveTokens = 16384, keepRecentTokens = 20000, maxTokens = 32768, product = false,
	image = product ? "pi-bench:product-v95" : defaultImage, quota, deps, childIsolation, name = "pi-wave-" + randomUUID(),
}) {
	if (!["N", "C"].includes(arm)) throw Error("Workflow arms require the frozen v94 benchmark");
	if (docker && !relay.socketPath) throw Error("Container requires a dedicated relay socket");
	if (!docker && !relay.baseUrl) throw Error("Missing fixture relay URL");
	if (!/^[a-zA-Z0-9_.:/@-]+$/.test(image) || image.startsWith("-") || !/^pi-wave-[\w-]+$/.test(name)) throw Error("Invalid Docker target");
	if (![reserveTokens, keepRecentTokens, contextWindow, maxTokens].every(n => Number.isSafeInteger(n) && n > 0)
		|| reserveTokens + keepRecentTokens >= contextWindow) throw Error("Invalid model context limits");
	const temp = realpathSync(mkdtempSync(join(tmpdir(), "pi-w-")));
	const dir = docker ? "/tmp/bench" : temp;
	const work = docker ? "/work" : cwd, home = dir + "/home", data = dir + "/data", mirror = dir + "/archive";
	const agent = home + "/.pi/agent", sessions = dir + "/sessions";
	const settings = {
		defaultProvider: "eval", defaultModel: model, defaultThinkingLevel: thinkingLevel, cacheWarming: "off",
		compaction: { enabled: true, reserveTokens, keepRecentTokens }, retry: { enabled: true, maxRetries: 2 },
	};
	const profile = {
		PI_WEB_CWD: work, PI_WEB_DATA_DIR: data, HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: agent,
		PI_TELEMETRY_ARCHIVE_DIR: mirror, PI_BENCH_ARM: arm, ...(childIsolation && { PI_BENCH_ISOLATION: childIsolation }),
	};
	const guest = (args, path = "/opt/pi") => {
		const child = spawn("docker", ["exec", "-i", "-w", path, name, ...args], { env: dockerEnv(), stdio: "pipe" });
		child.stdin.on("error", () => {});
		return child;
	};
	const command = args => dockerCommand(["exec", "-w", work, name, ...args]);
	let env, bridge, server, control, local, build, created = false, closed = false;
	const close = async () => {
		if (closed) return;
		closed = true;
		try {
			control?.close();
			await local?.stop();
			await endChild(server, 48000);
			await endChild(bridge);
		} finally {
			if (created) await dockerCommand(["rm", "-f", name]);
			if (build) rmSync(build.dir, { recursive: true, force: true });
			rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
		}
	};
	const saveFile = async (src, dst) => {
		if (!resolve(src).startsWith(dir + "/") || resolve(src) !== src || !/\.(jsonl|json|txt|log)$/.test(src)) throw Error("Unexpected profile file");
		mkdirSync(dirname(dst), { recursive: true });
		if (docker) {
			const { stdout } = await exec("docker", ["exec", name, "node", "-e",
				"const fs=require('fs'), p=process.argv[1];if(fs.existsSync(p)&&fs.realpathSync(p)===p&&fs.statSync(p).isFile())fs.createReadStream(p).pipe(process.stdout)", src],
			{ encoding: "buffer", maxBuffer: 512 * 1024 * 1024, env: dockerEnv(), timeout: 60000 });
			if (!stdout.length) return false;
			const { writeFile } = await import("node:fs/promises");
			await writeFile(dst, stdout);
		} else {
			if (!lstatSync(src, { throwIfNoEntry: false })?.isFile() || realpathSync(src) !== src) return false;
			copyFileSync(src, dst);
		}
		return true;
	};
	async function archive(out) {
		for (const [from, to] of [[mirror, "mirror"], [data + "/pi/telemetry", "telemetry"], [data + "/pi/subagents", "subagents"], [data + "/pi/jobs", "jobs"]]) {
			let files;
			if (docker) files = JSON.parse((await command(["node", "/opt/pi/container/archive.mjs", from])).stdout);
			else if (lstatSync(from, { throwIfNoEntry: false })?.isDirectory()) {
				files = [];
				function scan(path) {
					for (const f of readdirSync(path, { withFileTypes: true })) {
						if (f.isDirectory() && f.name !== "worktrees") scan(join(path, f.name));
						else if (f.isFile() && /\.(jsonl|json|txt|log)$/.test(f.name)) files.push(relative(from, join(path, f.name)));
					}
				}
				scan(from);
			}
			for (const f of files ?? []) {
				if (typeof f !== "string" || resolve(from, f) !== from + "/" + f || f.split("/").includes("worktrees")) throw Error("Unsafe evidence path");
				await saveFile(join(from, f), join(out, to, f));
			}
		}
	}
	try {
		let baseUrl = relay.baseUrl;
		if (docker) {
			const direct = process.platform === "linux" && process.getuid() !== 0;
			const user = process.getuid() ? process.getuid() + ":" + process.getgid() : "1000:1000";
			const flags = Object.entries(profile).flatMap(([key, value]) => ["-e", key + "=" + value]);
			await dockerCommand(["run", "-d", "--pull=never", "--name", name, "--user", user, ...sandboxArgs(quota),
				...bindMount(cwd, work), ...(direct ? bindMount(relay.socketPath, "/run/model.sock", true) : []),
				...flags, ...(deps ?? []), image]);
			created = true;
			bridge = guest(["node", "container/bridge.mjs", direct ? "socket" : "stdio", "/run/model.sock"]);
			const port = await handshake(bridge, direct ? undefined : relay.socketPath);
			baseUrl = "http://127.0.0.1:" + port;
		}
		const models = { providers: { eval: { api: "anthropic-messages", apiKey: relay.leaseToken, baseUrl,
			models: [{ id: model, name: model, reasoning: true, input: ["text", "image"], contextWindow, maxTokens }] } } };
		if (docker) {
			const setup = guest(["node", "-e", initProfile]);
			const result = once(setup, "close");
			setup.stdin.end(JSON.stringify({ agent, data, mirror, sessions, models, settings }));
			if ((await result)[0] !== 0) throw Error("Could not prepare isolated Pi profile");
		} else {
			env = testEnv({ ...profileEnv(data, { home, models, settings }), ...profile });
			for (const path of [sessions, mirror]) mkdirSync(path, { recursive: true });
		}
		return {
			model, thinkingLevel, arm, saveFile, archive, close, command, docker, work, mirror, name,
			spawnCli() {
				const args = ["--mode", "rpc", "--provider", "eval", "--model", model, "--thinking", thinkingLevel,
					"--session-dir", sessions, "--no-context-files", "--no-skills"];
				if (docker) return guest(["node", "-e", "require('child_process').spawn(process.execPath,process.argv.slice(1),{stdio:'inherit'}).on('exit',c=>process.exit(c??1))", "/opt/pi/" + cli, ...args], work);
				return spawn(process.execPath, [join(root, cli), ...args], { env, cwd, stdio: "pipe" });
			},
			async startHarness() {
				let port, socketPath;
				if (docker) {
					server = guest(["node", "container/harness.mjs"]);
					port = await handshake(server);
					socketPath = join(temp, "ws.sock");
					control = controlSocket(guest, port, socketPath);
					await control.ready;
				} else {
					if (!product) build = localBuild();
					local = await startIsolatedHarness({ env, args: [build?.entry ?? join(root, "dist/server/index.js")] });
					port = local.port;
				}
				return { port, socketPath, read: path => readControl({ port, socketPath }, path) };
			},
			watch(onEvent) {
				const path = join(mirror, "events.jsonl");
				if (product) return () => {};
				const tail = docker ? guest(["tail", "-s", "0.02", "-n", "+1", "-F", path])
					: spawn("tail", ["-n", "+1", "-F", path], { env, stdio: "pipe" });
				tail.stderr.resume();
				createInterface({ input: tail.stdout }).on("line", line => {
					try { onEvent(JSON.parse(line)); } catch (error) { onEvent({ type: "archive_error", error: error.message }); }
				});
				return () => tail.kill();
			},
		};
	} catch (error) { await close(); throw error; }
}
