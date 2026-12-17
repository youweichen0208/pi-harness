import type { Express, Request } from "express";
import type { OmpWorkbench } from "./omp/workbench.js";
import type { NotebookRunEvent, NotebookRunResult, ProjectWorkspaceCatalog } from "./protocol.js";
import { WikiHistoryError } from "./wiki-deletion.js";
import { WikiService, WikiConflictError, wikiPath } from "./wiki-service.js";
import { notebookKernels } from "./notebook-kernel.js";
import { dirname } from "node:path";
import { statSync } from "node:fs";
import { extname, basename } from "node:path";

/** Wiki uses the same authenticated client and original SDK session as chat. */
export function installWikiRoutes(app: Express, service: () => { get(id: string): OmpWorkbench | undefined; quiesceInfo(): { quiesced: boolean } }, dataDir: string, originAllowed: (req: Request) => boolean, projects: () => ProjectWorkspaceCatalog, sharedWiki?: WikiService) {
	const seen = new Set<string>();
	const notebooks = notebookKernels(dirname(dataDir));
	const wiki = sharedWiki ?? new WikiService(dataDir);
	app.post("/api/wiki", async (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		if (!originAllowed(req) || !req.is("application/json")) { res.status(403).json({ error: "Forbidden" }); return; }
		const { clientId, cwd, action, path, query, text, version, id, undo, conversationId, requestId, offset, kind } = req.body ?? {};
		if (![clientId, cwd, action].every(v => typeof v === "string")) { res.status(400).json({ error: "Invalid request" }); return; }
		const cs = service().get(clientId);
		if (!cs || cs.switchingWorkspace || cs.cwd !== cwd) { res.status(409).json({ error: "Workspace unavailable" }); return; }
		const source = cs.conversationId;
		const valid = () => !cs.switchingWorkspace && cs.cwd === cwd && cs.conversationId === source;
		try {
			let result: unknown;
			if (action.startsWith("chat-") || action === "new-conversation") {
				if (action === "chat-projects") { res.json(projects()); return; }
				if (action === "chat-validate-project") {
					if (!cs.activeIsWiki || conversationId !== cs.conversationId) throw new Error("Conversation changed");
					const group = projects().workspaces.find(item => item.id === req.body.workspaceId);
					if (!group || typeof path !== "string" || !group.paths.includes(path) || !statSync(path).isDirectory()) throw new Error("Project unavailable");
					res.json({ workspaceId: group.id, workspaceName: group.name, path, name: basename(path) }); return;
				}
				res.json(await cs.wikiRequest(req.body)); return;
			}
			if (action.startsWith("notebook-")) {
				if (typeof path !== "string" || !/\.(?:ipynb|md|markdown)$/i.test(path)) throw new Error("Invalid notebook");
				const file = wikiPath(cwd, path);
				if (action !== "notebook-close" && (!cs.activeIsWiki || cs.conversationId !== conversationId || !statSync(file).isFile() || service().quiesceInfo().quiesced)) throw new Error("Notebook unavailable");
				if (typeof req.body.kernelId !== "string" || req.body.kernelId.length > 128) throw new Error("Invalid kernel identifier");
				const key = JSON.stringify([clientId, conversationId, file, req.body.kernelId]);
				if (action === "notebook-run") {
					if (cs.activeDocument !== path) throw new Error("Active notebook changed");
					if (typeof requestId !== "string" || requestId.length > 128 || seen.has(requestId)) throw new Error("Invalid or repeated execution");
					seen.add(requestId);
					if (seen.size > 4096) seen.delete(seen.values().next().value!);
					res.type("application/x-ndjson");
					const emit = (message: NotebookRunEvent) => { if (!res.destroyed) res.write(JSON.stringify(message) + "\n"); };
					try { const result = await notebooks.request(key, file, action, req.body.code, output => emit({output})); emit({result: result as NotebookRunResult}); }
					catch (e) { emit({error: (e as Error).message}); }
					res.end();
				} else res.json(await notebooks.request(key, file, action, req.body.code));
				return;
			}
			switch (action) {
				case "open-info": { if (typeof path !== "string") throw new Error("Invalid path"); const absolute = wikiPath(cwd, path); if (!statSync(absolute).isFile()) throw new Error("Not a file"); result = { absolute }; break; }
				case "state": result = await wiki.state(cwd); break;
				case "directory": if (typeof path !== "string") throw new Error("Invalid path"); result = await wiki.directory(cwd, path, offset); break;
				case "document-content": if (typeof path !== "string") throw new Error("Invalid path"); result = await wiki.documentContent(cwd, path); break;
				case "document-references": if (typeof path !== "string") throw new Error("Invalid path"); result = await wiki.documentReferences(cwd, path); break;
				case "document": if (typeof path !== "string") throw new Error("Invalid path"); result = await wiki.document(cwd, path); break;
				case "change": if (typeof path !== "string" || typeof id !== "string") throw new Error("Invalid change"); result = wiki.change(cwd, id, path); break;
				case "search": if (typeof query !== "string") throw new Error("Invalid query"); result = await wiki.search(cwd, query, req.body.scope === "name" || req.body.scope === "body" ? req.body.scope : "all"); break;
				case "refresh": wiki.invalidate(cwd); result = await wiki.state(cwd, true); break;
				case "write":
					if (service().quiesceInfo().quiesced || cs.running) throw new Error("Wait for the current request to finish");
					if (![path, text, version].every(v => typeof v === "string")) throw new Error("Invalid save request");
					wiki.write(cwd, path, text, version); result = await wiki.documentContent(cwd, path); break;
				case "create-file":
					if (service().quiesceInfo().quiesced || cs.running) throw new Error("Wait for the current request to finish");
					if (typeof path !== "string" || conversationId !== cs.conversationId) throw new Error("Invalid create request");
					result = wiki.createFile(cwd, path); break;
				case "create-directory":
					if (service().quiesceInfo().quiesced || cs.running) throw new Error("Wait for the current request to finish");
					if (typeof path !== "string" || conversationId !== cs.conversationId) throw new Error("Invalid create request");
					result = wiki.createDirectory(cwd, path); break;
				case "delete-preview":
				case "delete-entry":
					if (service().quiesceInfo().quiesced || cs.running) throw new Error("Wait for the current request to finish");
					if (typeof path !== "string" || !["file", "directory"].includes(kind) || conversationId !== cs.conversationId) throw new Error("Invalid delete request");
					if (version !== undefined && typeof version !== "string") throw new Error("Invalid deletion version");
					result = action === "delete-preview" ? wiki.deletionPreview(cwd, path, kind) : wiki.deleteEntry(cwd, path, kind, version); break;
				case "restore":
					if (service().quiesceInfo().quiesced || cs.running) throw new Error("Wait for the current request to finish");
					if (typeof id !== "string" || typeof undo !== "boolean" || (path !== undefined && typeof path !== "string")) throw new Error("Invalid undo request");
					wiki.restore(cwd, id, undo, path, req.body.asCopy === true); result = await wiki.state(cwd); break;
				case "prompt": {
					if (service().quiesceInfo().quiesced || cs.running) throw new Error("Wait for the current request to finish");
					if (typeof text !== "string" || !text.trim() || text.length > 100000 || typeof requestId !== "string" || conversationId !== cs.conversationId) throw new Error("Invalid Wiki request");
					const ok = await cs.prompt({ type: "prompt", text, requestId, target: { cwd, conversationId, sessionId: conversationId } });
					if (!ok) throw Error("OMP rejected the request");
					result = { accepted: true }; break;
				}
				default: throw new Error("Unknown Wiki action");
			}
			if (cs.switchingWorkspace || cs.cwd !== cwd || (["prompt", "write", "restore", "create-file", "create-directory", "delete-entry"].includes(action) && !valid())) { res.status(409).json({ error: "Workspace changed" }); return; }
			res.json(result);
		} catch (error) {
			const code = error instanceof WikiConflictError ? "version_conflict" : error instanceof WikiHistoryError ? error.code : undefined;
			res.status(code === "version_conflict" || code === "restore_exists" || (code === "deletion_changed" && version !== undefined) ? 409 : 400).json({ error: (error as Error).message, code });
		}
	});
	app.get("/api/wiki-media", (req, res) => {
		try {
			if (!originAllowed(req)) { res.sendStatus(403); return; }
			const { clientId, cwd, path } = req.query;
			if (![clientId, cwd, path].every(v => typeof v === "string")) { res.sendStatus(400); return; }
			const cs = service().get(clientId as string);
			if (!cs || cs.switchingWorkspace || cs.cwd !== cwd) { res.sendStatus(409); return; }
			const absolute = wikiPath(cwd as string, path as string);
			if (!statSync(absolute).isFile()) { res.sendStatus(404); return; }
			res.setHeader("Cache-Control", "no-store");
			res.setHeader("X-Content-Type-Options", "nosniff");
			if (req.query.download === "1") res.download(absolute);
			else if ([".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".svg"].includes(extname(absolute).toLowerCase())) {
				res.setHeader("Content-Security-Policy", "sandbox"); res.sendFile(absolute);
			} else res.sendStatus(400);
		} catch { res.sendStatus(404); }
	});
	return () => notebooks.close();
}
