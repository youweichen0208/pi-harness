import { createServer } from "node:http";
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

	const formatSse = ev => `id: ${ev.id}\nevent: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`;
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
			const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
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
			const statusMatch = /^\/jobs\/([^/]+)\/status$/.exec(pathname);
			if (req.method === "PATCH" && statusMatch) {
				const body = await readJson(req);
				const { status, error } = validateStatusInput(body);
				const job = store.transition(decodeURIComponent(statusMatch[1]), status, { error });
				broadcast("job.updated", { job });
				return sendJson(res, 200, { job });
			}
			const match = /^\/jobs\/([^/]+)$/.exec(pathname);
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
	const baseUrl = `http://${host}:${actualPort}`;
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
	console.log(`READY ${instance.url}`);
	const shutdown = async () => { await instance.close(); process.exit(0); };
	process.once("SIGTERM", shutdown);
	process.once("SIGINT", shutdown);
}
