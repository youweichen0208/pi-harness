import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir, ModelRuntime, type ExtensionContext, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { receiveLines, sendLine } from "../tui-wire.js";
import type { HostCall } from "../runtime.js";
import { PlanExtension } from "./plan.js";
import { Subagents } from "./subagents.js";
import { Tasks } from "./tasks.js";
import type { Question } from "./questions.js";

interface Config { sessionId: string; runtimeId: string; address: string; token: string; dataDir: string }
type Response = { type: string; id: number; ok: boolean; result?: unknown; error?: string };

class TerminalLink {
	private pipe?: Socket;
	private sequence = 0;
	private pending = new Map<number, { resolve(result: unknown): void; reject(error: Error): void }>();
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
				for (const entry of this.pending.values()) entry.reject(lost);
				this.pending.clear();
				if (!this.ended) this.current?.shutdown();
			});
			receiveLines(socket, value => {
				const message = value as Response;
				if (message.type === "bound") { ready(); return; }
				if (message.type === "quit") { this.current?.shutdown(); return; }
				const pending = this.pending.get(message.id);
				if (message.type !== "reply" || !pending) return;
				this.pending.delete(message.id);
				if (message.ok) pending.resolve(message.result);
				else pending.reject(Error(message.error));
			});
		});
	}

	host: HostCall = (name, args) => new Promise((resolve, reject) => {
		if (!this.pipe || this.pipe.destroyed) return reject(Error("Pi TUI host disconnected"));
		const id = ++this.sequence;
		this.pending.set(id, { resolve, reject });
		sendLine(this.pipe, { type: "host", id, name, args });
	});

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

async function ask(questions: Question[], ctx: ExtensionContext, signal?: AbortSignal) {
	const replies = [];
	for (const [i, q] of questions.entries()) {
		const title = [`[${i + 1}/${questions.length}] ${q.question}`, q.context].filter(Boolean).join("\n");
		const choices: { answer: string }[] = [];
		do {
			const options = q.options?.filter(o => !choices.some(c => c.answer === o));
			const manual = "✎ Write an answer", next = "✓ Continue";
			let answer = options?.length ? await ctx.ui.select(title, [...options, manual, ...(choices.length ? [next] : [])], { signal }) : manual;
			if (answer === next && choices.length) break;
			if (answer === manual) answer = await ctx.ui.input(title, undefined, { signal });
			if (!answer?.trim() || signal?.aborted) return "The user cancelled these questions.";
			choices.push({ answer: answer.trim() });
		} while (q.multi && q.options?.some(o => !choices.some(c => c.answer === o)));
		replies.push({ question: q.question, choices });
	}
	return JSON.stringify(replies);
}

const register: ExtensionFactory = async pi => {
	const channel = link();
	const { runtimeId, dataDir } = channel.config;
	const agentDir = getAgentDir();
	const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json"), allowModelNetwork: false });
	let current: ExtensionContext | undefined;
	const display = () => {
		if (!current) return;
		const todos = tasks.view().todos;
		const status = [
			plan.reviewing ? "Plan ready for review in Web" : plan.planning ? "Plan · read only" : "",
			todos.length ? `Tasks ${todos.filter(t => t.status === "completed").length}/${todos.length}` : "",
			tasks.running ? `${tasks.running} background` : "",
			children.running ? `${children.running} subagents` : "",
		].filter(Boolean).join(" · ");
		current.ui.setStatus("harness", status || undefined);
	};
	const available = () => !!current && !plan.planning;
	const tasks = new Tasks({ dataDir, host: channel.host }, display, available);
	const children = new Subagents({ dataDir, agentDir, modelRuntime, changed: display, canLaunch: available });
	const plan: PlanExtension = new PlanExtension(runtimeId, display, ask, fileURLToPath(import.meta.url), () => !tasks.running && !children.running);
	await plan.factory(pi);
	await children.factory(pi);
	await tasks.factory(pi);
	// The CLI asks for trust before session_start. Give the user the native
	// choice. No host tool calls are eligible until the session ID is checked.
	pi.on("project_trust", async (_, ctx) => {
		if (ctx.hasUI && ctx.mode === "tui") await channel.bind();
		return { trusted: "undecided" };
	});
	pi.on("session_start", async (_, ctx) => {
		try { await channel.attach(ctx); current = ctx; display(); }
		catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(message, "error");
			process.stderr.write(`Pi TUI attach failed: ${message}\n`);
			ctx.shutdown();
		}
	});
	pi.on("session_tree", (_, ctx) => { current = ctx; display(); });
	pi.on("session_before_tree", () => ({ cancel: !!tasks.running || !!children.running || plan.reviewing }));
	// /new, /resume, /fork and /clone would select a file that has no lease.
	const stay = () => {
		current?.ui.notify("Return to the workbench to change conversations.", "warning");
		return { cancel: true };
	};
	pi.on("session_before_switch", stay);
	pi.on("session_before_fork", stay);
	pi.on("user_bash", () => {
		if (plan.planning) return { result: { output: "Commands are disabled while planning.", exitCode: 1, cancelled: true, truncated: false } };
	});
	pi.on("input", () => {
		if (!plan.reviewing) return;
		current?.ui.notify("Return to Web to review or edit this plan.", "info");
		return { action: "handled" };
	});
	pi.on("session_shutdown", async event => {
		current = undefined;
		await tasks.shutdown();
		await modelRuntime.settleCredentialWrites();
		if (event.reason !== "reload") channel.close();
	});
};
export default register;
