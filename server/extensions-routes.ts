import { toggleDesktop } from "./desktop-control.js";
import { piCliStatus } from "./pi-cli-status.js";
import { extensionToolFailure } from "./extension-tools.js";
import { nativeSkills } from "./skills-service.js";
import { builtinExtensionsState, documentSettingsVersion, toggleBuiltinDocument, updateTaskLifetime } from "./builtin-extensions.js";
import { mkdirSync, readFileSync, writeFileSync, renameSync, statSync, realpathSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { killPidTree } from "./process-utils.js";
import type { Express, Request } from "express";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AgentService } from "./agent-service.js";
import type { ExtensionsState, ExtensionJob, ExtensionPreview, ExtensionOperation, ExtensionUpdateResult } from "./protocol.js";
import type { WorkerRequest } from "./extensions-worker.js";
import { readJson, textField, resourceTypes, sourceInfo, validateSource } from "./extensions-model.js";
import { browseCatalog, cachedFetch, safeUrl, packageReleaseNotes } from "./extensions-catalog.js";

const jobs = new Map<string, ExtensionJob & { cwd: string; clientId: string }>();
const tickets = new Map<string, { cwd: string; clientId: string; until: number; preview: ExtensionPreview }>();
const states = new Map<string, ExtensionsState>();
let mutation: string | undefined;
let readers = 0;
const pendingReads = new Map<string, Promise<ExtensionsState>>();
let canBackgroundRun = () => false;
const background = new Map<string, { agentDir:string; next:number }>();
function autoCheckEnabled(agentDir:string): boolean { try { return readJson(join(agentDir,"webui-extensions.json")).autoCheck !== false; } catch { return false; } }
const backgroundTimer = setInterval(() => {
	if (mutation || readers || !canBackgroundRun()) return;
	const entry = [...background].find(([,v])=>v.next <= Date.now()); if (!entry) return;
	const [cwd,target] = entry; target.next = Date.now()+6*60*60*1000;
	if (!autoCheckEnabled(target.agentDir)) return;
	readers++;
	void runWorker({cwd,agentDir:target.agentDir,action:"check"}).then(state=>states.set(cwd,state)).catch(()=>{}).finally(()=>{readers--;});
},60000);
backgroundTimer.unref();
function runWorker(input: WorkerRequest, log: (line: string) => void = () => {}, onResult: (result: ExtensionUpdateResult) => void = () => {}): Promise<ExtensionsState> {
	return new Promise((resolve, reject) => {
		const child = fork(new URL(import.meta.url.endsWith(".ts") ? "./extensions-worker.ts" : "./extensions-worker.js", import.meta.url), ["--extensions-worker"], { detached: process.platform !== "win32", stdio: ["ignore","pipe","pipe","ipc"], execArgv: process.execArgv.filter(a => !a.startsWith("--watch")), env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", GIT_TERMINAL_PROMPT: "0" } });
		let result: ExtensionsState | undefined, failure: Error | undefined;
		const toolPids = new Set<number>();
		let output = "";
		const capture = (chunk: unknown) => { output = (output + String(chunk)).slice(-12000); log(String(chunk)); };
		child.stdout?.on("data", capture); child.stderr?.on("data", capture);
		child.on("message", (message: { progress?: string; state?: ExtensionsState; error?: string; extensionToolPid?: number; active?: boolean; updateResult?: ExtensionUpdateResult }) => { if (message.extensionToolPid && Number.isInteger(message.extensionToolPid) && message.extensionToolPid > 0) { if (message.active) toolPids.add(message.extensionToolPid); else toolPids.delete(message.extensionToolPid); } if (message.progress) log(message.progress); if (message.state) result = message.state; if (message.error) failure = Error(message.error); if (message.updateResult) onResult(message.updateResult); });
		const stopTools = () => { for (const pid of toolPids) killPidTree(pid); toolPids.clear(); };
		const stop = () => { stopTools(); if (child.pid) killPidTree(child.pid); };
		process.once("exit", stop);
		const timer = setTimeout(() => { failure = Error("Package operation timed out"); stop(); }, input.action === "mutate" ? 20*60*1000 : 120000);
		child.once("error", error => { clearTimeout(timer); process.removeListener("exit",stop); reject(error); });
		child.once("close", (code, signal) => { stopTools(); clearTimeout(timer); process.removeListener("exit",stop); result && !failure && code === 0 ? resolve(result) : reject(extensionToolFailure(failure ?? Error(`Package worker stopped (exit ${code ?? "none"}, signal ${signal ?? "none"})`), output)); });
		child.send(input, error => { if (error) { failure = error; stop(); } });
	});
}
async function readWorker(cwd: string, agentDir: string, action: "list" | "check"): Promise<ExtensionsState> {
	const key = JSON.stringify([cwd, agentDir, action]);
	let pending = pendingReads.get(key);
	if (!pending) {
		if (readers >= 4) throw Error("Package manager busy");
		readers++;
		pending = runWorker({ cwd, agentDir, action }).finally(() => { readers--; pendingReads.delete(key); });
		pendingReads.set(key, pending);
	}
	// Each response decorates update/preferences metadata independently.
	return structuredClone(await pending);
}
async function previewSource(source: string): Promise<Omit<ExtensionPreview,"ticket">> {
	const info = sourceInfo(source);
	let meta: Record<string, any> = {};
	if (info.kind === "npm") meta = await cachedFetch(`https://registry.npmjs.org/${encodeURIComponent(info.name)}/${encodeURIComponent(info.ref ?? "latest")}`);
	if (info.kind === "local") { try { meta = readJson(join(source,"package.json")); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOTDIR") throw e; } }
	const resources: Record<string,string[]> = {};
	for (const type of resourceTypes) if (Array.isArray(meta.pi?.[type])) resources[type] = meta.pi[type].filter((v: unknown) => typeof v === "string").slice(0,100);
	return { source, name: textField(meta.name) ?? info.name, version: textField(meta.version), description: textField(meta.description), license: textField(meta.license), author: textField(typeof meta.author === "string" ? meta.author : meta.author?.name), repository: safeUrl(typeof meta.repository === "string" ? meta.repository : meta.repository?.url), resources, canPin: info.kind === "npm" && typeof meta.version === "string" };
}
export function installExtensionsRoutes(app: Express, service: () => AgentService, originAllowed: (req: Request) => boolean) {
	canBackgroundRun = () => !service().quiesceInfo().quiesced;
	app.post("/api/extensions", async (req,res) => {
		res.setHeader("Cache-Control", "no-store");
		if (!originAllowed(req) || !req.is("application/json")) { res.sendStatus(403); return; }
		const { clientId, cwd, action } = req.body ?? {};
		// PATH probing happens in this process; it needs no workspace at all. Answering it
		// behind the workspace gate made the card say "检测失败" whenever the session was
		// still switching or the proven cwd was stale.
		if (action === "cli-status") {
			if (service().quiesceInfo().quiesced) { res.status(409).json({ error: "Workspace unavailable" }); return; }
			res.json(await piCliStatus()); return;
		}
		const cs = typeof clientId === "string" ? service().get(clientId) : undefined;
		if (!cs || cs.cwd !== cwd || cs.switchingWorkspace || service().quiesceInfo().quiesced) { res.status(409).json({ error: "Workspace unavailable" }); return; }
		const agentDir = getAgentDir();
		try {
			if (["builtin-list", "builtin-toggle", "builtin-task-limit"].includes(action)) {
				const desktopClient = process.env.PI_EMBEDDED_BROWSER === "1" && !!process.send && cs.clientId === process.env.PI_WEB_DESKTOP_CLIENT_ID;
				const conversationId = req.body.conversationId;
				const valid = () => cs.cwd === cwd && !cs.switchingWorkspace && cs.conversationId === conversationId && !service().quiesceInfo().quiesced;
				if (!valid()) throw Error("Conversation changed; refresh and retry");
				if (action === "builtin-task-limit") {
					if (mutation || cs.activeIsWiki) throw Error("Task lifetime settings require ordinary chat");
					updateTaskLifetime(req.body.seconds, req.body.version);
				}
				if (action === "builtin-toggle") {
					if (mutation) throw Error("Extension manager busy");
					if (req.body.id === "embedded-browser" && (!desktopClient || cs.activeIsWiki)) throw Error("Browser global authorization requires Desktop ordinary chat");
					if (req.body.id === "desktop-control") {
						if (cs.activeIsWiki) throw Error("Desktop control requires ordinary chat");
						// A document-settings version address the service-wide default switch; the grant version addresses this conversation.
						if (req.body.version === documentSettingsVersion()) toggleBuiltinDocument("desktop-control", req.body.enabled, req.body.version);
						else toggleDesktop(cs.session.sessionManager, req.body.enabled, req.body.version);
					} else toggleBuiltinDocument(req.body.id, req.body.enabled, req.body.version);
				}
				res.json(builtinExtensionsState(cs.session, conversationId, cs.session.isIdle, cs.activeIsWiki, desktopClient));
				return;
			}
			if (action === "open-info" && req.body.id === "extensions:user") {
				const path = join(agentDir, "extensions");
				mkdirSync(path, { recursive: true, mode: 0o700 });
				res.json({ absolute: path }); return;
			}
			if (action === "open-info" && req.body.id === "skills:user") {
				const path = join(agentDir, "skills");
				res.json({ absolute: existsSync(path) ? path : agentDir }); return;
			}
			if (action === "skills-list" || action === "skills-toggle") {
				if (mutation || readers >= 4) throw Error("Package manager busy");
				const change = action === "skills-toggle" ? req.body : undefined;
				if (change && (typeof change.id !== "string" || typeof change.enabled !== "boolean" || typeof change.version !== "string")) throw Error("Invalid skill change");
				if (change) mutation = randomUUID();
				readers++;
				try {
					const valid = () => cs.cwd === cwd && !cs.switchingWorkspace && !service().quiesceInfo().quiesced;
					const state = await nativeSkills(cwd, agentDir, change, valid);
					if (!valid()) throw Error("Workspace changed");
					res.json(state);
				} finally { readers--; if (change) mutation = undefined; }
				return;
			}
			if (action === "preferences") {
				if (typeof req.body.enabled !== "boolean") throw Error("Invalid preference");
				const path=join(agentDir,"webui-extensions.json"), previous=readJson(path);mkdirSync(agentDir,{recursive:true});writeFileSync(`${path}.tmp`,JSON.stringify({...previous,autoCheck:req.body.enabled}),{mode:0o600});renameSync(`${path}.tmp`,path);res.json({autoCheck:req.body.enabled});return;
			}
			if (action === "search") { res.json(await browseCatalog(String(req.body.query ?? ""),String(req.body.type ?? ""),String(req.body.sort ?? ""), Number(req.body.page) || 1)); return; }
			if (action === "details") { res.json(await previewSource(validateSource(req.body.source,cwd))); return; }
			if (action === "preview") {
				const preview = { ...await previewSource(validateSource(req.body.source,cwd)), ticket: randomUUID() };
				if (tickets.size >= 64) tickets.delete(tickets.keys().next().value!);
				tickets.set(preview.ticket, { cwd,clientId,until: Date.now()+1200000,preview }); res.json(preview); return;
			}
			if (action === "job") { const job = jobs.get(req.body.id); if (!job || job.clientId !== clientId || job.cwd !== cwd) throw Error("Operation not found"); res.json(job); return; }
			if (action === "start") {
				if (mutation) throw Error("Package manager is busy; retry shortly");
				const op = req.body.operation as ExtensionOperation;
				if (!op || !["install","remove","toggle","update","update-all","unpin","move"].includes(op.action) || op.scope && !["user","project"].includes(op.scope) || op.action === "toggle" && typeof op.enabled !== "boolean") throw Error("Invalid operation");
				let source: string | undefined;
				if (op.action === "install") {
					const ticket = tickets.get(op.ticket ?? "");
					if (!ticket || ticket.cwd !== cwd || ticket.clientId !== clientId || ticket.until < Date.now()) throw Error("Install preview expired; review the source again");
					source = ticket.preview.source;
					if (op.pin && ticket.preview.canPin) source = `${sourceInfo(source).unpinned}@${ticket.preview.version}`;
					tickets.delete(op.ticket!);
				}
				const id = randomUUID(), job = { id,phase: "running" as const,log: "",cwd,clientId } as ExtensionJob & { cwd:string;clientId:string };
				if (jobs.size >= 32) jobs.delete(jobs.keys().next().value!); jobs.set(id,job); mutation=id;
				void Promise.allSettled([...pendingReads.values()]).then(() => runWorker(
					{ cwd, agentDir, action: "mutate", operation: op, source, version: req.body.version },
					line => { job.log = (job.log + line + "\n").slice(-128000); },
					result => { (job.results ??= []).push(result); },
				)).then(state => {
					states.delete(cwd);
					job.results = state.updateResults;
					const failures = job.results?.filter(result => result.status === "error").length ?? 0;
					job.phase = failures ? job.results?.some(result => result.status === "updated" || result.status === "warning" || result.status === "unchanged" || !!result.to && result.from !== result.to) ? "partial" : "error" : "done";
				}, error => {
					states.delete(cwd);
					job.phase = job.results?.some(result => result.status === "updated" || !!result.to && result.from !== result.to) ? "partial" : "error";
					job.error = error.message;
					job.log = (job.log + `\n${error.message}`).slice(-128000);
				}).finally(() => { mutation = undefined; });
				res.json(job); return;
			}
			if (action !== "list" && action !== "check" && !["open-info","file","save-file","notes"].includes(action)) throw Error("Unknown action");
			if (mutation) throw Error("Package operation running");
			{
				const cached = states.get(cwd);
				const state = await readWorker(cwd, agentDir, action === "check" ? "check" : "list");
				if (cs.cwd !== cwd || cs.switchingWorkspace) throw Error("Workspace changed");
				if (["file","save-file","notes"].includes(action)) {
					const item = state.packages.find(p => p.id === req.body.id); if (!item) throw Error("Package unavailable");
					if (action === "notes") { res.json(item.kind === "npm" ? await packageReleaseNotes(sourceInfo(item.source).name) : { title: item.version ?? "", notes: [] }); return; }
					if (item.kind !== "file" || !item.trusted || !item.path || !/\.[cm]?[jt]s$/.test(item.path)) throw Error("Only trusted standalone extension files can be edited here");
					const path = realpathSync(item.path), info = statSync(path); if (!info.isFile() || info.size > 512*1024) throw Error("Extension file exceeds editor limit (512 KB)");
					const raw = readFileSync(path), version = createHash("sha256").update(raw).digest("hex");
					if (action === "save-file") {
						if (mutation) throw Error("Package operation running");
						if (version !== req.body.version) throw Error("File changed externally; reopen before saving");
						if (typeof req.body.content !== "string" || Buffer.byteLength(req.body.content) > 512*1024) throw Error("Invalid extension content");
						const temp = `${path}.${randomUUID()}.tmp`; writeFileSync(temp,req.body.content,{mode:info.mode}); renameSync(temp,path); res.json({ saved:true });
					} else res.json({ content:new TextDecoder("utf-8",{fatal:true}).decode(raw),version });
					return;
				}
				if (action === "open-info") { const item = state.packages.find(p => p.id === req.body.id); if (!item?.path) throw Error("Installed path unavailable"); res.json({ absolute:item.path }); return; }
				if (action === "check") { if (states.size > 32) states.delete(states.keys().next().value!); states.set(cwd,state); }
				else if (cached?.version === state.version) { state.checkedAt=cached.checkedAt; for (const item of state.packages) { const old=cached.packages.find(p=>p.id===item.id); if (old?.version===item.version) Object.assign(item,{update:old?.update,latest:old?.latest,checkError:old?.checkError}); } }
				state.autoCheck=autoCheckEnabled(agentDir);
				if (background.size>32) background.delete(background.keys().next().value!);
				background.set(cwd,{agentDir,next:Math.max(Date.now()+60000,(state.checkedAt??0)+6*60*60*1000)});
				res.json(state);
			}
		} catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
	});
}
