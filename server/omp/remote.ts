import { embeddedBrowser } from "../embedded-browser.js";
import { desktopControl, desktopGrant, desktopSupported, toggleDesktop } from "../desktop-control.js";
import { getDocumentSettings, updateDocumentSettings } from "../document-extension-settings.js";
import { revokeGlobalBrowserRequests } from "../embedded-browser.js";
import { randomUUID } from "node:crypto";
import { acquireRemoteExecution, registerRemoteContext } from "../remote-context.js";
import { commandPolicy } from "../node-command-policy.js";
import { startRemoteExecution } from "../remote-execution.js";
import type { ServerMessage } from "../protocol.js";
import { isRecord } from "./framing.js";
import type { OmpFrame } from "./transport.js";

export const remoteExecTool = {
	name: "remote_exec", label: "Remote execution", loadMode: "discoverable" as const,
	description: "Execute one command on the saved SSH node associated by the user. The cwd is independent for each call. Changes require user approval.",
	parameters: { type: "object", required: ["command"], additionalProperties: false, properties: { command: { type: "string" }, cwd: { type: "string" }, timeout: { type: "number", minimum: 1, maximum: 7200 } } },
};
type Dialog = Extract<ServerMessage, { type: "dialog" }>;
export class OmpRemote {
	readonly principal = {};
	private unregister: () => void;
	private calls = new Map<string, AbortController>();
	private approvals = new Map<string, { dialog: Dialog; answer: (ok: boolean) => void }>();
	private desktop?: ReturnType<typeof desktopControl>;
	private browser?: ReturnType<typeof embeddedBrowser>;
	private owner = { getSessionId: () => this.conversation };
	constructor(client: string, private conversation: string, private emit: (event: ServerMessage) => void, active: () => boolean, private vision: () => boolean) {
		if (process.send && process.env.PI_EMBEDDED_BROWSER === "1" && process.env.PI_WEB_DESKTOP_CLIENT_ID === client) {
			this.browser = embeddedBrowser(client, global => global || active() ? conversation + "/" + conversation : undefined);
			if (desktopSupported()) this.desktop = desktopControl(this.owner, () => getDocumentSettings().desktopDefaultEnabled);
		}
		this.unregister = registerRemoteContext(this.principal, client, () => conversation);
	}
	get tools() {
		const desktop = [this.browser, this.desktop].flatMap(t => t ? [{
			name: t.name, label: t.label, parameters: { ...t.parameters },
			description: t === this.browser ? [t.description, ...t.promptGuidelines ?? []].join(" ") : t.description,
			loadMode: t === this.browser ? "essential" as const : "discoverable" as const,
		}] : []);
		return [remoteExecTool, ...desktop];
	}
	get permissions() {
		if (!this.browser) return undefined;
		const grant = desktopGrant(this.owner);
		return { browserGlobal: getDocumentSettings().browserGlobalEnabled, desktop: !!this.desktop && !!grant.controller, version: grant.version };
	}
	permission(key: "browserGlobal" | "desktop", enabled: boolean, version: string) {
		if (!this.browser || typeof enabled !== "boolean" || desktopGrant(this.owner).version !== version) throw Error("Desktop permission unavailable");
		if (key === "desktop" && this.desktop) toggleDesktop(this.owner, enabled, version);
		else if (key === "browserGlobal") { updateDocumentSettings({ browserGlobalEnabled: enabled }); if (!enabled) revokeGlobalBrowserRequests(); }
		else throw Error("Unknown desktop permission");
	}
	close() {
		this.unregister();
		for (const c of this.calls.values()) c.abort();
	}
	replay(send: (message: ServerMessage) => void) { for (const { dialog } of this.approvals.values()) send(dialog); }
	answer(id: string, value: unknown) {
		const approval = this.approvals.get(id);
		if (!approval) return false;
		approval.answer(value === true); return true;
	}
	private confirm(command: string, signal: AbortSignal) {
		signal.throwIfAborted();
		const id = randomUUID(), conversationId = this.conversation;
		const dialog: Dialog = { type: "dialog", source: "SSH", id, conversationId, kind: "confirm", title: "SSH", args: [command] };
		return new Promise<boolean>(resolve => {
			const abort = () => answer(false);
			const timer = setTimeout(abort, 120_000);
			const answer = (ok: boolean) => {
				this.approvals.delete(id); clearTimeout(timer); signal.removeEventListener("abort", abort);
				this.emit({ type: "dialog_closed", conversationId, id }); resolve(ok);
			};
			this.approvals.set(id, { dialog, answer }); signal.addEventListener("abort", abort, { once: true }); this.emit(dialog);
		});
	}
	handle(frame: OmpFrame, reply: (frame: OmpFrame) => void) {
		if (frame.type === "host_tool_cancel") { this.calls.get(String(frame.targetId))?.abort(); return true; }
		if (frame.type !== "host_tool_call" || typeof frame.id !== "string") return false;
		const id = frame.id, controller = new AbortController();
		if (this.calls.has(id)) return true;
		this.calls.set(id, controller);
		const run = async () => {
			const args = frame.arguments;
			const desktop = [this.desktop, this.browser].find(t => t && t.name === frame.toolName);
			if (desktop) return { native: await desktop.invoke(id, args, controller.signal, this.vision()), isError: false };
			if (frame.toolName !== remoteExecTool.name || !isRecord(args) || typeof args.command !== "string" || !args.command.trim() || args.command.length > 32768 ||
				(args.cwd !== undefined && (typeof args.cwd !== "string" || !args.cwd.startsWith("/") || args.cwd.includes("\0"))) ||
				(args.timeout !== undefined && (typeof args.timeout !== "number" || !Number.isFinite(args.timeout) || args.timeout < 1 || args.timeout > 7200))) throw Error("Invalid or unauthorized SSH tool request");
			const lease = await acquireRemoteExecution(this.principal);
			if (!commandPolicy(args.command).readOnly && !await this.confirm(args.command, controller.signal)) throw Error("Remote command denied");
			// The SSH channel supplies a rolling snapshot. Send only the latest
			// one to OMP, which owns the tool call ID and UI progress events.
			let output = "", timer: NodeJS.Timeout | undefined;
			const update = (snapshot: string) => {
				if (controller.signal.aborted) return;
				output = snapshot;
				timer ??= setTimeout(() => {
					timer = undefined;
					if (controller.signal.aborted) return;
					try {
						lease.assertCurrent();
						reply({ type: "host_tool_update", id, partialResult: { content: [{ type: "text", text: output.slice(-64000) }] } });
					} catch { /* Connection or grant expired. Never replay a partial result. */ }
				}, 100).unref();
			};
			try {
				const job = await startRemoteExecution(lease, typeof args.cwd === "string" ? args.cwd : lease.cwd, args.command, typeof args.timeout === "number" ? args.timeout : 7200, update, controller.signal);
				const result = await job.finished;
				return { isError: result.state !== "done" || !!result.exitCode, text: JSON.stringify(result) };
			} finally {
				clearTimeout(timer);
			}
		};
		void run().catch(error => ({ isError: true, text: (error as Error).message })).then(value => {
			if (!controller.signal.aborted) reply({ type: "host_tool_result", id, isError: value.isError, result: "native" in value ? value.native : { content: [{ type: "text", text: value.text }] } });
		}).catch(() => {}).finally(() => this.calls.delete(id));
		return true;
	}
}
