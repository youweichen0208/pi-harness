import assert from "node:assert/strict";
import { tsImport } from "tsx/esm/api";
import { setTimeout as delay } from "node:timers/promises";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

export async function verify(repo) {
	const src = repo + "/packages/query-core/src";
	const { QueryClient, MutationObserver, onlineManager, hydrate, dehydrate } = await tsImport(src + "/index.ts", import.meta.url);
	const checks = [];
	async function check(group, name, body, regression = false) {
		const client = new QueryClient({ defaultOptions: { mutations: { retry: false, gcTime: Infinity } } });
		client.mount();
		let timeout;
		try {
			await Promise.race([body(client), new Promise((_, reject) => { timeout = setTimeout(() => reject(Error("scheduler stalled")), 3500); })]);
			checks.push({ group, name, ok: true, regression });
		} catch (e) { checks.push({ group, name, ok: false, regression, detail: String(e.message).slice(0, 220) }); }
		finally { clearTimeout(timeout); client.clear(); client.unmount(); onlineManager.setOnline(true); }
	}
	const action = (c, id, fn, opts) => new MutationObserver(c, { ...(id && { scope: { id } }), mutationFn: fn, ...opts });
	const gate = () => Promise.withResolvers();
	await check("legacy", "plain_queries_and_cache", async c => {
		assert.equal(await c.fetchQuery({ queryKey: ["a"], queryFn: () => 7 }), 7);
		assert.equal(await action(c, null, async () => 4).mutate(), 4);
		assert.equal(c.getMutationCache().getAll().length, 1);
		c.getMutationCache().clear(); assert.equal(c.getMutationCache().getAll().length, 0);
	}, true);
	await check("types", "public_types", async () => {
		writeFileSync("/tmp/consumer.ts", "import type { MutationOptions, MutationObserverOptions, MutationScope } from '" + src + "';\n" +
			"const scope: MutationScope = {id:'track'}; const a: MutationOptions = {scope}; const b: MutationObserverOptions = {scope};\n" +
			"// @ts-expect-error wrong id type\nconst c: MutationScope = {id:3};");
		execFileSync("tsc", ["--noEmit", "--skipLibCheck", "--strict", "--target", "es2022", "--moduleResolution", "node", "/tmp/consumer.ts"], { timeout: 20000 });
	});
	await check("ordering", "fifo_pending_and_release", async c => {
		const release = gate(), starts = [];
		const observers = [0, 1, 2].map(i => action(c, "same", async () => { starts.push(i); if (!i) await release.promise; return i; }));
		const results = observers.map(o => o.mutate());
		await delay(8);
		const before = [...starts], waiting = observers[1].getCurrentResult();
		release.resolve();
		assert.deepEqual(await Promise.all(results), [0, 1, 2]);
		assert.deepEqual(before, [0]); assert.deepEqual(starts, [0, 1, 2]);
		assert.equal(waiting.status, "pending"); assert.equal(waiting.isPaused, true);
		assert.equal(observers[1].getCurrentResult().isPaused, false);
	});
	await check("ordering", "retry_before_unlock_even_on_error", async c => {
		const seen = [];
		const fail = action(c, "retry", async () => { seen.push("retry"); throw Error("failed"); }, { retry: 1, retryDelay: 5 });
		const next = action(c, "retry", async () => seen.push("next"));
		const result = await Promise.allSettled([fail.mutate(), next.mutate()]);
		assert.deepEqual(result.map(r => r.status), ["rejected", "fulfilled"]);
		assert.deepEqual(seen, ["retry", "retry", "next"]);
	});
	await check("isolation", "independent_clients_and_unscoped_parallelism", async c => {
		const second = new QueryClient(), release = gate(), seen = [];
		const pending = [[c, "a"], [c, "a"], [c, "b"], [second, "a"], [c, null], [c, null]].map(([client, key], i) =>
			action(client, key, async () => { seen.push(i); await release.promise; }).mutate());
		await delay(10); const started = [...seen]; release.resolve();
		await Promise.all(pending); second.clear();
		assert.deepEqual(started.sort(), [0, 2, 3, 4, 5]); assert.equal(seen.at(-1), 1);
	});
	await check("persistence", "offline_snapshot_restore", async c => {
		onlineManager.setOnline(false);
		const key = ["draft"], run = () => action(c, "offline", async () => 1, { mutationKey: key }).mutate();
		const pending = [run(), run()];
		await delay(8);
		const dehydrated = JSON.parse(JSON.stringify(dehydrate(c)));
		const other = new QueryClient();
		const seen = [];
		other.setMutationDefaults(key, { mutationFn: async () => { seen.push("start"); await delay(8); seen.push("end"); } });
		hydrate(other, dehydrated);
		onlineManager.setOnline(true);
		await Promise.all([other.resumePausedMutations(), ...pending]);
		assert.deepEqual(dehydrated.mutations.map(m => m.scope?.id), ["offline", "offline"]);
		assert.deepEqual(seen, ["start", "end", "start", "end"]);
		other.clear();
	});
	return checks;
}
