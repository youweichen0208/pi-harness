import { createConnection } from "node:net";
import { listenIsolated } from "../tests/lib/isolated-server.mjs";
import { createServer } from "node:net";
import { createMux } from "./mux.mjs";

// Host -> loopback API. Each docker exec is one HTTP or WS connection.
const [kind, address] = process.argv.slice(2);
if (kind === "control") {
	const socket = createConnection(Number(address), "127.0.0.1");
	process.stdin.pipe(socket).pipe(process.stdout);
	socket.once("close", () => process.exit());
} else {
	// Native Linux can bind-mount the Unix socket directly. Docker Desktop uses a
	// framed stdin/stdout stream to the same host socket across the VM boundary.
	const mux = kind === "stdio" ? createMux(process.stdin, process.stdout) : null;
	const server = createServer(client => {
		if (mux) return mux.open(client);
		const upstream = createConnection(address);
		upstream.on("error", () => client.destroy());
		client.on("error", () => upstream.destroy());
		client.pipe(upstream).pipe(client);
	});
	const port = await listenIsolated(server);
	process.stdout.write(JSON.stringify({ port }) + "\n");
	process.stdin.resume();
	process.stdin.once("end", () => process.exit());
}
