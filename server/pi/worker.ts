import { describeError, type ToChild, type ToHost, type WorkerAction } from "./ipc.js";
import { SessionRuntime, type HostCall } from "./runtime.js";

let session: SessionRuntime | undefined;
let opening: Promise<unknown> | undefined;
let closing: Promise<void> | undefined;
let sequence = 0;
const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();

function send(packet: ToHost) {
	if (!process.connected || !process.send) return;
	process.send(packet, (error: Error | null) => { if (error) void close(); });
}

const host: HostCall = (name, args) => new Promise((resolve, reject) => {
	if (!process.connected || closing) return reject(Error("Pi host disconnected"));
	const id = ++sequence;
	pending.set(id, { resolve, reject });
	send({ type: "host", id, name, args });
});

function close() {
	return closing ??= (async () => {
		for (const { reject } of pending.values()) reject(Error("Pi host disconnected"));
		pending.clear();
		try {
			await opening?.catch(() => {});
			await session?.dispose();
		} finally { process.exit(0); }
	})();
}

async function dispatch(action: WorkerAction): Promise<unknown> {
	if (action.kind === "close") return close();
	if (closing) throw Error("Pi worker is stopping");
	if (action.kind === "start") {
		if (session) throw Error("Pi worker already bound");
		session = new SessionRuntime(action.boot, event => send({ type: "event", event }), host);
		return opening = session.start();
	}
	if (!session) throw Error("Pi worker has not started");
	await opening;
	return session.action(action);
}

let crashing = false;
function crash(error: unknown) {
	if (crashing) return;
	crashing = true;
	const message = describeError(error);
	if (process.connected && process.send) {
		try {
			process.send({ type: "crash", message } satisfies ToHost, () => process.exit(1));
			setTimeout(() => process.exit(1), 250).unref();
			return;
		} catch { /* Fall through to stderr + exit. */ }
	}
	process.stderr.write(message + "\n");
	process.exit(1);
}

process.on("uncaughtException", crash);
process.on("unhandledRejection", crash);
process.on("disconnect", close);
process.on("SIGTERM", close);
process.on("message", (message: ToChild) => {
	if (message.type === "reply") {
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		if (message.ok) request.resolve(message.result);
		else request.reject(Error(message.error));
	} else if (message.type === "action") {
		void dispatch(message.action).then(
			result => send({ type: "result", id: message.id, ok: true, result }),
			error => send({ type: "result", id: message.id, ok: false, error: describeError(error) }),
		);
	}
});
