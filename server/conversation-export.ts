import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import { zipSync } from "fflate";
import { handoffStore } from "./handoff-store.js";
import { redactNativeHtml, redactNativeJsonl } from "./native-export-redaction.js";
import { redactExport, type RedactionSummary, type SecretCategory } from "./export-redaction.js";
import type { SessionExportLimits } from "./session-export.js";

/** Use the pinned SDK's offline exporters without starting archived sessions or loading extensions. */
export async function conversationBundle(dataDir: string, live: AgentSession, limits: SessionExportLimits, original: boolean) {
	const source = live.sessionFile;
	if (!source) throw Error("No transcript to export");
	const store = handoffStore(dataDir);
	const links = store.ancestors(source);
	const directory = await mkdtemp(join(dataDir, "exports", "bundle-"));
	const parts: Record<string, Uint8Array> = {};
	const counts: RedactionSummary = { counts: {}, replacements: 0 };
	let bytes = 0, sourceBytes = 0, entries = 0;
	const revision = createHash("sha256");
	function add(name: string, raw: string, redacted: ReturnType<typeof redactExport<string>>) {
		const buffer = Buffer.from(original ? raw : redacted.value);
		bytes += buffer.length;
		if (bytes > limits.outputBytes) throw Error("Conversation export exceeds output limit");
		parts[name] = buffer;
		revision.update(name).update(raw);
		counts.replacements += redacted.summary.replacements;
		for (const [key, count] of Object.entries(redacted.summary.counts)) {
			const category = key as SecretCategory;
			counts.counts[category] = (counts.counts[category] ?? 0) + count;
		}
	}
	try {
		const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
		const html = await import(new URL("./core/export-html/index.js", sdk).href);
		const jsonl = await import(new URL("./core/session-export.js", sdk).href);
		const index = [];
		for (const [i, file] of [...links.map(link => link.source), source].entries()) {
			sourceBytes += (await stat(file)).size;
			if (sourceBytes > limits.sourceBytes) throw Error("Conversation exceeds input limit");
			const manager = file === source ? live.sessionManager : SessionManager.open(file);
			entries += manager.getEntries().length;
			if (entries > limits.entries) throw Error("Conversation exceeds entry limit");
			const prefix = "sessions/" + String(i + 1).padStart(4, "0");
			const link = links[i];
			if (link) {
				manager.branch(link.leaf);
				const markdown = store.markdown(link);
				add(prefix + "/handoff.md", markdown, redactExport(markdown));
			}
			const path = join(directory, "session.html");
			if (file === source) await live.exportToHtml(path);
			else await html.exportSessionToHtml(manager, undefined, path);
			if ((await stat(path)).size + bytes > limits.outputBytes) throw Error("Conversation export exceeds output limit");
			const document = await readFile(path, "utf8");
			add(prefix + "/session.html", document, redactNativeHtml(document));
			const branch: string = jsonl.serializeSessionBranch(manager);
			add(prefix + "/session.jsonl", branch, redactNativeJsonl(branch));
			index.push({ sessionId: manager.getSessionId(), leaf: manager.getLeafId(), directory: prefix });
		}
		const manifest = JSON.stringify(index, null, 2);
		add("index.json", manifest, redactExport(manifest));
		return { value: zipSync(parts, { level: 0 }), summary: counts, digest: revision.digest("hex") };
	} finally { await rm(directory, { recursive: true, force: true }); }
}
