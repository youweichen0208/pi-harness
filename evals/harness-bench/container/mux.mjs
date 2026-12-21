import { createInterface } from "node:readline";

/** Only the host supplies connect(). The guest cannot choose the destination. */
export function createMux(input, output, connect, onReady = () => {}) {
	const streams = new Map();
	let next = 0;
	const send = (id, event, bytes) => output.write(JSON.stringify([id, event, bytes?.toString("base64")]) + "\n");
	const attach = (id, socket) => {
		streams.set(id, socket);
		socket.once("error", () => socket.destroy());
		socket.on("data", data => {
			if (!send(id, "data", data)) {
				socket.pause();
				output.once("drain", () => socket.resume());
			}
		});
		socket.once("close", () => { if (streams.delete(id)) send(id, "close"); });
		socket.once("end", () => send(id, "end"));
	};
	const lines = createInterface({ input });
	lines.on("line", line => {
		const msg = JSON.parse(line);
		if (!Array.isArray(msg)) return onReady(msg);
		const [id, event, data] = msg;
		if (event === "open" && connect && !streams.has(id)) attach(id, connect());
		if (event === "data") streams.get(id)?.write(Buffer.from(data, "base64"));
		if (event === "end") streams.get(id)?.end();
		if (event === "close") { const socket = streams.get(id); streams.delete(id); socket?.destroy(); }
	});
	lines.once("close", () => { for (const s of streams.values()) s.destroy(); streams.clear(); });
	return { open(socket) { send(++next, "open"); attach(next, socket); } };
}
