import type { Socket } from "node:net";

/** A PTY also carries untrusted terminal output. Only the private pipe can
 * register a job, request output, or announce an extension binding. */
export function receiveLines(socket: Socket, receive: (value: unknown) => void) {
	let buffer = "";
	socket.setEncoding("utf8");
	socket.on("error", () => socket.destroy());
	socket.on("data", chunk => {
		buffer += chunk;
		let end;
		while ((end = buffer.indexOf("\n")) >= 0) {
			if (end > 256_000) return socket.destroy();
			try { receive(JSON.parse(buffer.slice(0, end))); }
			catch { socket.destroy(); return; }
			buffer = buffer.slice(end + 1);
		}
		if (buffer.length > 256_000) socket.destroy();
	});
}
export function sendLine(socket: Socket, value: unknown) {
	if (!socket.destroyed) socket.write(JSON.stringify(value) + "\n");
}
