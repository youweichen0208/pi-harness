import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, chmod, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachRpc, listenPrivateRpc, connectPrivateRpc } from "../electron/local-rpc.mjs";

test("private RPC: duplex, rejected methods, timeout, disconnect and permissions", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-rpc-"));
	const path = join(dir, "rpc.sock");
	let peer;
	let client;
	let stop;
	try {
		stop = await listenPrivateRpc(path, socket => {
			peer = attachRpc(socket, { echo: value => value, wait: () => new Promise(() => {}) }, 50);
		});
		assert.equal((await stat(path)).mode & 0o777, 0o600);
		client = await connectPrivateRpc(path, { ready: () => true }, 50);
		assert.deepEqual(await client.call("echo", { value: 1 }), { value: 1 });
		assert.equal(await peer.call("ready"), true);
		await assert.rejects(client.call("constructor"), /rejected/);
		await assert.rejects(client.call("wait"), /timed out/);
		const waiting = client.call("wait");
		peer.close();
		await assert.rejects(waiting, /disconnected/);
	} finally {
		client?.close();
		peer?.close();
		await stop?.();
		await rm(dir, { recursive: true, force: true });
	}
});

test("rejects a shared directory", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-rpc-"));
	try {
		await chmod(dir, 0o755);
		await assert.rejects(listenPrivateRpc(join(dir, "rpc.sock"), () => {}), /private/);
	} finally { await rm(dir, { recursive: true, force: true }); }
});
