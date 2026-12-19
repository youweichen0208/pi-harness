import { embeddedBrowser, revokeGlobalBrowserRequests } from "../embedded-browser.js";
import { desktopControl, desktopGrant, desktopSupported, toggleDesktop } from "../desktop-control.js";
import { getDocumentSettings, updateDocumentSettings } from "../document-extension-settings.js";
import { randomUUID } from "node:crypto";
import { acquireRemoteExecution, registerRemoteContext, remoteAssociation } from "../remote-context.js";
import { commandPolicy } from "../node-command-policy.js";
import { startRemoteExecution } from "../remote-execution.js";
import type { ServerMessage } from "../protocol.js";
import { answer, type HostBridge, type ToolReply } from "./host-tools.js";
import type { HostIdentity } from "./identity.js";

const desktopDefault = () => getDocumentSettings().desktopDefaultEnabled;

export const remoteExecTool = {
	name: "remote_exec", label: "Remote execution",
	description: "Execute one command on the saved SSH node associated by the user. The cwd is independent for each call. Changes require user approval.",
	parameters: { type: "object", required: ["command"], additionalProperties: false, properties: { command: { type: "string" }, cwd: { type: "string" }, timeout: { type: "number", minimum: 1, maximum: 7200 } } },
};
type Dialog = Extract<ServerMessage, { type: "dialog" }>;
export class ChatHost implements HostBridge {
	readonly id = randomUUID();
	readonly principal = {};
	private unregister: () => void;
	private lifetime = new AbortController();
	private approvals = new Map<string, { dialog: Dialog; answer: (ok: boolean) => void }>();
	private desktop?: ReturnType<typeof desktopControl>;
	private browser?: ReturnType<typeof embeddedBrowser>;
	private owner = { getSessionId: () => this.id };
	constructor(private client: string, private conversation: string, private emit: (event: Dialog | Extract<ServerMessage, { type: "dialog_closed" }>) => void,
		active: () => boolean, private vision: () => boolean, private authorized: (who: HostIdentity) => boolean,
		private progress: (id: string, text: string) => void) {
		if (process.send && process.env.PI_EMBEDDED_BROWSER === "1" && process.env.PI_WEB_DESKTOP_CLIENT_ID === client) {
			this.browser = embeddedBrowser(client, global => global || active() ? conversation + "/" + this.id : undefined);
			if (desktopSupported()) this.desktop = desktopControl(this.owner, desktopDefault);
		}
		this.unregister = registerRemoteContext(this.principal, client, () => conversation, this.id);
	}
	get tools() {
		const desktop = [this.browser, this.desktop].flatMap(t => t ? [{
			name: t.name, label: t.label, parameters: { ...t.parameters, additionalProperties: false },
			description: t === this.browser ? [t.description, ...t.promptGuidelines ?? []].join(" ") : t.description,
		}] : []);
		return [{ ...remoteExecTool, defaultActive: !!remoteAssociation(this.principal) }, ...desktop];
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
		this.lifetime.abort();
		if (this.desktop) desktopGrant(this.owner).controller?.abort();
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
	async execute(name: string, id: string, args: Record<string, unknown>, who: HostIdentity, call: AbortSignal): Promise<ToolReply> {
		const signal = AbortSignal.any([call, this.lifetime.signal]);
		signal.throwIfAborted();
		if (who.entryType !== "chat" || who.clientId !== this.client || who.sessionId !== this.conversation ||
			!this.authorized(who)) throw Error("Chat permission expired");
		const desktop = [this.desktop, this.browser].find(t => t?.name === name);
		if (desktop) {
			if (args.action === "view" && !this.vision()) throw Error("The selected model does not accept images");
			return await desktop.invoke(id, args, signal, this.vision()) as ToolReply;
		}
		if (name !== remoteExecTool.name || typeof args.command !== "string" || !args.command.trim() || args.command.length > 32768 ||
			(args.cwd !== undefined && (typeof args.cwd !== "string" || !args.cwd.startsWith("/") || /[\0\r\n]/.test(args.cwd))) ||
			(args.timeout !== undefined && (typeof args.timeout !== "number" || !Number.isFinite(args.timeout) || args.timeout < 1 || args.timeout > 7200)))
			throw Error("Invalid or unauthorized SSH tool request");
		const lease = await acquireRemoteExecution(this.principal);
		if (!commandPolicy(args.command).readOnly && !await this.confirm(args.command, signal)) throw Error("Remote command denied");
		signal.throwIfAborted();
		lease.assertCurrent();
		let output = "", timer: NodeJS.Timeout | undefined;
		const update = (snapshot: string) => {
			if (signal.aborted) return;
			output = snapshot.slice(-64000);
			timer ??= setTimeout(() => {
				timer = undefined;
				if (signal.aborted || !this.authorized(who)) return;
				try {
					lease.assertCurrent();
					this.progress(id, output);
				} catch { /* Discard a partial result once its grant expires. */ }
			}, 100).unref();
		};
		try {
			const job = await startRemoteExecution(lease, args.cwd ?? lease.cwd, args.command, args.timeout ?? 7200, update, signal);
			const result = await job.finished;
			if (result.state !== "done" || result.exitCode) throw Error(JSON.stringify(result));
			return answer(result);
		} finally { clearTimeout(timer); }
	}
}
