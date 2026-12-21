import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { Simulator, messageText, checkBudget } from "./simulator.mjs";
import { endChild } from "./target.mjs";

/** Drive the installed official CLI. No benchmark extension runs in N. */
export async function openNative({ target, relay, trace, boundary = () => {} }) {
	const child = target.spawnCli();
	const replies = new Map(), started = new Map();
	let settled = 0, assistant, tools, failure, diagnostics = "", state;
	const fail = e => { failure ??= e; };
	child.on("error", fail);
	child.stdin.on("error", fail);
	child.stderr.on("data", chunk => { diagnostics = (diagnostics + chunk).slice(-1200); });
	child.on("close", code => fail(Error("Pi CLI exited " + code + " " + diagnostics)));
	const handle = event => {
		const { type, message, toolName, toolCallId } = event;
		if (type === "response") { replies.set(event.id, event); return; }
		if (type === "extension_ui_request") {
			// There is no operator in the official CLI arm.
			if (["confirm", "input", "select", "editor"].includes(event.method)) {
				child.stdin.write(JSON.stringify({ type: "extension_ui_response", id: event.id, cancelled: true }) + "\n");
			}
		} else if (type === "tool_execution_start") {
			started.set(toolCallId, Date.now());
			tools++;
			trace.record("tool_start", { toolName, toolCallId });
		} else if (type === "tool_execution_end") {
			trace.record("tool_end", { toolName, toolCallId, isError: !!event.isError,
				durationMs: Date.now() - (started.get(toolCallId) ?? Date.now()),
				detail: event.isError ? messageText(event.result).slice(0, 300) : undefined });
			started.delete(toolCallId);
		} else if (type === "message_end" && message?.role === "assistant") {
			assistant = message;
			trace.record("rpc_assistant", { stopReason: message.stopReason, timestamp: message.timestamp,
				model: message.model, responseId: message.responseId, usage: message.usage });
		} else if (type === "turn_end" || type === "agent_settled") {
			trace.record(type, { sessionId: state?.sessionId });
			boundary(type);
			if (type === "agent_settled") settled++;
		} else if (/^(auto_compaction|auto_retry|compaction|branch_summary)_/.test(type)) {
			trace.record(type, { usage: event.result?.usage ?? event.usage, reason: event.reason, aborted: event.aborted });
		}
	};
	const lines = createInterface({ input: child.stdout });
	lines.on("line", line => {
		try { handle(JSON.parse(line)); } catch (e) { fail(e); }
	});
	async function wait(test, timeout = Infinity, watchBudget = true) {
		const deadline = Date.now() + timeout;
		while (!test()) {
			if (failure) throw failure;
			if (watchBudget) checkBudget(relay);
			if (Date.now() > deadline) throw Error("Pi RPC command timeout");
			await delay(10);
		}
	}
	async function command(type, payload = {}) {
		const id = randomUUID();
		child.stdin.write(JSON.stringify({ id, type, ...payload }) + "\n");
		// Startup queries and abort have their own RPC deadlines. The agent
		// budget starts at the first prompt, after the CLI is ready.
		await wait(() => replies.has(id), type === "abort" ? 5000 : 30000, type === "prompt");
		const result = replies.get(id);
		replies.delete(id);
		if (!result.success) throw Error("Pi RPC " + type + " failed " + result.error);
		return result.data;
	}
	const archive = async out => {
		if (out && state?.sessionFile) await target.saveFile(state.sessionFile, join(out, "session.jsonl"));
	};
	try {
		state = await command("get_state");
		if (state.model?.id !== target.model || state.model?.provider !== "eval" || state.thinkingLevel !== target.thinkingLevel) {
			throw Error("Unexpected Pi RPC model or thinking level");
		}
		const skills = (await command("get_commands")).commands.filter(c => c.source === "skill").length;
		trace.record("session_ready", { sessionId: state.sessionId, skills, contextFiles: 0, contextDisabled: true,
			model: state.model.id, thinkingLevel: state.thinkingLevel });
		if (skills) throw Error("Unexpected CLI skill");
	} catch (error) { await endChild(child); throw error; }
	return {
		archive,
		async stage(options) {
			({ trace, boundary = () => {} } = options);
			const simulator = new Simulator();
			let message = options.prompt;
			try {
				for (;;) {
					assistant = undefined;
					tools = 0;
					checkBudget(relay);
					const before = settled;
					const { disposition } = await command("prompt", { message });
					trace.record("disposition", { disposition });
					if (disposition === "handled") return { end: "handled", interactions: simulator.used };
					await wait(() => settled > before);
					checkBudget(relay);
					if (assistant?.stopReason === "error") throw Error(assistant.errorMessage ?? "Pi provider error");
					const action = simulator.settle(messageText(assistant), tools);
					if (action.end) return { end: action.end, interactions: simulator.used };
					trace.record("interaction", { kind: action.kind, number: simulator.used });
					message = action.text;
				}
			} catch (error) {
				relay.pause();
				const before = settled;
				await command("abort").catch(() => {});
				await wait(() => settled > before, 1500, false).catch(() => {});
				throw error;
			}
		},
		async close(out) { await endChild(child); await archive(out); },
	};
}
