// Real Pi child and host process. Only Electron's browser renderer and
// the model are scripted. Never invoke the user's desktop helper.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { offlineCase } from "./lib/pi-suite.mjs";
import { call } from "./lib/pi-case-utils.mjs";
import { requestToolNames } from "./lib/pi-workbench.mjs";

await offlineCase("desktop host generation, Qwen 4 Web images and cancellation", async c => {
	const wire = await c.start();
	const ipc = c.desktopIpc(), calls = [], cancelled = [];
	const image = (await readFile(new URL("../build/icon.png", import.meta.url))).toString("base64");
	const snapshot = randomUUID();
	ipc.on("message", message => {
		if (message.type === "embedded-browser-cancel") cancelled.push(message.id);
		if (message.type !== "embedded-browser") return;
		calls.push(message);
		if (message.args.action === "view") ipc.send({ type: "embedded-browser", id: message.id, result: { image, snapshot, width: 32, height: 32 } });
	});
	const hostId = wire.state.runtime.hostId;
	assert(hostId && !wire.state.runtime.permissions.desktop && !wire.state.runtime.permissions.browserGlobal);
	const second = await c.connect({ clientId: randomUUID() });
	await second.ready();
	assert(!second.state.runtime.permissions);
	const permission = (key, enabled, version = wire.state.runtime.permissions.version) => ({
		type: "omp_permission", conversationId: wire.id, key, enabled, version,
	});
	const refused = async (target, request) => {
		const notice = await target.request(request, m => m.type === "notice" && m.level === "error");
		assert.match(notice.text, /permission unavailable|Conversation changed/);
	};
	await refused(second, permission("desktop", true));
	await refused(wire, permission("desktop", true, "expired"));
	c.reply = (_, n) => [call("embedded_browser", { action: "view" }), "viewed", call("embedded_browser", { action: "read" }), "cancelled", "checked"][n - 1];
	assert.equal(await wire.turn("Inspect the current tab"), "viewed");
	assert.equal(calls.length, 1);
	assert.equal(calls[0].client, c.clientId);
	assert.equal(calls[0].owner, wire.id + "/" + hostId);
	assert.equal(calls[0].global, false);
	const outgoing = c.requests[1].messages.at(-1).content;
	const result = outgoing.find(p => p.type === "tool_result");
	assert(result.content.some(p => p.type === "text" && p.text.includes(snapshot)));
	assert(!result.content.some(p => p.type === "image"));
	assert.equal(outgoing.at(-1).type, "image");
	assert.equal(outgoing.at(-1).source.data, image);
	const file = wire.state.sessionFile;
	const history = await readFile(file, "utf8");
	assert(history.includes(image) && !history.includes("follows the tool results"), "original image stays in Pi's tool result");
	wire.send(permission("browserGlobal", true));
	await wire.wait(() => wire.state.runtime.permissions.browserGlobal, "global Web authorization");
	const pending = wire.turn("Read the tab");
	await wire.wait(() => calls.length === 2 && calls[1].global, "pending background read");
	wire.send(permission("browserGlobal", false));
	assert.equal(await pending, "cancelled");
	assert.deepEqual(cancelled, [calls[1].id]);
	ipc.send({ type: "embedded-browser", id: calls[1].id, result: { text: "LATE_PRIVATE_PAGE" } });
	assert(JSON.stringify(c.requests[3].messages).includes("disabled"));
	const desktop = ["darwin", "win32"].includes(process.platform);
	if (desktop) {
		wire.send(permission("desktop", true));
		await wire.wait(() => wire.state.runtime.permissions.desktop, "one desktop grant");
	}
	const old = permission("desktop", true);
	const reopened = await wire.request({ type: "session_reopen", conversationId: wire.id, reqId: randomUUID() }, m => m.type === "tree_navigate_result");
	assert.equal(reopened.status, "ok");
	assert.notEqual(wire.state.runtime.hostId, hostId);
	assert(!wire.state.runtime.permissions.desktop);
	await refused(wire, old);
	assert.equal(await second.turn("Check these tools"), "checked");
	const otherTools = requestToolNames(c.requests[4]);
	assert(!otherTools.includes("embedded_browser") && !otherTools.includes("desktop_window"));
	assert(!JSON.stringify([wire.events, c.requests]).includes("LATE_PRIVATE_PAGE"));
}, { desktop: true, model: "qwen4-max" });
