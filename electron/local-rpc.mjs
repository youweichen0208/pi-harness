import { createServer, createConnection } from "node:net";
import { chmod, lstat, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const MAX_BYTES = 64 * 1024;

/** Bounded newline-delimited RPC. Secrets travel only over a private Unix socket. */
export function attachRpc(socket, handlers = {}, timeoutMs = 30_000) {
	let buffer = "";
	let bytes = 0;
	let closed = false;
	const pending = new Map();
	socket.setEncoding("utf8");
	const send = message => {
		const data = JSON.stringify(message) + "\n";
		if (Buffer.byteLength(data) > MAX_BYTES) throw new Error("RPC message too large");
		if (closed) throw new Error("RPC disconnected");
		socket.write(data);
	};
	const dispose = () => {
		closed = true;
		for (const { reject, timer } of pending.values()) {
			clearTimeout(timer);
			reject(new Error("RPC disconnected"));
		}
		pending.clear();
	};
	socket.on("error", dispose);
	socket.on("close", dispose);
	socket.on("data", chunk => {
		buffer += chunk;
		bytes += Buffer.byteLength(chunk);
		if (bytes > MAX_BYTES) { socket.destroy(); return; }
		let newline;
		while ((newline = buffer.indexOf("\n")) >= 0) {
			const line = buffer.slice(0, newline);
			buffer = buffer.slice(newline + 1);
			bytes = Buffer.byteLength(buffer);
			let message;
			try { message = JSON.parse(line); } catch { socket.destroy(); return; }
			if (!message || typeof message.id !== "string") { socket.destroy(); return; }
			if (typeof message.method === "string") {
				const handler = Object.hasOwn(handlers, message.method) && handlers[message.method];
				void Promise.resolve().then(() => {
					if (typeof handler !== "function") throw new Error("Unknown method");
					return handler(message.params);
				}).then(
					result => { if (!closed) send({ id: message.id, result }); },
					() => { if (!closed) send({ id: message.id, error: true }); },
				).catch(() => socket.destroy());
			} else {
				const request = pending.get(message.id);
				if (!request) continue;
				pending.delete(message.id);
				clearTimeout(request.timer);
				if (message.error) request.reject(new Error("RPC request rejected"));
				else request.resolve(message.result);
			}
		}
	});
	return {
		get connected() { return !closed; },
		call(method, params) {
			return new Promise((resolve, reject) => {
				if (closed || pending.size >= 32) { reject(new Error("RPC unavailable")); return; }
				const id = randomUUID();
				const timer = setTimeout(() => {
					pending.delete(id);
					reject(new Error("RPC timed out"));
				}, timeoutMs);
				pending.set(id, { resolve, reject, timer });
				try { send({ id, method, params }); } catch (error) {
					pending.delete(id);
					clearTimeout(timer);
					reject(error);
				}
			});
		},
		close() { socket.destroy(); },
	};
}

/** Parent directory must already be owned by this user with mode 0700. */
export async function listenPrivateRpc(path, onConnection, { replaceStale = false } = {}) {
	const { dirname } = await import("node:path");
	const parent = await lstat(dirname(path));
	if (!parent.isDirectory() || parent.uid !== process.getuid() || (parent.mode & 0o077)) {
		throw new Error("RPC directory must be private to the current user");
	}
	if (replaceStale) await unlink(path).catch(error => { if (error.code !== "ENOENT") throw error; });
	const server = createServer(onConnection);
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(path, () => { server.removeListener("error", reject); resolve(); });
	});
	await chmod(path, 0o600);
	return async () => {
		await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
		await unlink(path).catch(error => { if (error.code !== "ENOENT") throw error; });
	};
}

export async function connectPrivateRpc(path, handlers, timeoutMs) {
	const socket = createConnection(path);
	const rpc = attachRpc(socket, handlers, timeoutMs);
	await new Promise((resolve, reject) => {
		socket.once("connect", resolve);
		socket.once("error", reject);
	});
	return rpc;
}
