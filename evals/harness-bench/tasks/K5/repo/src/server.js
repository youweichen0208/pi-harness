import { createServer } from "node:http";
import { once } from "node:events";
import { pathToFileURL } from "node:url";

export function healthy() { return { ok:true }; }

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	const app = createServer((req, res) => {
		res.writeHead(req.url === "/health" ? 200 : 404, { "content-type":"application/json" });
		res.end(JSON.stringify(healthy()));
	});
	app.listen(Number(process.env.PORT || 0), "127.0.0.1");
	await once(app,"listening");
	console.log("READY http://127.0.0.1:"+app.address().port);
}
