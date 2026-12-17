import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { toolName } from "./pi-workbench.mjs";

export const nonce = () => randomBytes(8).toString("hex");
export const call = (name, input) => ({ name, input });
export const read = path => call("read", { path });
export const includes = (reply, value) => assert(reply.includes(value), "Final answer missing independent verification value");

// Fail a fixed sequence as soon as either the workbench projection or the
// outgoing transcript contradicts it. Never rewrite the model's next turn.
export function expectToolSequence(c, ...expected) {
	const message = "Expected exactly one successful call per step in order: " + expected.join(", ");
	const invalid = calls => calls.some((actual, i) => actual !== expected[i]);
	c.beforeForward = body => {
		const sent = (body?.messages ?? []).flatMap(m => m.role === "assistant" && Array.isArray(m.content)
			? m.content.filter(b => b.type === "tool_use").map(b => toolName(b.name)) : []);
		if (invalid(sent) || invalid([...c.tools.values()])) throw Error(message);
	};
	return () => assert.deepEqual([...c.tools.values()], expected, message);
}
