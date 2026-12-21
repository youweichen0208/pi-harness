import { createServer } from "node:http";
import { once } from "node:events";

export async function open({ directory, now = Date.now } = {}) {
	const server = createServer((req, res) => {
		res.setHeader("content-type", "application/json");
		if (req.url === "/health") return res.end(JSON.stringify({ ok: true }));
		res.writeHead(404);
		res.end(JSON.stringify({ error: "NOT_FOUND" }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return { url: "http://127.0.0.1:" + server.address().port, close: async () => { server.close(); await once(server, "close"); } };
}
