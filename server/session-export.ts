import { writeTraceChain } from "./trace-chain-export.js";
import { conversationBundle } from "./conversation-export.js";
import { redactNativeHtml, redactNativeJsonl } from "./native-export-redaction.js";
import type { RedactionSummary } from "./export-redaction.js";
import { randomUUID, createHash } from "node:crypto";
import { chmod, mkdir, rm, stat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

import type { SessionExportResult } from "./protocol.js";
export type SessionExportFormat = SessionExportResult["format"];
export interface SessionExportDownload {
	token: string;
	clientId: string;
	conversationId: string;
	sessionId: string;
	path: string;
	name: string;
	format: SessionExportFormat;
	redaction: RedactionSummary;
}
interface ExportRecord extends SessionExportDownload {
	expiresAt: number;
	used: boolean;
	timer: NodeJS.Timeout;
}
export interface SessionExportLimits {
	sourceBytes: number;
	entries: number;
	outputBytes: number;
	ttlMs: number;
}
const DEFAULT_LIMITS: SessionExportLimits = {
	sourceBytes: 64 * 1024 * 1024,
	entries: 50_000,
	outputBytes: 200 * 1024 * 1024,
	ttlMs: 60_000,
};

export class SessionExportService {
	private readonly records = new Map<string, ExportRecord>();
	private readonly activeClients = new Set<string>();
	private disposed = false;

	constructor(
		private readonly dataDir: string,
		private readonly limits: SessionExportLimits = DEFAULT_LIMITS,
	) {}

	async create(
		clientId: string,
		conversationId: string,
		session: AgentSession,
		format: SessionExportFormat,
		owned: () => boolean,
		confirmOriginal?: (summary: RedactionSummary) => Promise<boolean>,
		reportTrace?: (id: string, current: boolean) => Record<string, unknown>,
	): Promise<SessionExportDownload> {
		if (this.disposed || !owned()) throw new Error("Export conversation unavailable");
		if (this.activeClients.has(clientId)) throw new Error("Another session export is already being prepared");
		this.activeClients.add(clientId);
		let outputPath: string | undefined;
		try {
			const revision = () => createHash("sha256").update(JSON.stringify({ entries: session.sessionManager.getEntries(), systemPrompt: session.systemPrompt, tools: session.getAllTools?.() })).digest("hex");
			const preparedRevision = confirmOriginal ? revision() : undefined;
			const traceChain = format === "trace-chain" || format === "trace-chain-html";
			if (!traceChain) {
				const entries = session.sessionManager.getEntries().length;
				if (entries > this.limits.entries) throw new Error(`Session has too many entries to export (${entries})`);
				const sessionFile = session.sessionFile;
				if (sessionFile) {
					try {
						const source = await stat(sessionFile);
						if (source.size > this.limits.sourceBytes) throw new Error("Session file is too large to export");
					} catch (error) {
						if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
					}
				}
			}
			if (this.disposed || !owned()) throw new Error("Export conversation unavailable");
			const directory = join(this.dataDir, "exports");
			await mkdir(directory, { recursive: true, mode: 0o700 });
			await chmod(directory, 0o700);
			const sessionId = session.sessionId;
			const traceFormat = format === "trace-chain-html" ? "html" : "json";
			const extension = traceChain ? traceFormat : format === "conversation" ? "zip" : format;
			outputPath = join(directory, `${randomUUID()}.${extension}`);
			let summary: RedactionSummary;
			if (traceChain) {
				if (!reportTrace) throw Error("Trace export unavailable");
				summary = await writeTraceChain(outputPath, this.dataDir, session.sessionFile, sessionId, traceFormat, reportTrace, this.limits.outputBytes, owned);
			} else if (format === "conversation") {
				const bundle = await conversationBundle(this.dataDir, session, this.limits, !!confirmOriginal);
				if (bundle.value.length > this.limits.outputBytes) throw Error("Conversation export exceeds output limit");
				if (confirmOriginal) {
					const start = performance.now();
					if (!await confirmOriginal(bundle.summary) || performance.now() - start > 60_000 || !owned() || this.disposed || revision() !== preparedRevision) throw Error("Original export cancelled or expired");
					const check = await conversationBundle(this.dataDir, session, this.limits, true);
					if (check.digest !== bundle.digest) throw Error("Conversation changed during confirmation");
				}
				await writeFile(outputPath, bundle.value, { flag: "wx", mode: 0o600 });
				summary = bundle.summary;
			} else {

				if (format === "html") await session.exportToHtml(outputPath);
				else session.exportToJsonl(outputPath);
				await chmod(outputPath, 0o600);
				const output = await stat(outputPath);
				if (!output.isFile() || output.size > this.limits.outputBytes) throw new Error("Exported file is too large to download");
				if (this.disposed || !owned()) throw new Error("Export conversation unavailable");
				const original = await readFile(outputPath, "utf8");
				const redacted = format === "html" ? redactNativeHtml(original) : redactNativeJsonl(original);
				if (Buffer.byteLength(redacted.value) > this.limits.outputBytes) throw new Error("Exported file is too large to download");
				if (confirmOriginal) {
					const digest = createHash("sha256").update(original).digest("hex");
					const confirmationStarted = performance.now();
					if (!await confirmOriginal(redacted.summary)) throw new Error("Original export cancelled");
					if (performance.now() - confirmationStarted > 60_000 || !owned() || this.disposed || revision() !== preparedRevision) throw new Error("Export content changed or confirmation expired; prepare a new export");
					if (createHash("sha256").update(await readFile(outputPath)).digest("hex") !== digest) throw new Error("Export content changed; prepare a new export");
				} else await writeFile(outputPath, redacted.value, { mode: 0o600 });
				summary = redacted.summary;
			}
			if (this.disposed || !owned()) throw new Error("Export conversation unavailable");
			const safeSession = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "session";
			const token = randomUUID();
			const record: ExportRecord = {
				token, clientId, conversationId, sessionId, path: outputPath,
				name: `pi-${traceChain ? "trace-chain" : "session"}-${safeSession}.${extension}`, format, redaction: summary,
				expiresAt: Date.now() + this.limits.ttlMs, used: false,
				timer: setTimeout(() => { void this.expire(token); }, this.limits.ttlMs),
			};
			record.timer.unref();
			this.records.set(token, record);
			const { token: downloadToken, clientId: owner, conversationId: conversation, sessionId: id, path, name, format: kind } = record;
			return { token: downloadToken, clientId: owner, conversationId: conversation, sessionId: id, path, name, format: kind, redaction: record.redaction };
		} catch (error) {
			if (outputPath) await rm(outputPath, { force: true }).catch(() => {});
			throw error;
		} finally {
			this.activeClients.delete(clientId);
		}
	}

	consume(clientId: string, conversationId: string, sessionId: string, token: string, owned: () => boolean): SessionExportDownload | undefined {
		const record = this.records.get(token);
		if (!record || record.used || record.clientId !== clientId || record.conversationId !== conversationId || record.sessionId !== sessionId || record.expiresAt <= Date.now() || !owned()) {
			if (record && (record.expiresAt <= Date.now() || !owned())) void this.expire(token);
			return undefined;
		}
		record.used = true;
		clearTimeout(record.timer);
		const { token: downloadToken, clientId: owner, conversationId: conversation, sessionId: id, path, name, format } = record;
		return { token: downloadToken, clientId: owner, conversationId: conversation, sessionId: id, path, name, format, redaction: record.redaction };
	}

	async finish(token: string): Promise<void> {
		const record = this.records.get(token);
		if (!record) return;
		this.records.delete(token);
		clearTimeout(record.timer);
		await rm(record.path, { force: true }).catch(() => {});
	}

	async invalidate(conversationId?: string): Promise<void> {
		await Promise.all([...this.records.values()]
			.filter(record => !conversationId || record.conversationId === conversationId)
			.map(record => this.expire(record.token)));
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		void this.invalidate();
	}

	private async expire(token: string): Promise<void> {
		await this.finish(token);
	}
}
