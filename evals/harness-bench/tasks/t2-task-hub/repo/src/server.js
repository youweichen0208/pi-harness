import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HttpError } from "./protocol.js";
import { TaskStore } from "./store.js";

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
	try {
		return JSON.parse(text);
	} catch {
		throw new HttpError(400, "INVALID_JSON", "Invalid JSON body");
	}
}

function sendJson(res, status, data) {
	const body = JSON.stringify(data);
	res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
	res.end(body);
}

export async function createTaskHubServer({ dbPath = ":memory:", port = 0, host = "127.0.0.1" } = {}) {
	const store = new TaskStore(dbPath);
	const server = createServer(async (req, res) => {
		try {
			const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
			const { pathname } = url;
			if (req.method === "GET" && pathname === "/health") {
				return sendJson(res, 200, { ok: true });
			}
			if (req.method === "POST" && pathname === "/jobs") {
				const body = await readJson(req);
				const job = store.create(body);
				return sendJson(res, 201, { job });
			}
			if (req.method === "GET" && pathname === "/jobs") {
				return sendJson(res, 200, { jobs: store.list() });
			}
			const match = /^\/jobs\/([^/]+)$/.exec(pathname);
			if (req.method === "GET" && match) {
				const job = store.get(decodeURIComponent(match[1]));
				if (!job) throw new HttpError(404, "NOT_FOUND", "Job not found");
				return sendJson(res, 200, { job });
			}
			throw new HttpError(404, "NOT_FOUND", "Route not found");
		} catch (error) {
			if (error instanceof HttpError) {
				return sendJson(res, error.status, { error: { code: error.code, message: error.message } });
			}
			return sendJson(res, 500, { error: { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) } });
		}
	});

	await new Promise((done, fail) => {
		server.once("error", fail);
		server.listen(port, host, () => {
			server.off("error", fail);
			done();
		});
	});
	const address = server.address();
	const actualPort = typeof address === "object" && address ? address.port : port;
	const baseUrl = `http://${host}:${actualPort}`;

	const close = async () => {
		await new Promise(done => {
			server.closeAllConnections?.();
			server.close(() => done());
		});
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
	const shutdown = async () => {
		await instance.close();
		process.exit(0);
	};
	process.once("SIGTERM", shutdown);
	process.once("SIGINT", shutdown);
}
