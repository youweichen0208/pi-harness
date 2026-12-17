// Hold the provider open so assertions cover the native SDK queues in flight.
import assert from "node:assert/strict";
import { offlineCase } from "./lib/pi-suite.mjs";
import { textOf } from "./lib/pi-workbench.mjs";

await offlineCase("native-queues", async c => {
	const first = Promise.withResolvers(), second = Promise.withResolvers();
	c.reply = (_, n) => [first.promise, "steered", "followed", second.promise][n - 1];
	const wire = await c.start(), conversationId = wire.id;
	try {
		await wire.submit("initial");
		await wire.wait(() => c.requests.length === 1 && wire.state.isStreaming, "initial turn");
		await wire.submit("after", { queue: true });
		await wire.submit("now");
		await wire.wait(() => wire.state.queue.steering.includes("now") && wire.state.queue.followUp.includes("after"), "both queues");
		first.resolve("before");
		await wire.wait(() => !wire.state.isStreaming && textOf(wire.messages.at(-1)) === "followed", "native ordered delivery");
		assert.equal(c.requests.length, 3);
		assert.equal(textOf(c.requests[1].messages.at(-1)), "now");
		assert.equal(textOf(c.requests[2].messages.at(-1)), "after");
		assert.deepEqual(wire.messages.filter(m => m.role === "user").map(textOf), ["initial", "now", "after"]);
		await wire.submit("cancel");
		await wire.wait(() => c.requests.length === 4, "held turn");
		await wire.submit("discard-steer");
		await wire.submit("discard-follow", { queue: true });
		await wire.wait(() => wire.state.queue.steering.length && wire.state.queue.followUp.length, "pending items");
		wire.send({ type: "clear_queue", conversationId });
		await wire.wait(() => !wire.state.queue.steering.length && !wire.state.queue.followUp.length, "empty queues");
		assert(wire.state.isStreaming, "clearing the queue must not abort an admitted turn");
		wire.send({ type: "abort" });
		await wire.wait(() => !wire.state.isStreaming, "interruption");
		assert.equal(c.requests.length, 4);
		assert(!JSON.stringify(wire.messages).includes("discard-"));
	} finally { first.resolve("released"); second.resolve("released"); }
});
