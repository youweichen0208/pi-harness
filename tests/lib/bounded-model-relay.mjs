import { createServer } from "node:http";
import { Readable } from "node:stream";
import { listenIsolated } from "./isolated-server.mjs";

/** Enforce the evaluation budget before forwarding HTTP; extension errors are not admission barriers. */
export async function boundedModelRelay(baseUrl, { maxRequests = 6, timeoutMs = 90000 } = {}) {
	const target = new URL(baseUrl), deadline = Date.now() + timeoutMs;
	const controllers = new Set();
	let requests = 0, rejected = 0;
	const server = createServer(async (req, res) => {
		if (req.method !== "POST" || requests >= maxRequests || Date.now() >= deadline) {
			rejected++; res.writeHead(429).end("Evaluation request budget exhausted"); return;
		}
		requests++;
		const controller = new AbortController(); controllers.add(controller);
		res.once("close", () => { if (!res.writableFinished) controller.abort(); });
		const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
		try {
			let body = ""; for await (const part of req) body += part;
			const incoming = new URL(req.url, "http://localhost"), url = new URL(target);
			url.pathname = target.pathname.replace(/\/$/, "") + incoming.pathname;
			url.search = incoming.search;
			const headers = { ...req.headers };
			for (const name of ["host", "connection", "content-length", "transfer-encoding"]) delete headers[name];
			const response = await fetch(url, { method: "POST", headers, body, signal: controller.signal, redirect: "error" });
			res.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "application/json" });
			const stream = Readable.fromWeb(response.body);
			await new Promise((resolve, reject) => {
				stream.once("error", reject); res.once("close", resolve); res.once("finish", resolve); stream.pipe(res);
			});
		} catch { if (!res.headersSent) res.writeHead(502); res.end("Evaluation upstream failed"); }
		finally { clearTimeout(timer); controllers.delete(controller); }
	});
	const port = await listenIsolated(server);
	return {
		baseUrl: `http://127.0.0.1:${port}`,
		get requests() { return requests; },
		get rejected() { return rejected; },
		async close() { for (const c of controllers) c.abort(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
	};
}
