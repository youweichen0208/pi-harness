/** Built-in SSH node workbench. All remote operations are scoped by node and client. */
import { XshellCredentials, NodeCredentialError } from "./xshell-credentials.js";
import { readdir } from "node:fs/promises";
import { nodeCommand } from "./node-command.js";
import { NodeTerminalOutput } from "./node-terminal-output.js";
import { NodeTerminalInput } from "./node-terminal-input.js";
import { stripVTControlCharacters } from "node:util";
import { StringDecoder } from "node:string_decoder";
import { NodeAgent } from "./node-agent.js";
import { execFile } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import ssh2, { Client, type ClientChannel, type SFTPWrapper } from "ssh2";

import { PluginSecrets } from "./plugin-facilities.js";
import { scanSource, detectSources, sourcePath,  } from "./node-sources.js";
import type { NodeSource, NodeProfile,   ClientMessage, ServerMessage } from "./protocol.js";

type Request = Extract<ClientMessage, { type: "node_request" }>;
type Sink = (msg: ServerMessage) => void;
type Node = NodeProfile;
function unsupportedOptions(node: Node): string[] {
	return (node.unsupported ?? []).filter(reason => {
		if (reason === "username") return false;
		if (reason === "key") return (node.localAuth ?? node.auth) === "key" && !node.localKeyPath;
		if (reason === "authentication" || reason === "authentication-profile") return !node.localAuth;
		return true;
	});
}
type Terminal = { id: string; conversationId: string; stream: ClientChannel; busy: boolean; buffer: string; promptMarker: string; promptReady: boolean; welcome: string; initializing: boolean; initScript: string; scan: string; input: NodeTerminalInput; manualTyped: boolean; altScreen: boolean; cancelledCapture?: NodeTerminalOutput; pending?: { marker: string; capture: NodeTerminalOutput; resolve: (value: { output: string; code: number }) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } };
type Connection = { client: Client; nodeId: string; clientId: string; terminals: Map<string, Terminal>; agent?: NodeAgent; agentStarting?: boolean; selectedTerminalId?: string; sftp?: SFTPWrapper; ready: boolean; startedAt: number; connectedAt?: number };

const MAX_OUTPUT = 64 * 1024;
const MAX_FILE = 512 * 1024;
/** Append the invisible prompt marker to PS1 for Bash/Zsh/POSIX sh. The leading
 * space keeps the setup out of shell history. */
const promptSetup = (encoded: string) => ` __pi_prompt=$(printf '${encoded}'); if [ -n "\${BASH_VERSION-}" ]; then PS1="\${PS1}\\[\${__pi_prompt}\\]"; elif [ -n "\${ZSH_VERSION-}" ]; then PS1="\${PS1}%{\${__pi_prompt}%}"; else PS1="\${PS1}\${__pi_prompt}"; fi`;
const identity = (clientId: string, nodeId: string) => JSON.stringify([clientId, nodeId]);
const fail = (message: string): never => { throw new Error(message); };
const field = (value: unknown, name: string, max = 256): string => {
	if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`${name} 无效`);
	return value.trim();
};
const safePath = (value: unknown): string => {
	const path = field(value, "路径", 4096);
	if (!path.startsWith("/") || path.includes("\0")) throw new Error("需要远端绝对路径");
	return path;
};
/** Stop waiting for read-only SSH setup/metadata without closing the shared SFTP channel. */
function waitNodeIO<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return task;
	return new Promise((resolve, reject) => {
		const abort = () => reject(new Error("SSH operation aborted"));
		if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
		task.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
	});
}
const tail = (value: string) => value.length > MAX_OUTPUT ? `[输出已截断]\n${value.slice(-MAX_OUTPUT)}` : value;

export class NodeWorkbench {
	private readonly file: string;
	private readonly secrets: PluginSecrets;
	private nodes: Node[] = [];
	private sources: NodeSource[] = [];
	private syncing = new Set<string>();
	private discovering?: Promise<Awaited<ReturnType<typeof detectSources>>>;
	private timer: ReturnType<typeof setInterval>;
	private disposed = false;
	private pendingConnections = new Map<string, symbol>();
	private authStates = new Map<string, Node["authStatus"]>();
	private transientSecrets = new Map<string, string>();
	private observedKeys = new Map<string, string>();

	private readonly sinks = new Map<string, Set<Sink>>();
	private readonly connections = new Map<string, Connection>();

	constructor(private readonly dataDir: string, private readonly xshellCredentials = new XshellCredentials(), private readonly discoverSources = detectSources) {
		this.file = join(dataDir, "nodes.json");
		this.secrets = new PluginSecrets(dataDir, join(dataDir, "node-workbench"));
		try { const saved = JSON.parse(readFileSync(this.file, "utf8")); this.nodes = saved.nodes ?? []; this.sources = saved.sources ?? []; } catch { this.nodes = []; }
		this.nodes = this.nodes.filter((node) => node && /^[0-9a-f-]{36}$/i.test(node.id) && typeof node.host === "string");
		for (const source of this.sources) if (source.kind === "xshell") delete source.selectedKeys;
		this.timer = setInterval(() => { for (const source of this.sources) if (source.enabled) void this.syncSource(source); }, 5000);
		this.timer.unref();
	}
	private save(): void {
		mkdirSync(dirname(this.file), { recursive: true });
		const tmp = `${this.file}.${process.pid}.tmp`;
		writeFileSync(tmp, JSON.stringify({ nodes: this.nodes, sources: this.sources }, null, 2), { mode: 0o600 });
		renameSync(tmp, this.file);
	}
	private emit(clientId: string, event: string, data: Record<string, unknown> = {}, ids: Partial<Request> = {}): void {
		const msg: ServerMessage = { type: "node_event", event, data, nodeId: ids.nodeId, terminalId: ids.terminalId, conversationId: ids.conversationId, requestId: ids.requestId };
		for (const sink of this.sinks.get(clientId) ?? []) sink(msg);
	}
	activeAgents(): number { return [...this.connections.values()].filter(connection => connection.agentStarting || connection.agent?.busy).length; }
	refreshModels() {
		for (const connection of this.connections.values()) void connection.agent?.reloadModels();
	}
	private authStatus(clientId: string, node: Node): Node["authStatus"] {
		if (unsupportedOptions(node).some(reason => !["key", "authentication", "authentication-profile"].includes(reason))) return "unsupported";
		if (this.authStates.has(identity(clientId, node.id))) return this.authStates.get(identity(clientId, node.id));
		if (!this.sources.some(source => source.id === node.sourceId && source.kind === "xshell")) return undefined;
		if (this.secrets.has(`node:${node.id}:secret`) || this.transientSecrets.has(identity(clientId, node.id))) return "local";
		if (!(node.localUsername ?? node.username) || unsupportedOptions(node).length) return "missing";
		return node.sourceCredential || (node.auth === "key" && node.keyPath) ? "source" : "missing";
	}
	remoteNodeChoices() {
		return this.nodes.filter(node => !node.sourceMissing).map(({ id, name, host, defaultDir }) => ({ id, name, host, defaultDir }));
	}
	private state(clientId: string): Record<string, unknown> {
		return { sources: this.sources,   nodes: this.nodes.map((node) => ({ ...node, username: node.localUsername ?? node.username, authStatus: this.authStatus(clientId, node), auth: node.localAuth ?? node.auth, unsupported: unsupportedOptions(node), hasSecret: this.secrets.has(`node:${node.id}:secret`) || this.transientSecrets.has(identity(clientId, node.id)), fingerprint: node.fingerprint })), connections: [...this.connections.values()].filter((c) => c.clientId === clientId).map((c) => ({ nodeId: c.nodeId, connectedAt: c.connectedAt, latencyMs: c.connectedAt ? c.connectedAt - c.startedAt : undefined, status: c.ready ? "connected" : "connecting", agent: c.agent?.snapshot(), terminals: [...c.terminals.values()].map((t) => ({ id: t.id, conversationId: t.conversationId, busy: t.busy || t.initializing, output: t.buffer, welcome: t.welcome })) })) };
	}
	attach(clientId: string, sink: Sink): () => void {
		let set = this.sinks.get(clientId);
		if (!set) this.sinks.set(clientId, set = new Set());
		set.add(sink);
		this.emit(clientId, "state", this.state(clientId));
		return () => { set?.delete(sink); if (!set?.size) this.sinks.delete(clientId); };
	}
	private node(id: string | undefined): Node { return this.nodes.find((n) => n.id === id) ?? fail("节点不存在"); }
	private connection(clientId: string, nodeId: string | undefined): Connection {
		const c = this.connections.get(identity(clientId, nodeId ?? ""));
		if (!c?.ready) throw new Error("节点未连接");
		return c;
	}
	private terminal(clientId: string, req: Request): Terminal {
		const t = this.connection(clientId, req.nodeId).terminals.get(req.terminalId ?? "");
		if (!t || t.conversationId !== req.conversationId) throw new Error("终端身份已过期");
		return t;
	}
	private agent(clientId: string, req: Request): NodeAgent {
		const agent = this.connection(clientId, req.nodeId).agent;
		if (!agent || agent.id !== req.conversationId) throw new Error("节点 Agent 会话身份已过期");
		return agent;
	}
	private async startAgent(clientId: string, req: Request) {
		const connection = this.connection(clientId, req.nodeId);
		if (connection.agentStarting) throw new Error("节点 Agent 正在准备");
		const current = req.conversationId ? this.agent(clientId, req) : connection.agent;
		if (current && current.snapshot().phase !== "closed") {
			if (req.conversationId && !current.snapshot().models.length) {
				await current.start();
				this.ensureCurrent(connection);
			}
			return current.snapshot();
		}
		const cwd = safePath(req.payload?.cwd ?? this.node(req.nodeId).defaultDir);
		connection.agentStarting = true;
		try {
			await connection.agent?.close();
			this.ensureCurrent(connection);
			const sessionDir = join(this.dataDir, "pi", "node-sessions", createHash("sha256").update(clientId).digest("hex"), connection.nodeId);
			const check = (signal?: AbortSignal) => { signal?.throwIfAborted(); this.ensureCurrent(connection); };
			const agent = new NodeAgent(sessionDir, cwd, {
				command: async (command, timeout, signal, toolCallId) => {
					check(signal);
					let terminal = connection.terminals.get(connection.selectedTerminalId ?? "") ?? connection.terminals.values().next().value;
					if (!terminal) {
						const opened = await this.openTerminal(clientId, { ...req, terminalId: randomUUID() });
						check(signal); terminal = connection.terminals.get(String(opened.terminalId))!;
					}
					return this.execute(clientId, connection.nodeId, terminal.id, cwd, command, timeout, signal, toolCallId);
				},
				read: async (path, signal) => { check(signal); const text = await this.read(connection, safePath(path), signal); check(signal); return text; },
				write: async (path, text, signal) => { check(signal); await this.write(connection, safePath(path), text, signal); check(signal); },
			}, state => {
				if (connection.agent?.id === state.id && this.connections.get(identity(clientId, connection.nodeId)) === connection) this.emit(clientId, "agent_state", { agent: state }, { nodeId: connection.nodeId, conversationId: state.id });
			}, this.dataDir, clientId);
			connection.agent = agent; this.broadcastState();
			await agent.start(); this.ensureCurrent(connection); return agent.snapshot();
		} finally { connection.agentStarting = false; }
	}

	async handle(clientId: string, req: Request): Promise<void> {
		try {
			const p = req.payload ?? {};
			let result: Record<string, unknown> = {};
			switch (req.action) {
				case "state": this.emit(clientId, "state", this.state(clientId)); break;
				case "source_detect": result = { sources: await this.discoverAndSync() }; break;
				case "source_preview": {
					const path = sourcePath(field(p.path, "路径", 4096)), kind = p.kind === "xshell" ? "xshell" : "ssh";
					result = { nodes: await scanSource({ kind, path }) }; break;
				}
				case "source_add": {
					const path = sourcePath(field(p.path, "路径", 4096)), kind = p.kind === "xshell" ? "xshell" : "ssh";
					let keys: string[] | undefined;
					if (kind !== "xshell" && p.selectedKeys !== undefined) {
						if (!Array.isArray(p.selectedKeys) || !p.selectedKeys.length || p.selectedKeys.length > 200 || p.selectedKeys.some(key => typeof key !== "string")) throw new Error("请选择要导入的节点");
						const scanned = await scanSource({ kind, path });
						keys = [...new Set(p.selectedKeys as string[])];
						if (keys.some(key => !scanned.some(node => node.sourceKey === key && !node.unsupported?.some(reason => reason !== "key")))) throw new Error("来源已变化或包含不支持的节点，请重新预览");
					}
					let source = this.sources.find((s) => s.path === path && s.kind === kind);
					if (!source) { if (this.sources.length >= 10) throw new Error("最多 10 个配置来源"); source = { id: randomUUID(), kind, path, enabled: p.enabled !== false, count: 0, groups: 0, selectedKeys: keys }; this.sources.push(source); }
					else { if (kind === "xshell") delete source.selectedKeys; source.enabled = p.enabled !== false; if (keys && source.selectedKeys) source.selectedKeys = [...new Set([...source.selectedKeys, ...keys])]; }
					await this.syncSource(source); if (source.error) throw new Error(source.error); result = { sourceId: source.id }; break;
				}
				case "source_reveal": {
					const source = this.sources.find((s) => s.id === p.id);
					if (!source) throw new Error("来源不存在");
					const program = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
					const args = process.platform === "darwin" ? ["-R", source.path] : [source.kind === "ssh" ? dirname(source.path) : source.path];
					await new Promise<void>((ok, reject) => execFile(program, args, { timeout: 10000 }, (error) => error ? reject(error) : ok())); break;
				}
				case "source_sync": case "source_toggle": {
					const source = this.sources.find((s) => s.id === p.id);
					if (!source) throw new Error("来源不存在");
					if (req.action === "source_toggle") { source.enabled = Boolean(p.enabled); this.save(); this.broadcastState(); }
					else await this.syncSource(source);
					break;
				}

				case "local_key_browse": {
					const path = typeof p.path === "string" && p.path ? sourcePath(field(p.path, "路径", 4096)) : homedir();
					const entries = await readdir(path, { withFileTypes: true });
					result = { path, parent: dirname(path), entries: entries.filter(entry => entry.isDirectory() || entry.isFile()).sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name)).slice(0, 500).map(entry => ({ name: entry.name, path: join(path, entry.name), directory: entry.isDirectory() })), truncated: entries.length > 500 };
					break;
				}
				case "xshell_unlock": {
					const node = this.node(req.nodeId);
					const source = this.sources.find(source => source.id === node.sourceId && source.kind === "xshell");
					if (!source || typeof p.masterPassword !== "string" || p.masterPassword.length > 10000) throw new Error("主密码请求无效");
					if (node.sourceMissing) throw new Error("来源已移除，请先同步。");
					if (await this.xshellCredentials.read(clientId, source, node, p.masterPassword) === undefined) throw new NodeCredentialError("此会话未保存凭据，请单独填写节点认证信息。");
					for (const other of this.nodes) if (other.sourceId === source.id) this.authStates.delete(identity(clientId, other.id));
					this.broadcastState();
					break;
				}
				case "credential_test": {
					const node = this.node(req.nodeId);
					if (p.auth !== undefined && p.auth !== "password" && p.auth !== "key") throw new Error("认证方式无效");
					const auth = (p.auth ?? node.localAuth ?? node.auth) as Node["auth"];
					if (typeof p.secret !== "string" || (auth === "password" && !p.secret) || p.secret.length > 10000) throw new Error("凭据无效");
					const secret = p.secret;
					const originalAuth = node.localAuth;
					const originalUsername = node.localUsername;
					const candidate = { ...node, localAuth: auth, ...(p.username !== undefined ? { localUsername: field(p.username, "用户名") } : {}) };
					if (auth === "key" && typeof p.keyPath === "string") candidate.localKeyPath = field(p.keyPath, "私钥路径", 4096);
					if (p.fingerprint) {
						if (p.fingerprint !== this.observedKeys.get(identity(clientId, node.id))) throw new Error("主机指纹已过期");
						node.fingerprint = String(p.fingerprint);
					}
					candidate.fingerprint = node.fingerprint;
					await this.connect(clientId, candidate, secret, req);
					if (this.node(node.id) !== node || node.host !== candidate.host || node.port !== candidate.port || node.username !== candidate.username || node.keyPath !== candidate.keyPath || node.auth !== candidate.auth || node.localAuth !== originalAuth || node.localUsername !== originalUsername || node.sourceMissing) { this.disconnect(clientId, node.id); throw new Error("节点配置已变化，请重试"); }
					if (auth !== (node.localAuth ?? node.auth) || candidate.localUsername !== node.localUsername || candidate.localKeyPath !== node.localKeyPath) {

						for (const c of [...this.connections.values()]) if (c.nodeId === node.id && c.clientId !== clientId) this.drop(c);
						this.secrets.delete(`node:${node.id}:secret`);
						for (const key of this.transientSecrets.keys()) if (JSON.parse(key)[1] === node.id) this.transientSecrets.delete(key);
					}
					node.localAuth = auth;
					node.localUsername = candidate.localUsername;
					this.authStates.delete(identity(clientId, node.id));
					if (auth === "key" && candidate.localKeyPath) node.localKeyPath = candidate.localKeyPath;
					else if (auth !== "key") delete node.localKeyPath;
					node.lastConnected = candidate.lastConnected;
					const targets = p.sameGroup && auth === "password" ? this.nodes.filter((n) => n.group === node.group && (n.localAuth ?? n.auth) === auth && !n.sourceMissing && !unsupportedOptions(n).length) : [node];
					for (const target of targets) {
						if (p.persist !== false) { this.secrets.set(`node:${target.id}:secret`, secret); this.transientSecrets.delete(identity(clientId, target.id)); }
						else this.transientSecrets.set(identity(clientId, target.id), secret);
					}
					this.save(); this.broadcastState(); result = { count: targets.length }; break;
				}
				case "save": {
					const id = typeof p.id === "string" && p.id ? p.id : randomUUID();
					const old = this.nodes.find((n) => n.id === id);
					if (p.id && !old) throw new Error("节点不存在");
					if (old?.sourceId) throw new Error("来源节点请在原工具中编辑");
					const node: Node = {
						id, group: typeof p.group === "string" ? p.group.slice(0, 80) : "默认", name: field(p.name, "名称"),
						host: field(p.host, "地址"), port: Number(p.port ?? 22), username: field(p.username, "用户名"),
						auth: p.auth === "key" || p.auth === "agent" ? p.auth : "password",
						keyPath: typeof p.keyPath === "string" ? p.keyPath.slice(0, 4096) : undefined,
						defaultDir: typeof p.defaultDir === "string" && p.defaultDir.startsWith("/") && !/[\r\n\0]/.test(p.defaultDir) ? p.defaultDir : "/",
						fingerprint: old?.host === p.host && old?.port === Number(p.port ?? 22) ? old?.fingerprint : undefined,
						 lastConnected: old?.lastConnected,
					};
					if (!Number.isInteger(node.port) || node.port < 1 || node.port > 65535) throw new Error("端口无效");
					const priorSecret = old?.auth === node.auth ? this.secrets.get(`node:${id}:secret`) : undefined;
					const usableSecret = p.secret === null ? undefined : typeof p.secret === "string" && p.secret ? p.secret : priorSecret;
					if (node.auth === "password" && !usableSecret) throw new Error("请填写 SSH 密码");
					if (node.auth === "key" && !node.keyPath) throw new Error("请填写本机私钥路径");
					if (p.secret === null || (old && old.auth !== node.auth) || node.auth === "agent") this.secrets.delete(`node:${id}:secret`);
					if (node.auth !== "agent" && typeof p.secret === "string" && p.secret) this.secrets.set(`node:${id}:secret`, p.secret);
					if (p.secret !== undefined || old?.auth !== node.auth) for (const key of this.transientSecrets.keys()) if (JSON.parse(key)[1] === id) this.transientSecrets.delete(key);
					if (old && (old.host !== node.host || old.port !== node.port || old.username !== node.username || old.auth !== node.auth || old.keyPath !== node.keyPath || p.secret)) {
						for (const c of [...this.connections.values()]) if (c.nodeId === id) this.drop(c);
					}
					this.nodes = old ? this.nodes.map((n) => n.id === id ? node : n) : [...this.nodes, node];
					this.save(); result = { id }; this.broadcastState(); break;
				}
				case "delete": {
					const node = this.node(req.nodeId);

					for (const c of [...this.connections.values()]) if (c.nodeId === node.id) this.drop(c);

					this.nodes = this.nodes.filter((n) => n.id !== node.id);
					this.secrets.delete(`node:${node.id}:secret`);
					for (const key of this.transientSecrets.keys()) if (JSON.parse(key)[1] === node.id) this.transientSecrets.delete(key);
					this.save(); this.broadcastState(); break;
				}
				case "forget_host_key": {
					const node = this.node(req.nodeId);
					for (const c of [...this.connections.values()]) if (c.nodeId === node.id) this.drop(c);
					delete node.fingerprint;
					this.save(); this.broadcastState(); break;
				}
				case "import_legacy": result = this.importLegacy(); this.broadcastState(); break;
				case "import": {
					const input = p.nodes;
					if (!Array.isArray(input) || input.length > 200) throw new Error("节点文件无效或超过 200 台");
					let count = 0;
					for (const item of input) {
						if (!item || typeof item !== "object") continue;
						const h = item as Record<string, unknown>;
						const host = field(h.host, "地址"), username = field(h.username, "用户名"), port = Number(h.port);
						if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
						if (this.nodes.some((n) => n.host === host && n.port === port && n.username === username)) continue;
						this.nodes.push({ id: randomUUID(), group: typeof h.group === "string" ? h.group.slice(0, 80) : "导入", name: field(h.name, "名称"), host, port, username, auth: h.auth === "key" || h.auth === "agent" ? h.auth : "password", keyPath: typeof h.keyPath === "string" ? h.keyPath.slice(0, 4096) : undefined, defaultDir: typeof h.defaultDir === "string" && h.defaultDir.startsWith("/") && !/[\r\n\0]/.test(h.defaultDir) ? h.defaultDir : "/" });
						count++;
					}
					this.save(); this.broadcastState(); result = { count }; break;
				}
				case "export": result = { nodes: this.nodes.map(({ fingerprint, ...n }) => n) }; break;
				case "connect": await this.connect(clientId, this.node(req.nodeId), undefined, req); break;
				case "trust": {
					const node = this.node(req.nodeId);
					const fp = field(p.fingerprint, "指纹");
					if (node.fingerprint && node.fingerprint !== fp) throw new Error("主机密钥已变化；请重新核实节点身份");
					node.fingerprint = fp; this.save(); await this.connect(clientId, node, undefined, req); break;
				}
				case "disconnect": this.pendingConnections.delete(identity(clientId, req.nodeId ?? "")); await this.disconnect(clientId, req.nodeId); break;
				case "agent_start": result = { agent: await this.startAgent(clientId, req) }; break;
				case "agent_status": await this.agent(clientId, req).refresh(); break;
				case "agent_prompt": await this.agent(clientId, req).prompt(field(p.text, "消息", 200000), p.queue === "steer" || p.queue === "followUp" ? p.queue : undefined); break;
				case "agent_abort": await this.agent(clientId, req).abort(); break;
				case "agent_new": await this.agent(clientId, req).newSession(); break;
				case "agent_model": await this.agent(clientId, req).model(field(p.provider, "服务商"), field(p.modelId, "模型")); break;
				case "agent_close": await this.agent(clientId, req).close(); break;
				case "agent_dialog": this.agent(clientId, req).dialog(field(p.id, "对话框"), { cancelled: p.cancelled === true, confirmed: p.confirmed === true, remember: p.remember === true, value: typeof p.value === "string" ? p.value : undefined }); break;
				case "terminal_open": result = await this.openTerminal(clientId, req); break;

				case "terminal_input": {
					const t = this.terminal(clientId, req);
					if (t.busy || t.initializing) throw new Error("Agent 正在使用该终端或终端正在初始化");
					// 行未提交（用户在输入或粘贴未回车）时不能安全探测空闲；回车/Ctrl+C/Ctrl+D 后行缓冲为空。
					const text = String(p.data ?? "").slice(0, 8192);
					const input = t.input.userInput(text);
					if (input) {
						t.promptReady = false;
						t.manualTyped = !/[\r\n\x03\x04]$/.test(input);
					}
					t.stream.write(text); break;
				}
				case "terminal_select": { const terminal = this.terminal(clientId, req); this.connection(clientId, req.nodeId).selectedTerminalId = terminal.id; break; }
				case "terminal_resize": this.terminal(clientId, req).stream.setWindow(Math.max(1, Number(p.rows) || 24), Math.max(1, Number(p.cols) || 80), 0, 0); break;
				case "terminal_close": this.terminal(clientId, req).stream.end(); break;
				case "interrupt": {
					const t = this.terminal(clientId, req);
					t.manualTyped = false;
					t.promptReady = false;
					t.stream.write("\x03");
					if (t.pending) { const pending = t.pending; t.cancelledCapture = pending.capture; t.pending = undefined; pending.reject(new Error("命令已中断")); }
					break;
				}
				case "list": {
					const c = this.fileScope(clientId, req), path = safePath(p.path);
					const entries = await this.list(c, path);
					this.ensureCurrent(c); result = { path, entries }; break;
				}
				case "read": {
					const c = this.fileScope(clientId, req), path = safePath(p.path);
					const text = await this.read(c, path);
					this.ensureCurrent(c); result = { path, text }; break;
				}
				case "write": {
					const c = this.fileScope(clientId, req), path = safePath(p.path);
					await this.write(c, path, String(p.text ?? ""));
					this.ensureCurrent(c); result = { path }; break;
				}

				default: throw new Error("未知节点操作");
			}
			this.emit(clientId, "result", { action: req.action, ...result }, req);
		} catch (error) {
			if (error instanceof NodeCredentialError && req.nodeId) {
				this.authStates.set(identity(clientId, req.nodeId), error.reason === "locked" ? "locked" : "missing");
				this.broadcastState();
			}
			this.emit(clientId, "failure", { action: req.action, message: (error as Error).message, ...(error instanceof NodeCredentialError ? { credentialRequired: true, credentialReason: error.reason } : {}) }, req);
		}
	}
	/** Reuse saved sources without changing a user's pause or selection choices. */
	private discoverAndSync(): Promise<Awaited<ReturnType<typeof detectSources>>> {
		if (this.discovering) return this.discovering;
		this.discovering = (async () => {
			const detected = await this.discoverSources();
			if (this.disposed) return [];
			for (const candidate of detected) {
				const path = sourcePath(candidate.path);
				if (this.sources.some(s => s.kind === candidate.kind && sourcePath(s.path) === path)) continue;
				if (this.sources.length >= 10) continue;
				const source: NodeSource = { ...candidate, path, id: randomUUID(), enabled: true };
				this.sources.push(source);
				await this.syncSource(source);
				if (this.disposed) return [];
			}
			return detected;
		})().finally(() => { this.discovering = undefined; });
		return this.discovering;
	}
	/** In-flight scans are serialized per source. Failures leave the previous snapshot intact. */
	private async syncSource(source: NodeSource): Promise<void> {
		if (this.disposed || this.syncing.has(source.id)) return;
		this.syncing.add(source.id);
		try {
			const scanned = (await scanSource(source)).filter(node => !source.selectedKeys || source.selectedKeys.includes(node.sourceKey));
			if (this.disposed) return;
			const changes: string[] = [];
			for (const incoming of scanned) {
				const old = this.nodes.find((n) => n.sourceId === source.id && n.sourceKey === incoming.sourceKey);
				if (!old) { this.nodes.push({ ...incoming, id: randomUUID(), sourceId: source.id,  }); changes.push(`+ ${incoming.name}`); continue; }
				const metadataChanged = Object.keys(incoming).some(k => !["sourceCredential", "xshellVersion"].includes(k) && JSON.stringify(old[k as keyof Node]) !== JSON.stringify(incoming[k as keyof typeof incoming]));
				const changed = metadataChanged || old.sourceMissing || old.sourceCredential !== incoming.sourceCredential || old.xshellVersion !== incoming.xshellVersion;
				if (!changed) continue;
				for (const key of this.authStates.keys()) if (JSON.parse(key)[1] === old.id) this.authStates.delete(key);
				const endpoint = old.host !== incoming.host || old.port !== incoming.port;
				const credentials = old.username !== incoming.username || old.auth !== incoming.auth || old.keyPath !== incoming.keyPath;

				if (metadataChanged || old.sourceMissing) for (const c of [...this.connections.values()]) if (c.nodeId === old.id) this.drop(c);
				if (endpoint) delete old.fingerprint;
				if (old.host !== incoming.host || credentials) {
					delete old.localKeyPath;
					delete old.localAuth;
					delete old.localUsername;
					this.secrets.delete(`node:${old.id}:secret`);
					for (const key of this.transientSecrets.keys()) if (JSON.parse(key)[1] === old.id) this.transientSecrets.delete(key);
				}
				changes.push(`${old.name}: ${old.host}:${old.port} → ${incoming.host}:${incoming.port}`);
				Object.assign(old, incoming, { sourceMissing: false });
			}
			for (const old of this.nodes.filter((n) => n.sourceId === source.id)) if (!scanned.some((n) => n.sourceKey === old.sourceKey) && !old.sourceMissing) {
				old.sourceMissing = true; changes.push(`− ${old.name}`);
				for (const c of [...this.connections.values()]) if (c.nodeId === old.id) this.drop(c);
			}
			source.count = scanned.length; source.groups = new Set(scanned.map((n) => n.group)).size;
			source.lastSync = Date.now(); source.error = undefined;
			if (changes.length) source.changes = changes.slice(-20);
		} catch (e) { source.error = (e as Error).message; }
		finally { this.syncing.delete(source.id); if (!this.disposed) { this.save(); this.broadcastState(); } }
	}

	private readonly pendingAgentCleanup = new Set<Promise<void>>();
	async dispose(): Promise<void> {
		this.disposed = true;
		this.xshellCredentials.clear(); this.pendingConnections.clear(); this.authStates.clear();
		clearInterval(this.timer);

		for (const c of [...this.connections.values()]) this.drop(c);
		await Promise.all([...this.pendingAgentCleanup]);

		this.transientSecrets.clear();
	}

	private broadcastState(): void { for (const id of this.sinks.keys()) this.emit(id, "state", this.state(id)); }
	private fileScope(clientId: string, req: Request): Connection {
		const c = this.connection(clientId, req.nodeId);
		if (req.conversationId && req.conversationId !== `node:${c.nodeId}`) throw new Error("对话身份已过期");
		if (req.terminalId) this.terminal(clientId, req);
		return c;
	}
	private ensureCurrent(c: Connection): void {
		if (this.connections.get(identity(c.clientId, c.nodeId)) !== c || !c.ready) throw new Error("连接已变化");
	}
	private importLegacy(): Record<string, unknown> {
		let count = 0;
		for (const path of [join(this.dataDir, "plugins", "vscode-editor", "ssh-hosts.json"), join(this.dataDir, "plugins", "ssh", "ssh-hosts.json")]) {
			try {
				const hosts = JSON.parse(readFileSync(path, "utf8")).hosts;
				if (!Array.isArray(hosts)) continue;
				for (const h of hosts) {
					if (!h.host || this.nodes.some((n) => n.host === h.host && n.port === (Number(h.port) || 22) && n.username === h.username)) continue;
					this.nodes.push({ id: randomUUID(), group: "导入", name: String(h.name || h.host), host: String(h.host), port: Number(h.port) || 22, username: String(h.username || "root"), auth: h.privateKey ? "key" : "password", defaultDir: "/" });
					count++;
				}
			} catch { /* missing legacy config */ }
		}
		if (count) this.save();
		return { count };
	}
	/** Ordinary-chat lease: reuse authentication and trust, without creating a node Agent. */
	async acquireExecConnection(clientId: string, nodeId: string, authorized: () => boolean): Promise<{ client: Client; cwd: string; assertCurrent(): void }> {
		if (this.disposed || !authorized()) throw new Error("Remote authorization unavailable");
		const node = this.node(nodeId);
		if (!this.connections.get(identity(clientId, nodeId))?.ready) await this.connect(clientId, node, undefined, undefined, false);
		const connection = this.connection(clientId, nodeId);
		const assertCurrent = () => {
			if (this.disposed || !authorized()) throw new Error("Remote authorization expired");
			this.ensureCurrent(connection);
		};
		assertCurrent();
		return { client: connection.client, cwd: node.defaultDir || "/", assertCurrent };
	}

	private async connect(clientId: string, node: Node, overrideSecret?: string, req?: Request, prepareAgent = true): Promise<void> {
		const auth = node.localAuth ?? node.auth;
		const unsupported = unsupportedOptions(node);
		if (node.sourceMissing || unsupported.some(reason => !["key", "authentication", "authentication-profile"].includes(reason))) throw new Error("来源已移除或配置包含暂不支持的选项，请检查节点详情");
		if (unsupported.length) throw new NodeCredentialError("Xshell 的认证资料尚不能直接使用，请选择密码或公钥并补填认证信息。");
		if (!(node.localUsername ?? node.username)) throw new NodeCredentialError("请填写登录用户名。");
		const connectionKey = identity(clientId, node.id), token = Symbol();
		this.pendingConnections.set(connectionKey, token);
		const revision = JSON.stringify(node);
		let secret = overrideSecret ?? this.transientSecrets.get(connectionKey) ?? this.secrets.get(`node:${node.id}:secret`);
		const source = this.sources.find(source => source.id === node.sourceId && source.kind === "xshell");
		if (secret === undefined && source && !node.localAuth && !node.localUsername) secret = await this.xshellCredentials.read(clientId, source, node);
		if (this.disposed || this.pendingConnections.get(connectionKey) !== token || revision !== JSON.stringify(node) || this.node(node.id).sourceMissing) throw new Error("节点配置或连接请求已变化，请重试。");
		if (auth === "password" && secret === undefined) throw new NodeCredentialError("请填写登录密码。");
		let keyChanged = false;
		const opts: Parameters<Client["connect"]>[0] = { host: node.host, port: node.port, username: node.localUsername ?? node.username, readyTimeout: 15000, keepaliveInterval: 10000,
			hostHash: "sha256", hostVerifier: (hash: string) => {
				const fp = `SHA256:${hash}`;
				this.observedKeys.set(identity(clientId, node.id), fp);
				if (!node.fingerprint) { this.emit(clientId, "trust_required", { fingerprint: fp, name: node.name, host: node.host }, { ...req, nodeId: node.id }); return false; }
				if (node.fingerprint !== fp) keyChanged = true;
				return node.fingerprint === fp;
			} };
		if (auth === "password") opts.password = secret ?? "";
		else if (auth === "agent") {
			if (!process.env.SSH_AUTH_SOCK) throw new Error("本机 SSH Agent 未就绪");
			opts.agent = process.env.SSH_AUTH_SOCK;
		}
		else {
			const keyPath = node.localKeyPath || node.keyPath;
			if (!keyPath) throw new NodeCredentialError("请选择用户密钥文件。");
			try { const path = sourcePath(keyPath), info = statSync(path); if (!info.isFile() || info.size > 1024 * 1024) throw new Error(); opts.privateKey = readFileSync(path); }
			catch { throw new NodeCredentialError("无法读取用户密钥，请选择本机可访问的私钥文件。"); }
			if (ssh2.utils.parseKey(opts.privateKey, secret) instanceof Error) throw new NodeCredentialError("用户密钥格式不支持或口令不正确，请选择 OpenSSH 私钥并填写正确口令。");
			if (secret) opts.passphrase = secret;
		}
		await this.disconnect(clientId, node.id);
		// A newer connect for this node supersedes this one; only the latest request may win.
		if (this.disposed || this.pendingConnections.get(connectionKey) !== token) throw new Error("连接已被新的请求替代");
		const client = new Client();
		const c: Connection = { client, clientId, nodeId: node.id, terminals: new Map(), ready: false, startedAt: Date.now() };
		const key = identity(clientId, node.id);
		this.connections.set(key, c);
		this.broadcastState();
		try {
			await new Promise<void>((ok, reject) => {
				let settled = false;
				// Interactive terminal: small keystroke packets must not wait for Nagle/delayed-ACK (~40ms each way).
				client.once("ready", () => { client.setNoDelay(true); settled = true; ok(); });
				client.on("error", (e) => { if (!settled) { settled = true; reject(e); } else this.drop(c); });
				client.on("close", () => { if (!settled) { settled = true; reject(new Error("SSH 连接已关闭")); } this.drop(c); });
				client.connect(opts);
			});
			if (this.connections.get(key) !== c || this.pendingConnections.get(connectionKey) !== token) throw new Error("连接已被新的请求替代");
			this.pendingConnections.delete(connectionKey); this.authStates.delete(connectionKey);
			c.ready = true; c.connectedAt = Date.now(); node.lastConnected = c.connectedAt; this.save(); this.broadcastState();
			// Preparing the local SDK session performs no model request. An Agent
			// configuration failure must leave SSH and the manual terminal usable.
			try { if (prepareAgent) await this.startAgent(clientId, { type: "node_request", action: "agent_start", requestId: randomUUID(), nodeId: node.id }); }
			catch (error) { this.ensureCurrent(c); this.emit(clientId, "failure", { action: "agent_start", message: (error as Error).message }, { nodeId: node.id }); }
		} catch (e) { this.drop(c); client.end(); if (keyChanged) throw new Error("主机密钥已变化，连接已阻止；请核实节点身份"); if ((e as { level?: string }).level === "client-authentication") throw new NodeCredentialError("身份验证失败，请检查用户名、密码或用户密钥。"); throw e; }
	}
	private drop(c: Connection): Promise<void> {
		if (this.connections.get(identity(c.clientId, c.nodeId)) !== c) return Promise.resolve();

		this.connections.delete(identity(c.clientId, c.nodeId));
		for (const t of c.terminals.values()) { t.pending?.reject(new Error("SSH 已断开")); this.emit(c.clientId, "terminal_exit", {}, { nodeId: c.nodeId, terminalId: t.id, conversationId: t.conversationId }); }
		const closing = c.agent?.close() ?? Promise.resolve();
		this.pendingAgentCleanup.add(closing);
		void closing.finally(() => this.pendingAgentCleanup.delete(closing)).catch(error => console.error("SSH Agent cleanup failed:", error));
		c.terminals.clear(); c.client.end(); this.broadcastState();
		return closing;
	}
	private disconnect(clientId: string, nodeId: string | undefined): Promise<void> { const c = this.connections.get(identity(clientId, nodeId ?? "")); return c ? this.drop(c) : Promise.resolve(); }
	private async openTerminal(clientId: string, req: Request): Promise<Record<string, unknown>> {
		const c = this.connection(clientId, req.nodeId);
		const id = req.terminalId || randomUUID(), conversationId = `node:${c.nodeId}`;
		if (c.terminals.has(id)) throw new Error("终端 ID 已存在");
		const p = req.payload ?? {};
		const stream = await new Promise<ClientChannel>((ok, reject) => c.client.shell({ cols: Number(p.cols) || 80, rows: Number(p.rows) || 24, term: "xterm-256color" }, (e, s) => e ? reject(e) : ok(s)));
		try { this.ensureCurrent(c); } catch (error) { stream.end(); throw error; }
		const promptMarker = `\x1b]133;A;${randomUUID()}\x07`;
		// A shell prompt marker lets us refuse to steal a manually busy terminal.
		// Bash/zsh wrappers keep the invisible marker out of readline width counts.
		const encoded = promptMarker.replace("\x1b", "\\033").replace("\x07", "\\007");
		const directory = this.node(c.nodeId).defaultDir;
		const initScript = `${promptSetup(encoded)}; cd '${directory.replaceAll("'", "'\\''")}'\n`;
		const t: Terminal = { id, conversationId, stream, busy: false, buffer: "", promptMarker, promptReady: false, welcome: "", initializing: true, initScript, scan: "", input: new NodeTerminalInput(), manualTyped: false, altScreen: false };
		c.terminals.set(id, t);
		c.selectedTerminalId ??= id;
		const decoder = new StringDecoder("utf8");
		stream.on("data", (chunk: Buffer) => {
			let data = decoder.write(chunk);
			t.input.observeOutput(data);
			t.scan = (t.scan + data).slice(-MAX_OUTPUT);
			const atPrompt = t.scan.includes(t.promptMarker);
			if (atPrompt) { t.promptReady = true; t.scan = ""; }
			// Full-screen programs (vim/less/top) hold the alternate screen; probing
			// keystrokes would edit or scroll the user's session, so track it.
			for (const m of data.matchAll(/\x1b\[\?(?:1049|1047|47)([hl])/g)) t.altScreen = m[1] === "h";
			if (t.initializing) {
				t.welcome += data;
				const end = t.welcome.indexOf(t.promptMarker);
				if (end < 0) { t.welcome = t.welcome.slice(-MAX_OUTPUT); return; }
				const before = t.welcome.slice(0, end).replaceAll("\r", "");
				const setup = before.indexOf("__pi_prompt=");
				data = (setup >= 0 ? before.slice(before.lastIndexOf("\n") + 1) : "") + t.welcome.slice(end + t.promptMarker.length);
				t.welcome = (setup >= 0 ? before.slice(0, setup).replace(/[^\n]*$/, "") : before).trim();
				t.initializing = false;
				this.emit(clientId, "terminal_busy", { busy: false }, { nodeId: c.nodeId, terminalId: id, conversationId });
				this.emit(clientId, "terminal_welcome", { text: t.welcome }, { nodeId: c.nodeId, terminalId: id, conversationId });
			}
			data = data.replaceAll(t.promptMarker, "");
			if (!t.pending && t.cancelledCapture) {
				const parsed = t.cancelledCapture.push(data);
				data = parsed.display;
				if (parsed.result || atPrompt) { t.cancelledCapture = undefined; if (!parsed.result) data += "\r\n"; }
			}
			if (t.pending) {
				const pending = t.pending, parsed = pending.capture.push(data);
				data = parsed.display;
				if (parsed.result) { t.pending = undefined; clearTimeout(pending.timer); pending.resolve(parsed.result); }
			}
			t.buffer = (t.buffer + data).slice(-MAX_OUTPUT);
			if (data) this.emit(clientId, "terminal_output", { text: tail(data) }, { nodeId: c.nodeId, terminalId: id, conversationId });
		});
		stream.on("close", () => {  t.pending?.reject(new Error("终端已断开")); c.terminals.delete(id); this.emit(clientId, "terminal_exit", {}, { nodeId: c.nodeId, terminalId: id, conversationId }); this.broadcastState(); });
		stream.write(initScript);
		const initTimer = setTimeout(() => {
			if (!t.initializing || !c.terminals.has(id)) return;
			t.initializing = false; t.buffer = t.welcome; t.welcome = "";
			this.emit(clientId, "terminal_busy", { busy: false }, { nodeId: c.nodeId, terminalId: id, conversationId });
			this.emit(clientId, "terminal_output", { text: t.buffer }, { nodeId: c.nodeId, terminalId: id, conversationId });
		}, 5000);
		initTimer.unref(); stream.once("close", () => clearTimeout(initTimer));
		this.broadcastState(); return { terminalId: id, conversationId };
	}
	private async execute(clientId: string, nodeId: string, terminalId: string, cwd: string, command: string, timeout: number, signal?: AbortSignal, toolCallId?: string) {
		signal?.throwIfAborted();
		const script = nodeCommand(cwd, command);
		if (!Number.isFinite(timeout) || timeout < 1 || timeout > 600) throw new Error("Invalid command timeout");
		const c = this.connection(clientId, nodeId), t = c.terminals.get(terminalId);
		if (!t || t.busy) throw new Error("终端正忙或已关闭");
		if (t.initializing) await waitNodeIO(new Promise<void>((resolve, reject) => {
			const deadline = Date.now() + 5000;
			const check = () => {
				if (signal?.aborted || !c.terminals.has(t.id)) reject(new Error("终端已取消或关闭"));
				else if (!t.initializing) resolve();
				else if (Date.now() > deadline) reject(new Error("无法确认 shell 提示符"));
				else setTimeout(check, 25);
			}; check();
		}), signal);
		this.ensureCurrent(c); signal?.throwIfAborted();
		if (!t.promptReady) await this.waitPromptReady(c, t, signal);
		// #120: sudo/su/子 shell 或 PS1 被覆盖后提示符标记永久丢失，Agent 被长期挡在
		// 「手动终端正忙」。标记丢失且终端不在输入/全屏状态时，探测当前 shell 并重新安装标记。
		if (!t.promptReady && !t.busy) await this.recoverPrompt(c, t, signal);
		if (!t.promptReady || t.busy || t.manualTyped) throw new Error("手动终端正忙；请先完成命令或按 Ctrl+C 后重试");
		t.busy = true; t.promptReady = false;
		const commandId = toolCallId ?? randomUUID(), started = Date.now();
		let commandStatus: "done" | "error" = "error", lines = 0;
		c.agent?.terminalCommand({ commandId, terminalId, status: "running" });
		this.emit(clientId, "terminal_busy", { busy: true }, { nodeId, terminalId, conversationId: t.conversationId });
		this.emit(clientId, "terminal_command", { commandId, command }, { nodeId, terminalId, conversationId: t.conversationId });
		const anchor = `\x1b]133;C;${commandId}\x07${command.replaceAll("\n", "\r\n")}\r\n`;
		t.buffer = (t.buffer + anchor).slice(-MAX_OUTPUT);
		this.emit(clientId, "terminal_output", { text: anchor }, { nodeId, terminalId, conversationId: t.conversationId });
		try {
			const end = `__PI_DONE_${randomUUID().replaceAll("-", "")}__`;
			const begin = `__PI_BEGIN_${randomUUID().replaceAll("-", "")}__`;
			const input = `printf '\\n%s\\n' '${begin}'; ${script}; printf '\\n%s:%s\\n' '${end}' "$?"\n`;
			const result = await this.waitMarker(t, begin, end, input, timeout * 1000, signal);
			const code = result.code;
			const output = stripVTControlCharacters(result.output).replaceAll("\r", "").trim();
			lines = output ? output.split("\n").length : 0;
			if (code !== 0) throw new Error(`SSH command exit: ${code}\n${output}`);
			commandStatus = "done";
			return { output, terminalId, commandId, lines, durationMs: Date.now() - started };
		} finally { c.agent?.terminalCommand({ commandId, terminalId, status: commandStatus, lines, durationMs: Date.now() - started }); t.busy = false; this.emit(clientId, "terminal_busy", { busy: false }, { nodeId, terminalId, conversationId: t.conversationId }); }
	}
	private async waitPromptReady(c: Connection, t: Terminal, signal?: AbortSignal): Promise<void> {
		await waitNodeIO(new Promise<void>((resolve, reject) => {
			const deadline = Date.now() + 2000;
			const check = () => {
				if (signal?.aborted || !c.terminals.has(t.id)) reject(new Error("终端已取消或关闭"));
				else if (t.promptReady || t.busy) resolve();
				else if (Date.now() > deadline) resolve(); // 短暂等待后仍未就绪，交由调用方报错
				else setTimeout(check, 25);
			}; check();
		}), signal);
	}
	/** 标记丢失后的恢复探测（#120）：向当前 shell 写入一行重新安装 PS1 标记并回显
	 * 探针令牌；令牌返回说明 shell 空闲且标记已恢复。用户行未提交或全屏程序（备用
	 * 屏幕）占用时拒绝写入——探测按键会污染输入或编辑用户会话。探测超时不发送
	 * Ctrl+C、不留捕获：用户的手动进程不受打扰，界面显示不被吞掉。 */
	private async recoverPrompt(c: Connection, t: Terminal, signal?: AbortSignal): Promise<void> {
		if (t.manualTyped || t.altScreen || t.pending) return;
		const begin = `__PI_BEGIN_${randomUUID().replaceAll("-", "")}__`, end = `__PI_DONE_${randomUUID().replaceAll("-", "")}__`;
		const encoded = t.promptMarker.replace("\x1b", "\\033").replace("\x07", "\\007");
		const input = `printf '\\n%s\\n' '${begin}'; ${promptSetup(encoded)}; printf '\\n%s:%s\\n' '${end}' 0\n`;
		try {
			await this.waitMarker(t, begin, end, input, 2000, signal, false);
			if (c.terminals.has(t.id)) t.promptReady = true;
		} catch (error) { if (signal?.aborted) throw error; /* 仍未确认空闲：保持手动正忙错误 */ }
	}
	private waitMarker(t: Terminal, start: string, marker: string, input: string, ms: number, signal?: AbortSignal, cancel = true): Promise<{ output: string; code: number }> {
		if (signal?.aborted) return Promise.reject(new Error("命令已中断"));
		return new Promise((resolve, reject) => {
			const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); if (t.pending?.marker === marker) t.pending = undefined; };
			const interrupt = () => { if (!cancel) return; t.cancelledCapture = t.pending?.capture; t.stream.write("\x03"); };
			const abort = () => { interrupt(); cleanup(); reject(new Error("命令已中断")); };
			const timer = setTimeout(() => { interrupt(); cleanup(); reject(new Error("无法确认 shell 提示符或命令超时")); }, ms);
			signal?.addEventListener("abort", abort, { once: true });
			t.pending = { marker, capture: new NodeTerminalOutput(start, marker), timer, resolve: (text) => { cleanup(); resolve(text); }, reject: (error) => { cleanup(); reject(error); } };
			t.stream.write(input);
		});
	}
	private async sftp(c: Connection): Promise<SFTPWrapper> {
		this.ensureCurrent(c);
		if (c.sftp) return c.sftp;
		c.sftp = await new Promise<SFTPWrapper>((ok, reject) => c.client.sftp((e, s) => e ? reject(e) : ok(s)));
		this.ensureCurrent(c);
		return c.sftp;
	}
	private async list(c: Connection, path: string): Promise<unknown[]> {
		const s = await this.sftp(c);
		const entries = await new Promise<import("ssh2").FileEntryWithStats[]>((ok, reject) => s.readdir(path, (e, list) => e ? reject(e) : ok(list)));
		return entries.map((e) => ({ name: e.filename, type: e.attrs.isDirectory() ? "dir" : "file", size: e.attrs.size }));
	}
	private async read(c: Connection, path: string, signal?: AbortSignal): Promise<string> {
		const s = await waitNodeIO(this.sftp(c), signal);
		const st = await waitNodeIO(new Promise<{ size: number }>((ok, reject) => s.stat(path, (e, attrs) => e ? reject(e) : ok(attrs))), signal);
		if (st.size > MAX_FILE) throw new Error("文件超过 512 KiB");
		signal?.throwIfAborted(); this.ensureCurrent(c);
		const chunks: Buffer[] = []; let size = 0;
		const stream = s.createReadStream(path);
		const abort = () => { stream.destroy(new Error("SSH read aborted")); };
		signal?.addEventListener("abort", abort, { once: true });
		try { for await (const chunk of stream) { const b = Buffer.from(chunk); size += b.length; if (size > MAX_FILE) throw new Error("文件超过 512 KiB"); chunks.push(b); } }
		finally { signal?.removeEventListener("abort", abort); }
		return Buffer.concat(chunks).toString("utf8");
	}
	private async write(c: Connection, path: string, text: string, signal?: AbortSignal): Promise<void> {
		if (Buffer.byteLength(text) > MAX_FILE) throw new Error("文件超过 512 KiB");
		const s = await waitNodeIO(this.sftp(c), signal);
		signal?.throwIfAborted(); this.ensureCurrent(c);
		await new Promise<void>((ok, reject) => {
			const stream = s.createWriteStream(path, { flags: "w" });
			const abort = () => { reject(new Error("SSH write aborted")); stream.destroy(); };
			signal?.addEventListener("abort", abort, { once: true });
			stream.once("error", reject); stream.once("close", () => { signal?.removeEventListener("abort", abort); ok(); }); stream.end(text);
		});
	}

}
