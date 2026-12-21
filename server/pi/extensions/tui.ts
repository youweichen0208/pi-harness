import { connect, type Socket } from "node:net";
import { type ExtensionContext, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { receiveLines, sendLine } from "../tui-wire.js";

interface Config { sessionId: string; address: string; token: string }
type Response = { type: "bound" | "quit" };

class TerminalLink {
	private pipe?: Socket;
	private current?: ExtensionContext;
	private ended = false;
	constructor(readonly config: Config) {}

	async attach(ctx: ExtensionContext) {
		if (ctx.mode !== "tui" || this.config.sessionId !== ctx.sessionManager.getSessionId()) throw Error("Unexpected Pi TUI session");
		this.current = ctx;
		await this.bind();
		if (!this.active) {
			this.active = true;
			this.pipe!.unref();
			sendLine(this.pipe!, { type: "ready", id: ctx.sessionManager.getSessionId() });
		}
	}

	private active = false;
	async bind() {
		if (this.pipe) return;
		const socket = this.pipe = connect(this.config.address);
		// Keep the CLI alive during project trust. Its terminal is not
		// running yet, so the pipe can be the only referenced handle.
		return new Promise<void>((ready, fail) => {
			socket.once("connect", () => sendLine(socket, { type: "bind", token: this.config.token, id: this.config.sessionId, pid: process.pid }));
			socket.once("close", () => {
				const lost = Error("Pi TUI host disconnected");
				fail(lost);
				if (!this.ended) this.current?.shutdown();
			});
			receiveLines(socket, value => {
				const message = value as Response;
				if (message.type === "bound") { ready(); return; }
				if (message.type === "quit") { this.current?.shutdown(); return; }
			});
		});
	}

	close() { this.ended = true; this.pipe?.end(); }
}

// Extension reloads replace the module, but keep the same trusted CLI process.
// Never leave the pipe credential in an environment inherited by commands.
const slot = Symbol.for("pi-harness.tui-link");
const processState = globalThis as typeof globalThis & { [slot]?: TerminalLink };
function link() {
	if (processState[slot]) return processState[slot];
	const raw = process.env.PI_HARNESS_TUI;
	delete process.env.PI_HARNESS_TUI;
	if (!raw) throw Error("Launch this extension from the Pi workbench");
	return processState[slot] = new TerminalLink(JSON.parse(raw));
}

const register: ExtensionFactory = async pi => {
	const channel = link();
	let current: ExtensionContext | undefined;
	pi.on("project_trust", async (_, ctx) => {
		if (ctx.hasUI && ctx.mode === "tui") await channel.bind();
		return { trusted: "undecided" };
	});
	pi.on("session_start", async (_, ctx) => {
		try { await channel.attach(ctx); current = ctx; }
		catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(message, "error");
			process.stderr.write(`Pi TUI attach failed: ${message}\n`);
			ctx.shutdown();
		}
	});
	// /new, /resume, /fork and /clone would select a file that has no lease.
	const stay = () => {
		current?.ui.notify("Return to the workbench to change conversations.", "warning");
		return { cancel: true };
	};
	pi.on("session_before_switch", stay);
	pi.on("session_before_fork", stay);
	pi.on("session_shutdown", async event => {
		current = undefined;
		if (event.reason !== "reload") channel.close();
	});
};
export default register;
