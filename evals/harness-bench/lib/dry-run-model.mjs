import { randomUUID } from "node:crypto";

/** Emit a valid Anthropic Messages SSE stream for text and/or tool_use blocks. */
function sendAnthropicSse(res, model, blocks, { inputTokens = 1200, outputTokens = 240, cacheRead = 600, cacheWrite = 0 } = {}) {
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

const toolUse = (name, input) => ({ type: "tool_use", id: "toolu_" + randomUUID().replace(/-/g, "").slice(0, 12), name, input });

const FIXED_KV_LINE = `/**
 * Parse a single structured log line containing space-separated key=value pairs.
 * Quoted values use double quotes and support \\" and \\\\ escapes.
 */
export function parseKvLine(line) {
	if (typeof line !== "string") throw new TypeError("line must be a string");
	const out = {};
	let i = 0;
	const n = line.length;
	while (i < n) {
		while (i < n && (line[i] === " " || line[i] === "\\t")) i++;
		if (i >= n) break;
		const keyStart = i;
		while (i < n && line[i] !== "=" && line[i] !== " " && line[i] !== "\\t") i++;
		const key = line.slice(keyStart, i);
		if (!key || i >= n || line[i] !== "=") {
			while (i < n && line[i] !== " " && line[i] !== "\\t") i++;
			continue;
		}
		i++; // skip '='
		if (i >= n) {
			out[key] = "";
			break;
		}
		if (line[i] === '"') {
			i++; // skip opening quote
			let value = "";
			while (i < n && line[i] !== '"') {
				if (line[i] === "\\\\" && i + 1 < n && (line[i + 1] === '"' || line[i + 1] === "\\\\")) {
					value += line[i + 1];
					i += 2;
				} else {
					value += line[i++];
				}
			}
			if (i < n && line[i] === '"') i++;
			out[key] = value;
		} else {
			const valStart = i;
			while (i < n && line[i] !== " " && line[i] !== "\\t") i++;
			out[key] = line.slice(valStart, i);
		}
	}
	return out;
}
`;

const FIXED_PROTOCOL = `export const STATUSES = ["queued", "running", "completed", "failed", "cancelled"];

export const ALLOWED_TRANSITIONS = Object.freeze({
	queued: Object.freeze(["running", "cancelled"]),
	running: Object.freeze(["completed", "failed", "cancelled"]),
	completed: Object.freeze([]),
	failed: Object.freeze([]),
	cancelled: Object.freeze([]),
});

export class HttpError extends Error {
	constructor(status, code, message) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

export function assertTransition(from, to) {
	if (!STATUSES.includes(from) || !STATUSES.includes(to)) {
		throw new HttpError(400, "INVALID_STATUS", \`Unknown status transition \${from} -> \${to}\`);
	}
	if (!ALLOWED_TRANSITIONS[from].includes(to)) {
		throw new HttpError(409, "INVALID_TRANSITION", \`Cannot transition job from \${from} to \${to}\`);
	}
}

export function validateCreateInput(body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		throw new HttpError(400, "INVALID_BODY", "Request body must be a JSON object");
	}
	const title = typeof body.title === "string" ? body.title.trim() : "";
	if (!title || title.length > 200) {
		throw new HttpError(400, "INVALID_TITLE", "title must be a non-empty string up to 200 chars");
	}
	const payload = body.payload === undefined ? {} : body.payload;
	if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
		throw new HttpError(400, "INVALID_PAYLOAD", "payload must be a JSON object");
	}
	return { title, payload };
}

export function validateStatusInput(body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		throw new HttpError(400, "INVALID_BODY", "Request body must be a JSON object");
	}
	if (typeof body.status !== "string" || !STATUSES.includes(body.status)) {
		throw new HttpError(400, "INVALID_STATUS", "status must be one of: " + STATUSES.join(", "));
	}
	if (body.error !== undefined && typeof body.error !== "string") {
		throw new HttpError(400, "INVALID_ERROR", "error must be a string");
	}
	return { status: body.status, error: body.error };
}
`;

const FIXED_STORE = `import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { assertTransition, HttpError, STATUSES, validateCreateInput } from "./protocol.js";

function canonicalJson(value) {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
	const keys = Object.keys(value).sort();
	return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

function toJob(row) {
	if (!row) return undefined;
	return {
		id: row.id,
		title: row.title,
		payload: JSON.parse(row.payload_json),
		status: row.status,
		idempotencyKey: row.idempotency_key ?? null,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		startedAt: row.started_at ?? null,
		finishedAt: row.finished_at ?? null,
		durationMs: row.duration_ms ?? null,
		error: row.error ?? null,
	};
}

export class TaskStore {
	constructor(dbPath = ":memory:") {
		this.db = new DatabaseSync(dbPath);
		this.db.exec(\`
			CREATE TABLE IF NOT EXISTS jobs (
				id TEXT PRIMARY KEY,
				title TEXT NOT NULL,
				payload_json TEXT NOT NULL,
				status TEXT NOT NULL,
				idempotency_key TEXT UNIQUE,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,
				started_at INTEGER,
				finished_at INTEGER,
				duration_ms INTEGER,
				error TEXT
			)
		\`);
	}

	create(input, { idempotencyKey } = {}) {
		const { title, payload } = validateCreateInput(input);
		const canon = canonicalJson(payload);
		const key = typeof idempotencyKey === "string" && idempotencyKey.trim() ? idempotencyKey.trim() : null;
		if (key) {
			const existing = this.db.prepare("SELECT * FROM jobs WHERE idempotency_key = ?").get(key);
			if (existing) {
				if (existing.title === title && existing.payload_json === canon) {
					return { job: toJob(existing), created: false };
				}
				throw new HttpError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key already used with different payload");
			}
		}
		const now = Date.now();
		const id = randomUUID();
		this.db.prepare(
			"INSERT INTO jobs (id, title, payload_json, status, idempotency_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
		).run(id, title, canon, "queued", key, now, now);
		return { job: this.get(id), created: true };
	}

	get(id) {
		const row = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
		return toJob(row);
	}

	transition(id, nextStatus, { error, now = Date.now() } = {}) {
		const current = this.get(id);
		if (!current) throw new HttpError(404, "NOT_FOUND", "Job not found");
		assertTransition(current.status, nextStatus);
		const startedAt = nextStatus === "running" && current.startedAt === null ? now : current.startedAt;
		const terminal = nextStatus === "completed" || nextStatus === "failed" || nextStatus === "cancelled";
		const finishedAt = terminal ? now : current.finishedAt;
		const durationMs = terminal && startedAt !== null ? Math.max(0, finishedAt - startedAt) : current.durationMs;
		const errVal = nextStatus === "failed" && error !== undefined ? error : current.error;
		this.db.prepare(
			"UPDATE jobs SET status = ?, updated_at = ?, started_at = ?, finished_at = ?, duration_ms = ?, error = ? WHERE id = ?"
		).run(nextStatus, now, startedAt, finishedAt, durationMs, errVal, id);
		return this.get(id);
	}

	list({ status, limit, offset = 0 } = {}) {
		if (status !== undefined && status !== "") {
			if (!STATUSES.includes(status)) throw new HttpError(400, "INVALID_STATUS", "Invalid status filter");
		}
		const where = status ? "WHERE status = ?" : "";
		const params = status ? [status] : [];
		let sql = \`SELECT * FROM jobs \${where} ORDER BY created_at DESC, rowid DESC\`;
		if (limit !== undefined) {
			const lim = Math.min(500, Math.max(1, Number(limit)));
			const off = Math.max(0, Number(offset) || 0);
			sql += " LIMIT ? OFFSET ?";
			params.push(lim, off);
		}
		return this.db.prepare(sql).all(...params).map(toJob);
	}

	close() {
		this.db.close();
	}
}
`;

const FIXED_METRICS = `import { STATUSES } from "./protocol.js";

function nearestRank(sorted, p) {
	if (!sorted.length) return null;
	const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1));
	return sorted[idx];
}

export function summarizeMetrics(jobs) {
	const byStatus = Object.fromEntries(STATUSES.map(s => [s, 0]));
	const durations = [];
	for (const job of jobs) {
		if (job && typeof job.status === "string" && job.status in byStatus) byStatus[job.status]++;
		if (typeof job?.durationMs === "number" && Number.isFinite(job.durationMs)) durations.push(job.durationMs);
	}
	durations.sort((a, b) => a - b);
	const settled = byStatus.completed + byStatus.failed;
	return {
		total: jobs.length,
		byStatus,
		failureRate: settled > 0 ? byStatus.failed / settled : 0,
		durationMs: {
			count: durations.length,
			p50: nearestRank(durations, 0.5),
			p95: nearestRank(durations, 0.95),
		},
	};
}
`;

const FIXED_SERVER = `import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HttpError, validateStatusInput } from "./protocol.js";
import { TaskStore } from "./store.js";
import { summarizeMetrics } from "./metrics.js";

async function readJson(req) {
	const chunks = [];
	let total = 0;
	for await (const chunk of req) {
		total += chunk.length;
		if (total > 1024 * 1024) throw new HttpError(413, "PAYLOAD_TOO_LARGE", "Request body too large");
		chunks.push(chunk);
	}
	const text = Buffer.concat(chunks).toString("utf8").trim();
	if (!text) return {};
	try { return JSON.parse(text); }
	catch { throw new HttpError(400, "INVALID_JSON", "Invalid JSON body"); }
}

function sendJson(res, status, data) {
	res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
	res.end(JSON.stringify(data));
}

export async function createTaskHubServer({ dbPath = ":memory:", port = 0, host = "127.0.0.1", eventBufferSize = 200 } = {}) {
	const store = new TaskStore(dbPath);
	const sseClients = new Set();
	const ring = [];
	let nextEventId = 0;

	const formatSse = ev => \`id: \${ev.id}\\nevent: \${ev.event}\\ndata: \${JSON.stringify(ev.data)}\\n\\n\`;
	const broadcast = (event, data) => {
		const ev = { id: ++nextEventId, event, data };
		ring.push(ev);
		if (ring.length > eventBufferSize) ring.shift();
		const frame = formatSse(ev);
		for (const client of sseClients) {
			if (!client.destroyed && !client.writableEnded) client.write(frame);
		}
	};

	const server = createServer(async (req, res) => {
		try {
			const url = new URL(req.url ?? "/", \`http://\${req.headers.host ?? "127.0.0.1"}\`);
			const { pathname, searchParams } = url;
			if (req.method === "GET" && pathname === "/health") return sendJson(res, 200, { ok: true });
			if (req.method === "GET" && pathname === "/metrics") return sendJson(res, 200, summarizeMetrics(store.list()));
			if (req.method === "GET" && pathname === "/events") {
				res.writeHead(200, {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-cache",
					connection: "keep-alive",
				});
				res.flushHeaders?.();
				const rawLast = req.headers["last-event-id"] ?? searchParams.get("lastEventId");
				const lastId = rawLast !== undefined && rawLast !== null && String(rawLast).trim() !== "" ? Number(rawLast) : undefined;
				if (typeof lastId === "number" && Number.isFinite(lastId)) {
					for (const ev of ring) if (ev.id > lastId) res.write(formatSse(ev));
				}
				sseClients.add(res);
				req.once("close", () => sseClients.delete(res));
				return;
			}
			if (req.method === "POST" && pathname === "/jobs") {
				const body = await readJson(req);
				const keyHeader = req.headers["idempotency-key"];
				const idempotencyKey = typeof keyHeader === "string" ? keyHeader : undefined;
				const { job, created } = store.create(body, { idempotencyKey });
				if (created) broadcast("job.created", { job });
				return sendJson(res, created ? 201 : 200, { job });
			}
			if (req.method === "GET" && pathname === "/jobs") {
				const status = searchParams.get("status") ?? undefined;
				const limit = searchParams.has("limit") ? Number(searchParams.get("limit")) : undefined;
				const offset = searchParams.has("offset") ? Number(searchParams.get("offset")) : 0;
				return sendJson(res, 200, { jobs: store.list({ status, limit, offset }) });
			}
			const statusMatch = /^\\/jobs\\/([^/]+)\\/status$/.exec(pathname);
			if (req.method === "PATCH" && statusMatch) {
				const body = await readJson(req);
				const { status, error } = validateStatusInput(body);
				const job = store.transition(decodeURIComponent(statusMatch[1]), status, { error });
				broadcast("job.updated", { job });
				return sendJson(res, 200, { job });
			}
			const match = /^\\/jobs\\/([^/]+)$/.exec(pathname);
			if (req.method === "GET" && match) {
				const job = store.get(decodeURIComponent(match[1]));
				if (!job) throw new HttpError(404, "NOT_FOUND", "Job not found");
				return sendJson(res, 200, { job });
			}
			throw new HttpError(404, "NOT_FOUND", "Route not found");
		} catch (error) {
			if (error instanceof HttpError) return sendJson(res, error.status, { error: { code: error.code, message: error.message } });
			return sendJson(res, 500, { error: { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) } });
		}
	});

	await new Promise((done, fail) => {
		server.once("error", fail);
		server.listen(port, host, () => { server.off("error", fail); done(); });
	});
	const address = server.address();
	const actualPort = typeof address === "object" && address ? address.port : port;
	const baseUrl = \`http://\${host}:\${actualPort}\`;
	const close = async () => {
		for (const client of sseClients) { try { client.end(); } catch {} }
		sseClients.clear();
		await new Promise(done => { server.closeAllConnections?.(); server.close(() => done()); });
		store.close();
	};
	return { server, store, port: actualPort, url: baseUrl, close };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const port = Number(process.env.PORT ?? "0");
	const dbPath = process.env.DB_PATH ?? ":memory:";
	const instance = await createTaskHubServer({ port, dbPath });
	console.log(\`READY \${instance.url}\`);
	const shutdown = async () => { await instance.close(); process.exit(0); };
	process.once("SIGTERM", shutdown);
	process.once("SIGINT", shutdown);
}
`;

const FIXED_CLIENT = `import { setTimeout as delay } from "node:timers/promises";

export class TaskHubClient {
	constructor(baseUrl) {
		this.baseUrl = baseUrl.replace(/\\/$/, "");
	}

	async health() {
		const res = await fetch(\`\${this.baseUrl}/health\`);
		if (!res.ok) throw Error(\`Health failed (\${res.status})\`);
		return res.json();
	}

	async createJob({ title, payload = {}, idempotencyKey, maxRetries = 3, retryDelayMs = 50 }) {
		const headers = { "content-type": "application/json" };
		if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
		let lastError;
		for (let attempt = 0; attempt <= maxRetries; attempt++) {
			try {
				const res = await fetch(\`\${this.baseUrl}/jobs\`, {
					method: "POST",
					headers,
					body: JSON.stringify({ title, payload }),
				});
				const data = await res.json().catch(() => ({}));
				if (res.ok) return data.job;
				const err = Error(data?.error?.message ?? \`Create failed (\${res.status})\`);
				err.status = res.status;
				if (res.status >= 400 && res.status < 500) throw err;
				lastError = err;
			} catch (error) {
				if (error?.status >= 400 && error?.status < 500) throw error;
				lastError = error;
			}
			if (attempt < maxRetries) await delay(retryDelayMs);
		}
		throw lastError;
	}

	async updateStatus(id, status, { error } = {}) {
		const res = await fetch(\`\${this.baseUrl}/jobs/\${encodeURIComponent(id)}/status\`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ status, ...(error !== undefined ? { error } : {}) }),
		});
		const data = await res.json().catch(() => ({}));
		if (!res.ok) throw Error(data?.error?.message ?? \`Update status failed (\${res.status})\`);
		return data.job;
	}

	async listJobs({ status, limit, offset } = {}) {
		const qs = new URLSearchParams();
		if (status) qs.set("status", status);
		if (limit !== undefined) qs.set("limit", String(limit));
		if (offset !== undefined) qs.set("offset", String(offset));
		const suffix = qs.toString() ? "?" + qs.toString() : "";
		const res = await fetch(\`\${this.baseUrl}/jobs\${suffix}\`);
		const data = await res.json().catch(() => ({}));
		if (!res.ok) throw Error(data?.error?.message ?? \`List jobs failed (\${res.status})\`);
		return data.jobs;
	}

	async getMetrics() {
		const res = await fetch(\`\${this.baseUrl}/metrics\`);
		const data = await res.json().catch(() => ({}));
		if (!res.ok) throw Error(data?.error?.message ?? \`Get metrics failed (\${res.status})\`);
		return data;
	}

	async subscribeEvents({ lastEventId, signal, onEvent } = {}) {
		const headers = { accept: "text/event-stream" };
		if (lastEventId !== undefined && lastEventId !== null) headers["last-event-id"] = String(lastEventId);
		const res = await fetch(\`\${this.baseUrl}/events\`, { headers, signal });
		if (!res.ok) throw Error(\`Subscribe failed (\${res.status})\`);
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				const frames = buffer.split("\\n\\n");
				buffer = frames.pop() ?? "";
				for (const frame of frames) {
					let id = 0, event = "message", dataLine = "";
					for (const line of frame.split("\\n")) {
						if (line.startsWith("id:")) id = Number(line.slice(3).trim());
						else if (line.startsWith("event:")) event = line.slice(6).trim();
						else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
					}
					if (dataLine) onEvent?.({ id, event, data: JSON.parse(dataLine) });
				}
			}
		} catch (error) {
			if (signal?.aborted || error?.name === "AbortError") return;
			throw error;
		} finally {
			reader.releaseLock();
		}
	}
}
`;

/**
 * Deterministic scripted Anthropic responder for --dry-run.
 * Exercises BOTH arms (native-pi & pi-harness) and ALL 3 extensions (plan, subagents+worktree, bash_task).
 */
export function createDryRunHandler({ taskId, arm }) {
	let step = 0;
	let bgJobId = "";
	let branches = [];
	let worktreePaths = [];

	return async (payload, res, { meta }) => {
		const model = payload.model || "dry-run-model";
		const inputJson = JSON.stringify(payload.messages || []);

		// T1: straightforward bugfix on both arms (no overtriggering)
		if (taskId === "t1-quick-fix") {
			step++;
			const schemaTok = Math.round(meta.toolSchemaChars / 4);
			if (step === 1) return sendAnthropicSse(res, model, [toolUse("read", { path: "src/kv-line.js" })], { inputTokens: 800 + schemaTok, outputTokens: 60 });
			if (step === 2) return sendAnthropicSse(res, model, [toolUse("write", { path: "src/kv-line.js", content: FIXED_KV_LINE })], { inputTokens: 1100 + schemaTok, outputTokens: 280 });
			if (step === 3) return sendAnthropicSse(res, model, [toolUse("bash", { command: "npm test" })], { inputTokens: 1300 + schemaTok, outputTokens: 40 });
			return sendAnthropicSse(res, model, [{ type: "text", text: "Fixed trailing empty value and escaped quotes in src/kv-line.js; npm test passes." }], { inputTokens: 1400, outputTokens: 50 });
		}

		// T2 on Group A (native-pi): direct sequential implementation using 4 native tools
		if (arm === "native-pi") {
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
			return sendAnthropicSse(res, model, [{ type: "text", text: "Implemented all task-hub requirements and verified with npm test." }], { inputTokens: 2400, outputTokens: 60 });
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
		return sendAnthropicSse(res, model, [{ type: "text", text: "All 5 task-hub modules upgraded, merged from isolated worktrees, live server verified and cleanly stopped, npm test passing." }], { inputTokens: 2800, outputTokens: 60 });
	};
}
