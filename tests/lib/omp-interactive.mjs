import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export const settings = { models: { offline: true }, plan: { enabled: true } };

export function planFixture(body) {
	if (!body.tools?.length) return "Plan fixture";
	if (!body.tools.some(t => t.name.endsWith("propose"))) return "execution-complete";
	const context = JSON.stringify(body.messages);
	if (JSON.stringify(body.messages.at(-1)).includes("Successfully wrote")) return { name: "propose", input: { title: "Fixture" } };
	const step = context.includes("ensure-tests") ? "Include regression tests" : "First draft";
	return { name: "write", input: { path: "local://fixture-plan.md", content: "# Fixture plan\n\n## Steps\n\n" + step + "\n" } };
}

export async function interaction(wire, action, ok = true) {
	const requestId = randomUUID();
	const result = await wire.request({ type: "omp_interaction", requestId, conversationId: wire.id, generation: wire.state.omp.interactive?.generation, action },
		e => e.type === "omp_interaction_result" && e.requestId === requestId);
	assert.equal(result.ok, ok, result.error);
}

export const reviewAction = (review, action, fields = {}) => ({ kind: "review", reviewId: review.id, revision: review.revision, action, ...fields });
