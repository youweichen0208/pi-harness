import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { redactNativeHtml, redactNativeJsonl } from "../native-export-redaction.js";
import type { SessionExportResult } from "../protocol.js";
import type { OmpChat } from "./chat.js";
import { nativeBranch, nativeEntryMessage, skillUserDraft } from "./native-messages.js";
import { isRecord } from "./framing.js";

const byteLimit = 64 * 1024 * 1024;
type Export = { id: string; path: string; name: string; used: boolean; timer: NodeJS.Timeout };

/** Download tokens are short-lived, single-use and scoped to one workbench and conversation. */
export class OmpDownloads {
	private records = new Map<string, Export>();
	private preparing = false;
	private generation = 0;
	constructor(private dir: string) {}
	async prepare(chat: OmpChat, format: "jsonl" | "html", current: () => boolean): Promise<SessionExportResult> {
		if (this.preparing || chat.busy || !current()) throw Error("Conversation unavailable for export");
		this.preparing = true;
		const generation = this.generation;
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
				const branch = nativeBranch(data);
				// OMP may reserve a title slot before the session header. get_entries
				// supplies neither record. Preserve both without copying other branches.
				const prefix = (await readFile(source, "utf8")).split("\n", 2);
				const first = JSON.parse(prefix[0]);
				const hasTitle = isRecord(first) && first.type === "title";
				const header = hasTitle && prefix[1] ? JSON.parse(prefix[1]) : first;
				if (!isRecord(header) || header.type !== "session" || header.id !== id) throw Error("Invalid OMP session header");
				const content = [...prefix.slice(0, hasTitle ? 2 : 1), ...branch.map(e => JSON.stringify(e))].join("\n");
				await writeFile(path, redactNativeJsonl(content).value, { mode: 0o600, flag: "wx" });
			}
			if (this.generation !== generation || !current() || chat.busy) throw Error("Conversation changed during export");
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
	/** Invalidate even a preparation still in flight if its chat is reselected.
	 * A transfer that has already started owns its file until HTTP cleanup. */
	async discardPending() {
		this.generation++;
		await Promise.all([...this.records].filter(([, row]) => !row.used).map(([token]) => this.finish(token)));
	}
	async close() {
		this.generation++;
		await Promise.all([...this.records.keys()].map(token => this.finish(token)));
	}
}

/** A download belongs to one rendered result on the selected branch.
 * A live result can precede its native entry ID. Older URLs with only a
 * call ID still work when there is a single unambiguous match. */
export async function nativeToolText(chat: OmpChat, toolCallId: string, resultId?: string) {
	if (!toolCallId || toolCallId.length > 2000) throw Error("Invalid tool call");
	const target = resultId && chat.state.messages.find(m => m.role === "toolResult" && m.id === resultId && m.toolCallId === toolCallId);
	if (resultId && !target) throw Error("Result unavailable");
	const { data } = await chat.command("get_entries");
	let declared: string | undefined;
	let output: string | undefined;
	for (const entry of nativeBranch(data)) {
		const message = nativeEntryMessage(entry);
		if (!isRecord(message)) continue;
		if (message.role === "user" || skillUserDraft(message) !== undefined) declared = undefined;
		if (!Array.isArray(message.content)) continue;
		if (message.role === "assistant") {
			const call = message.content.find(block => isRecord(block) && block.type === "toolCall" && block.id === toolCallId);
			if (isRecord(call) && typeof call.name === "string") declared = call.name;
		}
		if (!declared || message.role !== "toolResult" || message.toolCallId !== toolCallId) continue;
		if (message.toolName && message.toolName !== declared) continue;
		if (target && (target.entryId ? target.entryId !== entry.id : target.timestamp !== message.timestamp)) continue;
		if (output !== undefined) throw Error("Ambiguous tool result");
		output = message.content.flatMap(block => isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n");
	}
	if (output === undefined) throw Error("No output for this tool call");
	return output;
}
