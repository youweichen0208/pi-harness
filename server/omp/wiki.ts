import { createKnowledgeSourceReader } from "../knowledge-source-reader.js";
import { realpathSync, statSync } from "node:fs";
import { relative } from "node:path";
import type { SessionBinding } from "./session.js";
import type { OmpFrame } from "./transport.js";
import { isRecord } from "./framing.js";
import { WikiService, wikiPath } from "../wiki-service.js";
import { isWikiDocumentPath, wikiRestrictedPath } from "../wiki-links.js";

const text = { type: "string" };
const allowed = {
	wiki_list_documents: { description: "List documents in the current Wiki directory. Paths are relative to the authorized library.", properties: { path: text }, required: [] },
	wiki_search: { description: "Search the authorized Wiki for text.", properties: { query: text }, required: ["query"] },
	wiki_read: { description: "Read a document and its current version in the authorized Wiki.", properties: { path: text }, required: ["path"] },
	wiki_write: { description: "Replace an existing Wiki document using the version obtained from wiki_read.", properties: { path: text, text, version: text }, required: ["path", "text", "version"] },
};
const tools: SessionBinding["tools"] = Object.entries(allowed).map(([name, spec]) => ({
	name, label: name, description: spec.description, loadMode: "essential", parameters: { type: "object", properties: spec.properties, required: spec.required, additionalProperties: false },
}));

/** Resolve decoded resource segments against the captured library, including symlinks. */
export function wikiResourcePath(cwd: string, value: unknown, directory = false) {
	if (directory && (value === undefined || value === "")) return "";
	if (typeof value !== "string" || !value || value.length > 4096 || wikiRestrictedPath(value)) throw Error("Invalid Wiki resource path");
	const absolute = realpathSync(wikiPath(cwd, value));
	const name = relative(realpathSync(cwd), absolute).replaceAll("\\", "/");
	if (name.split("/").some(p => p.startsWith(".")) || !(directory ? statSync(absolute).isDirectory() : isWikiDocumentPath(name) && statSync(absolute).isFile())) throw Error("Wiki resource unavailable");
	return name;
}

// Check the resolved target, but keep the requested path so WikiService can enforce link previews.
function toolDocumentPath(cwd: string, value: unknown) {
	if (typeof value !== "string") throw Error("Invalid Wiki resource path");
	wikiResourcePath(cwd, value);
	return value;
}

export class WikiCapabilities {
	private source?: { reader: Awaited<ReturnType<typeof createKnowledgeSourceReader>>; authorized: () => boolean };
	get tools(): SessionBinding["tools"] {
		return [...tools, ...this.source?.reader.tools.map(({ name, label, description, parameters }) => ({ name, label, description, parameters: { ...parameters }, loadMode: "essential" as const })) ?? []];
	}
	async selectSource(root?: string, authorized?: () => boolean) {
		this.source = undefined;
		if (!root) return;
		if (!authorized?.()) throw Error("Wiki project unavailable");
		const reader = await createKnowledgeSourceReader(root);
		if (!authorized()) throw Error("Wiki project authorization expired");
		this.source = { reader, authorized };
	}
	revokeSource() { this.source = undefined; }
	readonly schemes = [{ scheme: "wiki", description: "Read a document from this session's Wiki library. Append ?version=<sha256> from a read to replace an existing document.", writable: true }];
	private calls = new Map<string, AbortController>();
	private active = true;
	constructor(private wiki: WikiService, private cwd: string, private id: string) {}
	close() {
		this.active = false;
		for (const controller of this.calls.values()) controller.abort();
		this.calls.clear();
	}
	private async run(frame: OmpFrame, signal: AbortSignal) {
		signal.throwIfAborted();
		if (frame.type === "host_uri_request") {
			const prefix = "wiki://" + this.id + "/";
			if (typeof frame.url !== "string" || !frame.url.startsWith(prefix)) throw Error("Wiki URI access denied");
			const [raw, query, extra] = frame.url.slice(prefix.length).split("?");
			if (extra !== undefined || /[#\\]/.test(raw) || /%(?:2f|5c|25)/i.test(raw)) throw Error("Invalid Wiki URI");
			const path = toolDocumentPath(this.cwd, decodeURIComponent(raw));
			if (frame.operation === "write") {
				const version = /^version=([a-f0-9]{64})$/.exec(query ?? "")?.[1];
				if (!version || typeof frame.content !== "string" || Buffer.byteLength(frame.content) > 524288) throw Error("Wiki URI write requires an observed version and bounded UTF-8 text");
				signal.throwIfAborted();
				this.wiki.write(this.cwd, path, frame.content, version, { sessionId: this.id, conversationId: this.id, requestId: String(frame.id) });
				return {};
			}
			if (frame.operation !== "read" || query !== undefined) throw Error("Invalid Wiki URI operation");
			const doc = await this.wiki.documentContent(this.cwd, path);
			if (doc.text === undefined || Buffer.byteLength(doc.text) > 524288) throw Error("Wiki resource too large or unreadable");
			return { content: doc.text, contentType: "text/plain", immutable: false, notes: ["version=" + doc.version] };
		}
		const name = frame.toolName, args = frame.arguments;
		if (typeof name === "string" && name.startsWith("source_")) {
			const grant = this.source;
			if (!grant?.authorized()) throw Error("Wiki project authorization expired");
			const result = await grant.reader.call(name, String(frame.toolCallId), args, signal);
			if (grant !== this.source || !grant.authorized()) throw Error("Wiki project authorization expired");
			return { result };
		}
		if (typeof name !== "string" || !Object.hasOwn(allowed, name) || !isRecord(args)) throw Error("Wiki tool access denied");
		const spec = allowed[name as keyof typeof allowed];
		if (Object.keys(args).some(k => !Object.hasOwn(spec.properties, k) || typeof args[k] !== "string") || spec.required.some(k => typeof args[k] !== "string")) throw Error("Invalid Wiki tool parameters");
		let result: unknown;
		if (name === "wiki_list_documents") {
			const page = await this.wiki.directory(this.cwd, wikiResourcePath(this.cwd, args.path, true));
			result = page.entries.filter(e => !e.path.split("/").some(p => p.startsWith(".")) && (e.kind === "directory" || isWikiDocumentPath(e.path))).map(e => ({ path: e.path, kind: e.kind }));
		} else if (name === "wiki_search") {
			if (typeof args.query !== "string" || !args.query.trim() || args.query.length > 200) throw Error("Invalid Wiki search");
			const found = await this.wiki.search(this.cwd, args.query);
			result = found.results.filter(hit => { try { return !!wikiResourcePath(this.cwd, hit.path); } catch { return false; } });
		} else {
			const path = toolDocumentPath(this.cwd, args.path);
			if (name === "wiki_read") {
				const doc = await this.wiki.documentContent(this.cwd, path);
				if (doc.text === undefined || Buffer.byteLength(doc.text) > 524288) throw Error("Wiki document too large or unreadable");
				result = { path, version: doc.version, text: doc.text, editable: doc.editable };
			} else {
				if (typeof args.version !== "string" || !/^[a-f0-9]{64}$/.test(args.version) || typeof args.text !== "string" || Buffer.byteLength(args.text) > 524288) throw Error("Invalid Wiki write");
				signal.throwIfAborted();
				this.wiki.write(this.cwd, path, args.text, args.version, { sessionId: this.id, conversationId: this.id, requestId: String(frame.toolCallId) });
				result = { path, written: true };
			}
		}
		return { result: { content: [{ type: "text", text: JSON.stringify(result) }] } };
	}
	handle(frame: OmpFrame, reply: (frame: OmpFrame) => void) {
		if (frame.type === "host_tool_cancel" || frame.type === "host_uri_cancel") { this.calls.get(String(frame.targetId))?.abort(); return true; }
		if (frame.type !== "host_tool_call" && frame.type !== "host_uri_request") return false;
		if (!this.active || typeof frame.id !== "string" || this.calls.has(frame.id)) return true;
		const id = frame.id, controller = new AbortController(), type = frame.type === "host_tool_call" ? "host_tool_result" : "host_uri_result";
		this.calls.set(id, controller);
		void this.run(frame, controller.signal).then(value => {
			if (!controller.signal.aborted) reply({ type, id, ...value });
		}, error => {
			if (!controller.signal.aborted) reply({ type, id, isError: true, error: (error as Error).message, ...(type === "host_tool_result" ? { result: { content: [{ type: "text", text: (error as Error).message }] } } : {}) });
		}).catch(() => {}).finally(() => this.calls.delete(id));
		return true;
	}
}
