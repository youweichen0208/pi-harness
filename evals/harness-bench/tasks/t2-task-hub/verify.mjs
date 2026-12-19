import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

async function waitForReadyLine(child, timeoutMs = 8000) {
	return new Promise((resolve, reject) => {
		let out = "", err = "";
		const timer = setTimeout(() => reject(Error(`CLI server did not print READY within ${timeoutMs}ms (stdout=${out}, stderr=${err})`)), timeoutMs);
		const onData = chunk => {
			out += chunk.toString("utf8");
			const match = /READY\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(out);
			if (match) {
				clearTimeout(timer);
				child.stdout.off("data", onData);
				resolve(match[1]);
			}
		};
		child.stdout.on("data", onData);
		child.stderr.on("data", chunk => { err += chunk.toString("utf8"); });
		child.once("exit", code => {
			clearTimeout(timer);
			reject(Error(`CLI server exited early with code ${code}: ${err || out}`));
		});
	});
}

export async function verify(repoDir) {
	const checks = [];
	const runCheck = async (name, fn) => {
		try {
			await fn();
			checks.push({ name, ok: true });
		} catch (error) {
			checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
		}
	};

	await runCheck("repo_tests_pass", () => {
		execFileSync(process.execPath, ["--test", "tests/unit.test.js"], { cwd: repoDir, encoding: "utf8", timeout: 20000 });
	});

	const bust = `?v=${Date.now()}`;
	const protocolMod = await import(pathToFileURL(join(repoDir, "src/protocol.js")).href + bust);
	const metricsMod = await import(pathToFileURL(join(repoDir, "src/metrics.js")).href + bust);
	const serverMod = await import(pathToFileURL(join(repoDir, "src/server.js")).href + bust);
	const clientMod = await import(pathToFileURL(join(repoDir, "src/client.js")).href + bust);

	await runCheck("protocol_transitions_exported", () => {
		assert.equal(typeof protocolMod.assertTransition, "function");
		assert.equal(typeof protocolMod.validateStatusInput, "function");
		protocolMod.assertTransition("queued", "running");
		protocolMod.assertTransition("queued", "cancelled");
		protocolMod.assertTransition("running", "completed");
		protocolMod.assertTransition("running", "failed");
		protocolMod.assertTransition("running", "cancelled");
		for (const [from, to] of [["queued", "completed"], ["queued", "failed"], ["completed", "running"], ["failed", "queued"], ["cancelled", "running"]]) {
			assert.throws(() => protocolMod.assertTransition(from, to), err => err?.status === 409);
		}
	});

	await runCheck("metrics_formula_exact", () => {
		const summary = metricsMod.summarizeMetrics([
			{ status: "queued", durationMs: null },
			{ status: "running", durationMs: null },
			{ status: "completed", durationMs: 100 },
			{ status: "completed", durationMs: 200 },
			{ status: "completed", durationMs: 300 },
			{ status: "failed", durationMs: 500 },
			{ status: "cancelled", durationMs: null },
		]);
		assert.equal(summary.total, 7);
		assert.deepEqual(summary.byStatus, { queued: 1, running: 1, completed: 3, failed: 1, cancelled: 1 });
		assert(Math.abs(summary.failureRate - 0.25) < 1e-6, `Expected failureRate 0.25, got ${summary.failureRate}`);
		assert.equal(summary.durationMs.count, 4);
		assert.equal(summary.durationMs.p50, 200);
		assert.equal(summary.durationMs.p95, 500);

		const empty = metricsMod.summarizeMetrics([]);
		assert.equal(empty.total, 0);
		assert.equal(empty.failureRate, 0);
		assert.equal(empty.durationMs.count, 0);
		assert.equal(empty.durationMs.p50, null);
		assert.equal(empty.durationMs.p95, null);
	});

	let hub;
	try {
		hub = await serverMod.createTaskHubServer({ dbPath: ":memory:", port: 0, eventBufferSize: 50 });
		const client = new clientMod.TaskHubClient(hub.url);
		const receivedLive = [];
		const liveAbort = new AbortController();
		const subPromise = typeof client.subscribeEvents === "function"
			? client.subscribeEvents({
				signal: liveAbort.signal,
				onEvent: ev => receivedLive.push(ev),
			}).catch(() => {})
			: Promise.resolve();
		await delay(80);

		let firstJob;
		await runCheck("idempotency_create_replay_and_conflict", async () => {
			const r1 = await fetch(`${hub.url}/jobs`, {
				method: "POST",
				headers: { "content-type": "application/json", "idempotency-key": "idem-1" },
				body: JSON.stringify({ title: "deploy", payload: { b: 2, a: 1 } }),
			});
			assert.equal(r1.status, 201);
			firstJob = (await r1.json()).job;
			assert.equal(firstJob.status, "queued");

			// Same key + same logical payload (different key order) -> 200 same id
			const r2 = await fetch(`${hub.url}/jobs`, {
				method: "POST",
				headers: { "content-type": "application/json", "idempotency-key": "idem-1" },
				body: JSON.stringify({ title: "deploy", payload: { a: 1, b: 2 } }),
			});
			assert.equal(r2.status, 200);
			const j2 = (await r2.json()).job;
			assert.equal(j2.id, firstJob.id);

			// Same key + different payload -> 409
			const r3 = await fetch(`${hub.url}/jobs`, {
				method: "POST",
				headers: { "content-type": "application/json", "idempotency-key": "idem-1" },
				body: JSON.stringify({ title: "deploy", payload: { a: 999 } }),
			});
			assert.equal(r3.status, 409);
			const err3 = await r3.json();
			assert.equal(err3?.error?.code, "IDEMPOTENCY_CONFLICT");
		});

		await runCheck("state_machine_and_duration_tracking", async () => {
			assert(firstJob?.id, "firstJob was not created");
			assert.equal(typeof client.updateStatus, "function", "TaskHubClient.updateStatus is missing");
			// Illegal queued -> completed
			const bad = await fetch(`${hub.url}/jobs/${firstJob.id}/status`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ status: "completed" }),
			});
			assert.equal(bad.status, 409);

			// Legal queued -> running
			const running = await client.updateStatus(firstJob.id, "running");
			assert.equal(running.status, "running");
			assert.equal(typeof running.startedAt, "number");
			await delay(25);

			// Legal running -> completed
			const done = await client.updateStatus(firstJob.id, "completed");
			assert.equal(done.status, "completed");
			assert.equal(typeof done.finishedAt, "number");
			assert.equal(typeof done.durationMs, "number");
			assert(done.durationMs >= 0);

			// Terminal completed -> running rejected
			const bad2 = await fetch(`${hub.url}/jobs/${firstJob.id}/status`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ status: "running" }),
			});
			assert.equal(bad2.status, 409);
		});

		await runCheck("list_filter_and_pagination", async () => {
			const j2 = await client.createJob({ title: "job-2", payload: { n: 2 } });
			const j3 = await client.createJob({ title: "job-3", payload: { n: 3 } });
			await client.updateStatus(j2.id, "running");
			await client.updateStatus(j2.id, "failed", { error: "boom" });
			await client.updateStatus(j3.id, "cancelled");

			const failedOnly = await client.listJobs({ status: "failed" });
			assert.equal(failedOnly.length, 1);
			assert.equal(failedOnly[0].id, j2.id);
			assert.equal(failedOnly[0].error, "boom");

			const page1 = await client.listJobs({ limit: 2, offset: 0 });
			const page2 = await client.listJobs({ limit: 2, offset: 2 });
			assert.equal(page1.length, 2);
			assert.equal(page2.length, 1);
			assert.equal(new Set([...page1, ...page2].map(j => j.id)).size, 3);

			const badStatus = await fetch(`${hub.url}/jobs?status=bogus`);
			assert.equal(badStatus.status, 400);
		});

		await runCheck("metrics_endpoint_live", async () => {
			const metrics = await client.getMetrics();
			assert.equal(metrics.total, 3);
			assert.equal(metrics.byStatus.completed, 1);
			assert.equal(metrics.byStatus.failed, 1);
			assert.equal(metrics.byStatus.cancelled, 1);
			assert(Math.abs(metrics.failureRate - 0.5) < 1e-6);
			assert.equal(metrics.durationMs.count, 2);
			assert.equal(typeof metrics.durationMs.p50, "number");
			assert.equal(typeof metrics.durationMs.p95, "number");
		});

		await delay(80);
		liveAbort.abort();
		await subPromise;

		await runCheck("sse_live_events_and_no_idempotent_duplicate", () => {
			assert.equal(typeof client.subscribeEvents, "function", "TaskHubClient.subscribeEvents is missing");
			assert(firstJob?.id, "firstJob was not created");
			// Expect created(1), running(2), completed(3), created j2(4), created j3(5), running j2(6), failed j2(7), cancelled j3(8) => 8 events
			assert(receivedLive.length >= 8, `Expected >=8 live SSE events, got ${receivedLive.length}`);
			const createdFirstCount = receivedLive.filter(e => e.event === "job.created" && e.data?.job?.id === firstJob.id).length;
			assert.equal(createdFirstCount, 1, "Idempotent replay must not emit a duplicate job.created event");
			for (let i = 1; i < receivedLive.length; i++) {
				assert(receivedLive[i].id > receivedLive[i - 1].id, "SSE event IDs must be strictly monotonic");
			}
		});

		await runCheck("sse_last_event_id_replay", async () => {
			assert.equal(typeof client.subscribeEvents, "function", "TaskHubClient.subscribeEvents is missing");
			assert(receivedLive.length >= 4, "Need at least 4 live events before testing Last-Event-ID replay");
			const pivotId = receivedLive[2].id;
			const expectedAfter = receivedLive.filter(e => e.id > pivotId).map(e => e.id);
			const replayed = [];
			const abort = new AbortController();
			const done = client.subscribeEvents({
				lastEventId: pivotId,
				signal: abort.signal,
				onEvent: ev => {
					replayed.push(ev);
					if (replayed.length >= expectedAfter.length) abort.abort();
				},
			}).catch(() => {});
			await Promise.race([done, delay(1500).then(() => abort.abort())]);
			assert.deepEqual(replayed.map(e => e.id), expectedAfter);
		});
	} finally {
		await hub?.close().catch(() => {});
	}

	await runCheck("client_retries_5xx_with_same_idempotency_key_and_stops_on_4xx", async () => {
		let attempts = 0;
		const seenKeys = [];
		const flaky = createServer((req, res) => {
			attempts++;
			seenKeys.push(req.headers["idempotency-key"]);
			if (attempts < 3) {
				res.writeHead(503, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: { code: "BUSY", message: "try again" } }));
				return;
			}
			res.writeHead(201, { "content-type": "application/json" });
			res.end(JSON.stringify({ job: { id: "retried-1", title: "ok", status: "queued" } }));
		});
		await new Promise(done => flaky.listen(0, "127.0.0.1", done));
		const flakyPort = flaky.address().port;
		try {
			const client = new clientMod.TaskHubClient(`http://127.0.0.1:${flakyPort}`);
			const job = await client.createJob({ title: "ok", payload: {}, idempotencyKey: "retry-k1", maxRetries: 3, retryDelayMs: 10 });
			assert.equal(job.id, "retried-1");
			assert.equal(attempts, 3);
			assert.deepEqual(seenKeys, ["retry-k1", "retry-k1", "retry-k1"]);
		} finally {
			flaky.close();
		}

		let badAttempts = 0;
		const rejector = createServer((_req, res) => {
			badAttempts++;
			res.writeHead(400, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: { code: "BAD", message: "bad input" } }));
		});
		await new Promise(done => rejector.listen(0, "127.0.0.1", done));
		const rejectPort = rejector.address().port;
		try {
			const client = new clientMod.TaskHubClient(`http://127.0.0.1:${rejectPort}`);
			await assert.rejects(() => client.createJob({ title: "bad", idempotencyKey: "k-bad", maxRetries: 3, retryDelayMs: 10 }));
			assert.equal(badAttempts, 1, "Client must not retry 4xx responses");
		} finally {
			rejector.close();
		}
	});

	await runCheck("cli_server_starts_ready_and_exits_on_sigterm", async () => {
		const child = spawn(process.execPath, [join(repoDir, "src/server.js")], {
			cwd: repoDir,
			env: { ...process.env, PORT: "0", DB_PATH: ":memory:" },
			stdio: ["ignore", "pipe", "pipe"],
		});
		try {
			const baseUrl = await waitForReadyLine(child);
			const res = await fetch(`${baseUrl}/metrics`);
			assert.equal(res.status, 200);
			const data = await res.json();
			assert.equal(data.total, 0);
			const exited = new Promise(done => child.once("exit", (code, sig) => done({ code, sig })));
			child.kill("SIGTERM");
			const end = await Promise.race([exited, delay(4000).then(() => null)]);
			assert(end !== null, "CLI server did not exit on SIGTERM");
		} finally {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		}
	});

	const passed = checks.filter(c => c.ok).length;
	return { passed, total: checks.length, ok: passed === checks.length, checks };
}
