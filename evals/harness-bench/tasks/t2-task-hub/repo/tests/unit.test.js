import test from "node:test";
import assert from "node:assert/strict";
import { validateCreateInput, HttpError } from "../src/protocol.js";
import { createTaskHubServer } from "../src/server.js";
import { TaskHubClient } from "../src/client.js";

test("validateCreateInput trims title and rejects empty title", () => {
	assert.deepEqual(validateCreateInput({ title: "  build  ", payload: { env: "prod" } }), {
		title: "build",
		payload: { env: "prod" },
	});
	assert.throws(() => validateCreateInput({ title: "   " }), HttpError);
});

test("server creates, retrieves and lists jobs", async () => {
	const hub = await createTaskHubServer({ dbPath: ":memory:", port: 0 });
	try {
		const client = new TaskHubClient(hub.url);
		assert.deepEqual(await client.health(), { ok: true });
		const created = await client.createJob({ title: "compile", payload: { target: "linux" } });
		assert.equal(created.status, "queued");
		assert.equal(created.title, "compile");

		const res = await fetch(`${hub.url}/jobs/${created.id}`);
		assert.equal(res.status, 200);
		const fetched = await res.json();
		assert.equal(fetched.job.id, created.id);

		const listRes = await fetch(`${hub.url}/jobs`);
		const listed = await listRes.json();
		assert.equal(listed.jobs.length, 1);
	} finally {
		await hub.close();
	}
});
