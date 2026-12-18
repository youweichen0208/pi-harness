import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function connectMockAgent(wire, mock, model) {
	let nodeId;
	const agent = () => wire.events.findLast(m => m.type === "node_event" && m.event === "agent_state" && m.nodeId === nodeId)?.data.agent;
	const node = async (action, payload = {}, conversationId) => {
		const requestId = randomUUID();
		wire.send({ type: "node_request", action, requestId, payload, nodeId, conversationId });
		const response = await wire.wait(() => wire.events.find(m => m.type === "node_event" && m.requestId === requestId && ["result", "failure"].includes(m.event)), action);
		assert.equal(response.event, action === "connect" ? "failure" : "result", "Unexpected SSH outcome: " + action);
		return response.data;
	};
	nodeId = (await node("save", { name: "Ephemeral", host: "127.0.0.1", port: mock.port, username: "tester",
		auth: "password", secret: "secret123", persist: false, defaultDir: "/home/test" })).id;
	await node("connect");
	const trust = await wire.wait(() => wire.events.find(m => m.event === "trust_required" && m.nodeId === nodeId), "loopback SSH trust");
	assert.equal(trust.data.fingerprint, mock.fingerprint);
	await node("trust", { fingerprint: mock.fingerprint });
	await wire.wait(() => agent()?.phase === "ready" && agent().model?.id === model, "SSH model binding");
	return { agent, node, nodeId };
}
