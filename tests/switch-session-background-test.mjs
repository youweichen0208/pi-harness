import assert from "node:assert/strict";
import { offlineCase } from "./lib/pi-suite.mjs";
import { textOf } from "./lib/pi-workbench.mjs";

await offlineCase("background-switch", async c => {
	const gate = Promise.withResolvers();
	const requests = ["hold the first conversation", "second separate conversation", "restore first"];
	c.reply = async (body, n) => {
		assert(JSON.stringify(body.messages).includes(requests[n - 1]));
		if (n === 1) await gate.promise;
		return "answer-" + n;
	};
	const wire = await c.start();
	const first = wire.id;
	try {
		const request = await wire.submit(requests[0]);
		await wire.wait(() => wire.state.isStreaming && c.requests.length === 1, "in-flight conversation");
		wire.send({ type: "new_chat" });
		await wire.wait(() => wire.id !== first && wire.state.runtime?.ready, "second conversation");
		const second = wire.id;
		assert(!wire.state.isStreaming);
		const offset = wire.events.length;
		wire.send({ type: "delete_session", path: first });
		await wire.wait(() => wire.events.slice(offset).some(e => e.type === "notice" && /busy/i.test(e.text)), "busy deletion refused");
		assert.equal(await wire.turn(requests[1]), "answer-2");
		assert(!JSON.stringify(c.requests[1].messages).includes(requests[0]));
		gate.resolve();
		await wire.wait(() => wire.events.slice(offset).some(e => e.type === "conversations" &&
			e.activeId === second && e.conversations.some(row => row.id === first && !row.isStreaming && row.messageCount >= 2)), "background completion");
		assert.equal(wire.id, second);
		assert.equal(textOf(wire.messages.at(-1)), "answer-2");
		assert(!JSON.stringify(wire.messages).includes("answer-1"));
		wire.send({ type: "switch_conversation", id: first });
		await wire.wait(() => wire.id === first && !wire.state.isStreaming && textOf(wire.messages.at(-1)) === "answer-1", "restored reply");
		wire.send({ type: "query_prompt_receipt", requestId: request.requestId });
		await wire.wait(() => wire.events.slice(offset).some(e => e.type === "prompt_result" && e.requestId === request.requestId &&
			e.conversationId === first && e.receipt === "accepted"), "receipt after switch");
		assert.equal(await wire.turn(requests[2]), "answer-3");
		assert(JSON.stringify(c.requests[2].messages).includes("answer-1"));
		assert(!JSON.stringify(c.requests[2].messages).includes(requests[1]));
		assert.equal(c.requests.length, 3);
		c.evidence.push("busy delete rejected, background result isolated, receipt and history restored without replay");
	} finally { gate.resolve(); }
});
