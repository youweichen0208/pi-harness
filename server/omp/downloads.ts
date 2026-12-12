import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { redactNativeHtml, redactNativeJsonl } from "../native-export-redaction.js";
import type { SessionExportResult } from "../protocol.js";
import type { OmpChat } from "./chat.js";
import { isRecord } from "./framing.js";

const byteLimit = 64 * 1024 * 1024;
type Export = { id: string; path: string; name: string; used: boolean; timer: NodeJS.Timeout };

/** Download tokens are short-lived, single-use and scoped to one workbench and conversation. */
export class OmpDownloads {
	private records = new Map<string, Export>();
	private preparing = false;
	constructor(private dir: string) {}
	async prepare(chat: OmpChat, format: "jsonl" | "html", current: () => boolean): Promise<SessionExportResult> {
		if (this.preparing || chat.busy || !current()) throw Error("Conversation unavailable for export");
		this.preparing = true;
		const id = chat.identity.id, token = randomUUID(), path = join(this.dir, token + "." + format);
		try {
			const source = chat.identity.file;
			if (!source || (await stat(source)).size > byteLimit) throw Error("Transcript missing or too large");
			await mkdir(this.dir, { recursive: true, mode: 0o700 });
			if (format === "html") {
				await chat.command("export_html", { outputPath: path });
				await chmod(path, 0o600);
				if ((await stat(path)).size > byteLimit) throw Error("Export exceeds size limit");
				const { value } = redactNativeHtml(await readFile(path, "utf8"));
				await writeFile(path, value);
			} else {
				const { data } = await chat.command("get_entries");
				if (!isRecord(data) || !Array.isArray(data.entries)) throw Error("Invalid OMP history");
				const entries = new Map(data.entries.filter(isRecord).map(e => [e.id, e]));
				const branch = [];
				let leaf = data.leafId;
				while (typeof leaf === "string") {
					const entry = entries.get(leaf);
					if (!entry || branch.length >= entries.size) throw Error("Invalid OMP branch");
					branch.push(entry); leaf = entry.parentId;
				}
				const header = (await readFile(source, "utf8")).split("\n", 1)[0];
				const content = [header, ...branch.reverse().map(e => JSON.stringify(e))].join("\n");
				await writeFile(path, redactNativeJsonl(content).value, { mode: 0o600, flag: "wx" });
			}
			if (!current() || chat.busy) throw Error("Conversation changed during export");
			const name = "omp-session-" + id + "." + format;
			const timer = setTimeout(() => { void this.finish(token); }, 60_000);
			timer.unref();
			this.records.set(token, { id, path, name, timer, used: false });
			return { type: "session_export", conversationId: id, sessionId: id, token, name, format };
		} catch (error) { await rm(path, { force: true }); throw error; }
		finally { this.preparing = false; }
	}
	consume(conversation: string, session: string, token: string) {
		const row = this.records.get(token);
		if (!row || row.used || row.id !== conversation || conversation !== session) return;
		row.used = true; clearTimeout(row.timer);
		return { token, name: row.name, path: row.path };
	}
	async finish(token: string) {
		const row = this.records.get(token);
		if (row) { this.records.delete(token); clearTimeout(row.timer); await rm(row.path, { force: true }); }
	}
	async close() { await Promise.all([...this.records.keys()].map(token => this.finish(token))); }
}

export async function nativeToolText(chat: OmpChat, toolCallId: string) {
	if (!toolCallId || toolCallId.length > 2000) throw Error("Invalid tool call");
	const { data } = await chat.command("get_entries");
	if (!isRecord(data) || !Array.isArray(data.entries)) throw Error("Invalid OMP history");
	let declared = false;
	for (const entry of data.entries) {
		const message = isRecord(entry) && entry.type === "message" && entry.message;
		if (!isRecord(message) || !Array.isArray(message.content)) continue;
		if (message.role === "assistant" && message.content.some(block => isRecord(block) && block.type === "toolCall" && block.id === toolCallId)) declared = true;
		if (declared && message.role === "toolResult" && message.toolCallId === toolCallId) {
			return message.content.flatMap(block => isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n");
		}
	}
	throw Error("No output for this tool call");
}
