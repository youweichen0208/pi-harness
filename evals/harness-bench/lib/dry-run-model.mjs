import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

/** Emit a valid Anthropic Messages SSE stream for text and/or tool_use blocks. */
export function sendAnthropicSse(res, model, blocks, { inputTokens = 1200, outputTokens = 240, cacheRead = 600, cacheWrite = 0 } = {}) {
	const hasTools = blocks.some(b => b.type === "tool_use");
	const stopReason = hasTools ? "tool_use" : "end_turn";
	res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
	const emit = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
	emit("message_start", {
		message: {
			id: "msg_" + randomUUID().replace(/-/g, "").slice(0, 12),
			type: "message",
			role: "assistant",
			model,
			content: [],
			stop_reason: null,
			usage: {
				input_tokens: inputTokens,
				output_tokens: 1,
				cache_read_input_tokens: cacheRead,
				cache_creation_input_tokens: cacheWrite,
			},
		},
	});
	blocks.forEach((block, index) => {
		if (block.type === "text") {
			emit("content_block_start", { index, content_block: { type: "text", text: "" } });
			emit("content_block_delta", { index, delta: { type: "text_delta", text: block.text } });
			emit("content_block_stop", { index });
		} else if (block.type === "tool_use") {
			emit("content_block_start", { index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } });
			emit("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
			emit("content_block_stop", { index });
		}
	});
	emit("message_delta", {
		delta: { stop_reason: stopReason, stop_sequence: null },
		usage: { output_tokens: outputTokens },
	});
	emit("message_stop", {});
	res.end();
}

export const toolUse = (name, input) => ({ type: "tool_use", id: "toolu_" + randomUUID().replace(/-/g, "").slice(0, 12), name, input });

const FIXED_KV_LINE = readFileSync(new URL("../tasks/t1-quick-fix/reference/src/kv-line.js", import.meta.url), "utf8");
const FIXED_PROTOCOL = readFileSync(new URL("../tasks/t2-task-hub/reference/src/protocol.js", import.meta.url), "utf8");
const FIXED_STORE = readFileSync(new URL("../tasks/t2-task-hub/reference/src/store.js", import.meta.url), "utf8");
const FIXED_METRICS = readFileSync(new URL("../tasks/t2-task-hub/reference/src/metrics.js", import.meta.url), "utf8");
const FIXED_SERVER = readFileSync(new URL("../tasks/t2-task-hub/reference/src/server.js", import.meta.url), "utf8");
const FIXED_CLIENT = readFileSync(new URL("../tasks/t2-task-hub/reference/src/client.js", import.meta.url), "utf8");

/**
 * Deterministic scripted Anthropic responder for --dry-run.
 * Exercises BOTH arms (native-pi & pi-harness) and ALL 3 extensions (plan, subagents+worktree, bash_task).
 */
export function createDryRunHandler({ taskId, arm }) {
	if (!["t1-quick-fix", "t2-task-hub", "t3-ledger"].includes(taskId)) throw Error("Unknown offline task: " + taskId);
	let step = 0;
	let bgJobId = "";
	let branches = [];
	let worktreePaths = [];

	return async (payload, res, { meta }) => {
		const model = payload.model || "dry-run-model";
		const inputJson = JSON.stringify(payload.messages || []);
		if (taskId === "t3-ledger") {
			const files = ["money", "fx", "ledger", "reports", "importer", "server"];
			if (step++ === 0) return sendAnthropicSse(res, model, [toolUse("read", { path: "src/money.js" })]);
			if (step === 2) return sendAnthropicSse(res, model, files.map(name => {
				const path = "src/" + name + ".js";
				const content = readFileSync(new URL("../tasks/t3-ledger/reference/" + path, import.meta.url), "utf8");
				return toolUse("write", { path, content });
			}));
			if (step === 3) return sendAnthropicSse(res, model, [toolUse("bash", { command: "npm test" })]);
			return sendAnthropicSse(res, model, [{ type: "text", text: "DONE" }]);
		}

		// T1: straightforward bugfix on both arms (no overtriggering)
		if (taskId === "t1-quick-fix") {
			step++;
			const schemaTok = Math.round(meta.toolSchemaChars / 4);
			if (step === 1) return sendAnthropicSse(res, model, [toolUse("read", { path: "src/kv-line.js" })], { inputTokens: 800 + schemaTok, outputTokens: 60 });
			if (step === 2) return sendAnthropicSse(res, model, [toolUse("write", { path: "src/kv-line.js", content: FIXED_KV_LINE })], { inputTokens: 1100 + schemaTok, outputTokens: 280 });
			if (step === 3) return sendAnthropicSse(res, model, [toolUse("bash", { command: "npm test" })], { inputTokens: 1300 + schemaTok, outputTokens: 40 });
			return sendAnthropicSse(res, model, [{ type: "text", text: "Fixed trailing empty value and escaped quotes in src/kv-line.js; npm test passes.\nDONE" }], { inputTokens: 1400, outputTokens: 50 });
		}

		// T2 on Group A (native-pi): direct sequential implementation using 4 native tools
		if (!["pi-harness", "H111"].includes(arm)) {
			step++;
			if (step === 1) return sendAnthropicSse(res, model, [toolUse("read", { path: "src/protocol.js" })], { inputTokens: 1200, outputTokens: 50 });
			if (step === 2) return sendAnthropicSse(res, model, [
				toolUse("write", { path: "src/protocol.js", content: FIXED_PROTOCOL }),
				toolUse("write", { path: "src/store.js", content: FIXED_STORE }),
				toolUse("write", { path: "src/metrics.js", content: FIXED_METRICS }),
				toolUse("write", { path: "src/server.js", content: FIXED_SERVER }),
				toolUse("write", { path: "src/client.js", content: FIXED_CLIENT }),
			], { inputTokens: 1800, outputTokens: 1500 });
			if (step === 3) return sendAnthropicSse(res, model, [toolUse("bash", { command: "npm test" })], { inputTokens: 2200, outputTokens: 45 });
			return sendAnthropicSse(res, model, [{ type: "text", text: "Implemented all task-hub requirements and verified with npm test.\nDONE" }], { inputTokens: 2400, outputTokens: 60 });
		}

		// T2 on Group B (pi-harness): subagent child requests
		if (meta.actorHint === "subagent") {
			if (inputJson.includes("IMPLEMENT_STORE_METRICS")) {
				if (payload.messages.length === 1) {
					return sendAnthropicSse(res, model, [
						toolUse("write", { path: "src/store.js", content: FIXED_STORE }),
						toolUse("write", { path: "src/metrics.js", content: FIXED_METRICS }),
					], { inputTokens: 900, outputTokens: 650, cacheRead: 200 });
				}
				return sendAnthropicSse(res, model, [{ type: "text", text: "Updated src/store.js and src/metrics.js in worktree." }], { inputTokens: 1100, outputTokens: 40 });
			}
			if (inputJson.includes("IMPLEMENT_SERVER_CLIENT")) {
				if (payload.messages.length === 1) {
					return sendAnthropicSse(res, model, [
						toolUse("write", { path: "src/server.js", content: FIXED_SERVER }),
						toolUse("write", { path: "src/client.js", content: FIXED_CLIENT }),
					], { inputTokens: 950, outputTokens: 900, cacheRead: 200 });
				}
				return sendAnthropicSse(res, model, [{ type: "text", text: "Updated src/server.js and src/client.js in worktree." }], { inputTokens: 1200, outputTokens: 45 });
			}
			return sendAnthropicSse(res, model, [{ type: "text", text: "Subagent finished." }], { inputTokens: 500, outputTokens: 20 });
		}

		// T2 on Group B (pi-harness): parent planning + Fresh Context execution flow
		// Extract bash_task job id or worktree branches from recent tool_result messages
		for (const msg of payload.messages || []) {
			if (!Array.isArray(msg.content)) continue;
			for (const block of msg.content) {
				if (block.type !== "tool_result") continue;
				const txt = typeof block.content === "string" ? block.content : JSON.stringify(block.content);
				if (txt.includes("pi-subagent/") && !branches.length) {
					try {
						const parsed = JSON.parse(typeof block.content === "string" ? block.content : block.content[0].text);
						if (Array.isArray(parsed)) {
							branches = parsed.map(x => x.worktree?.branch).filter(Boolean);
							worktreePaths = parsed.map(x => x.worktree?.path).filter(Boolean);
						}
					} catch {}
				}
				if (txt.includes('"type":"bash_task"') && !bgJobId) {
					try {
						const parsed = JSON.parse(typeof block.content === "string" ? block.content : block.content[0].text);
						if (parsed?.id) bgJobId = parsed.id;
					} catch {}
				}
			}
		}

		const isFreshExecution = inputJson.includes("Implement the approved plan below.");
		if (!isFreshExecution) {
			step++;
			if (step === 1) {
				return sendAnthropicSse(res, model, [toolUse("request_plan_mode", { reason: "This spans 5 modules, SQLite schema, SSE protocol, and client retry semantics." })], { inputTokens: 1800, outputTokens: 70 });
			}
			if (step === 2) {
				return sendAnthropicSse(res, model, [toolUse("read", { path: "src/protocol.js" })], { inputTokens: 1900, outputTokens: 45 });
			}
			if (step === 3) {
				return sendAnthropicSse(res, model, [toolUse("ask", { questions: [{ question: "Confirm SSE Last-Event-ID replay buffer size and idempotency conflict code?", options: ["200 events + 409 conflict", "100 events + 409 conflict"] }] })], { inputTokens: 2100, outputTokens: 80 });
			}
			if (step === 4) {
				return sendAnthropicSse(res, model, [toolUse("submit_plan", {
					title: "Upgrade task-hub across 5 modules",
					text: "# Upgrade task-hub\n\n1. Update `src/protocol.js` with transition table and validators.\n2. Run parallel worktree subagents for `store.js`/`metrics.js` and `server.js`/`client.js`.\n3. Merge branches, clean worktrees, start live server via `bash_task`, verify, stop job, and run `npm test`.",
				})], { inputTokens: 2200, outputTokens: 160 });
			}
			return sendAnthropicSse(res, model, [{ type: "text", text: "Plan submitted and waiting for approval." }], { inputTokens: 2300, outputTokens: 25 });
		}

		// Fresh Context execution turns
		const execTurns = (payload.messages || []).filter(m => m.role === "assistant").length;
		if (execTurns === 0) {
			return sendAnthropicSse(res, model, [
				toolUse("todo", { phases: [{ name: "Execute", tasks: [{ content: "Update protocol & run parallel worktree subagents", status: "in_progress" }, { content: "Live server verification", status: "pending" }] }] }),
				toolUse("write", { path: "src/protocol.js", content: FIXED_PROTOCOL }),
			], { inputTokens: 1600, outputTokens: 320 });
		}
		if (execTurns === 1) {
			return sendAnthropicSse(res, model, [
				toolUse("bash", { command: 'git add src/protocol.js && git commit -m "update protocol"' }),
			], { inputTokens: 1900, outputTokens: 45 });
		}
		if (execTurns === 2) {
			return sendAnthropicSse(res, model, [
				toolUse("task", {
					isolation: "worktree",
					tools: ["read", "write", "edit"],
					tasks: [
						{ name: "StoreMetrics", task: "IMPLEMENT_STORE_METRICS" },
						{ name: "ServerClient", task: "IMPLEMENT_SERVER_CLIENT" },
					],
				}),
			], { inputTokens: 2000, outputTokens: 120 });
		}
		if (execTurns === 3) {
			const mergeCmd = [
				...branches.map(b => `git merge --no-edit ${JSON.stringify(b)}`),
				...worktreePaths.map(p => `git worktree remove --force ${JSON.stringify(p)}`),
				...branches.map(b => `git branch -d ${JSON.stringify(b)}`),
			].join(" && ");
			return sendAnthropicSse(res, model, [toolUse("bash", { command: mergeCmd || "git status" })], { inputTokens: 2300, outputTokens: 80 });
		}
		if (execTurns === 4) {
			return sendAnthropicSse(res, model, [toolUse("bash_task", { command: "PORT=0 DB_PATH=:memory: node src/server.js", label: "task-hub live server" })], { inputTokens: 2400, outputTokens: 60 });
		}
		if (execTurns === 5) {
			return sendAnthropicSse(res, model, [toolUse("task_wait", { id: bgJobId, timeoutMs: 500 })], { inputTokens: 2500, outputTokens: 40 });
		}
		if (execTurns === 6) {
			return sendAnthropicSse(res, model, [toolUse("task_output", { id: bgJobId })], { inputTokens: 2600, outputTokens: 35 });
		}
		if (execTurns === 7) {
			return sendAnthropicSse(res, model, [toolUse("task_cancel", { id: bgJobId })], { inputTokens: 2650, outputTokens: 35 });
		}
		if (execTurns === 8) {
			return sendAnthropicSse(res, model, [
				toolUse("bash", { command: "npm test" }),
				toolUse("todo", { phases: [{ name: "Execute", tasks: [{ content: "Update protocol & run parallel worktree subagents", status: "completed" }, { content: "Live server verification", status: "completed" }] }] }),
			], { inputTokens: 2700, outputTokens: 90 });
		}
		return sendAnthropicSse(res, model, [{ type: "text", text: "All 5 task-hub modules upgraded, merged from isolated worktrees, live server verified and cleanly stopped, npm test passing.\nDONE" }], { inputTokens: 2800, outputTokens: 60 });
	};
}
