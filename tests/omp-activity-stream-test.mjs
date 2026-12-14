import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { offlineCase } from "./lib/omp-suite.mjs";
import { nonce } from "./lib/omp-case-utils.mjs";

await offlineCase("stream-and-topics", async c => {
	const main = nonce(), answer = nonce(), follow = nonce(), draft = "Follow this step " + nonce();
	c.reply = (body, n) => {
		const input = JSON.stringify(body.messages);
		if (n === 1) return main;
		if (n === 2) { assert(input.includes(main)); return answer; }
		if (n === 3) {
			assert(input.includes(follow) && input.includes(answer));
			assert(input.includes("<inject>"), "No native steering request");
			return "Proposed change:\n<inject>" + draft + "</inject>";
		}
		assert(!input.includes(answer) && !input.includes(draft), "A side answer entered model context without consent");
		return "settled";
	};
	let wire = await c.start();
	const conversationId = wire.id;
	const settings = { messageUpdates: "full", subagents: "progress", omitted: ["turn_start", "turn_end"] };
	const stream = values => wire.send({ type: "omp_stream_settings", conversationId, settings: values });
	stream(settings);
	await wire.wait(() => wire.activity.stream?.messageUpdates === "full", "full snapshots");
	assert.deepEqual(wire.activity.stream, settings);
	assert.equal(await wire.turn("Keep this context."), main);
	assert(!wire.activity.events.some(e => e.name === "turn_start"));
	assert(wire.events.some(e => e.type === "message_delta" && e.assistantMessageEvent.delta === main));
	wire.action("btw", { text: "Original topic" });
	const record = await wire.wait(() => wire.activity.questions.find(q => q.answer === answer && q.status === "complete"), "initial topic");
	wire.action("btw", { id: record.id, text: follow, inject: true });
	await wire.wait(() => wire.activity.questions.some(q => q.id === record.id && q.inject === draft && q.status === "complete"), "follow-up draft");
	async function history() {
		const requestId = randomUUID();
		const { records } = await wire.request({ type: "omp_activity", action: "btw_history", conversationId, requestId },
			m => m.type === "omp_btw_history" && m.requestId === requestId);
		assert.equal(records.length, 1);
		assert.equal(records[0].id, record.id);
		assert.deepEqual(records[0].turns.map(turn => turn.question), ["Original topic", follow]);
		assert.equal(records[0].turns[0].answer, answer);
		assert.equal(records[0].turns[1].inject, draft);
	}
	await history();
	stream({ messageUpdates: "delta", subagents: "off", omitted: [] });
	await wire.wait(() => wire.activity.stream?.subagents === "off", "restore all events");
	assert.equal(await wire.turn("Check normal stream"), "settled");
	assert(wire.activity.events.some(e => e.name === "turn_start"));
	assert(!JSON.stringify(wire.messages).includes(follow));
	wire = await c.restart();
	await history();
	assert.equal(c.requests.length, 4);
	c.evidence.push("native full and delta, safe event selection, multi-turn BTW draft recovered without injection");
});
