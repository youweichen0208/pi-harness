/** Forced recovery of one conversation reopens that conversation's own session file,
 * even when another chat in the same project was written more recently. No model requests. */
import { readFileSync, existsSync } from "node:fs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scrubHostEnv } from "./lib/test-env.mjs";

scrubHostEnv();
const root = mkdtempSync(join(tmpdir(), "pi-force-reset-"));
const agent = join(root, "agent"), cwd = join(root, "work");
mkdirSync(agent); mkdirSync(cwd);
process.env.PI_CODING_AGENT_DIR = agent;
process.env.PI_WEB_DATA_DIR = join(root, "data");
writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultTools: ["read"], retry: { enabled: false } }));
const { ClientSession } = await import("../dist/server/agent-service.js");
const { ClientStateStore } = await import("../dist/server/client-state.js");
const { ThinkingDurationStore } = await import("../dist/server/thinking-timing.js");
let client;
try {
	client = await ClientSession.create("force-reset", cwd, new ClientStateStore(join(root, "client.json")), new ThinkingDurationStore(join(root, "thinking.json")));
	const seed = (conv, text) => {
		const message = { role: "assistant", content: [{ type: "text", text }], api: "openai-completions", provider: "fixture", model: "fixture", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
		conv.session.sessionManager.appendMessage(message);
		conv.session.agent.state.messages = [message];
	};
	const text = conv => conv.session.messages.flatMap(m => m.content).map(b => b.text ?? "").join("");
	const a = client.conv;
	seed(a, "ORIGINAL_A");
	const fileA = a.session.sessionFile;
	assert(await client.newChat());
	const b = client.conv;
	seed(b, "RECENT_B");
	const fileB = b.session.sessionFile;
	assert.notEqual(fileA, fileB);
	// B is the most recently written session of the project.
	utimesSync(fileA, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
	utimesSync(fileB, new Date(), new Date());

	await client.forceResetConversation(a, "forced reset");
	assert.equal(client.convs.get(a.id), a, "the retained A record is recovered in place");
	assert.equal(a.session.sessionFile, fileA, "A reopens its own session file");
	assert.match(text(a), /ORIGINAL_A/, "A keeps its own history");
	assert.doesNotMatch(text(a), /RECENT_B/);
	assert.equal(typeof a.unsubscribe, "function", "background A is subscribed to its new session");
	assert(!a.rebuilding, "a successful rebuild clears the rebuilding mark (issue #65)");
	assert.equal(client.activeId, b.id, "the active chat is unchanged");
	assert.equal(b.session.sessionFile, fileB);
	assert.match(text(b), /RECENT_B/);

	// Issue #65: a rebuild whose runtime creation fails must not leave the
	// conversation bound to the disposed session (prompts to it are silently
	// lost and every turn re-errors). It stays marked — prompts are rejected
	// with a clear message — with no silent switch to a fresh session file,
	// and /restart reopens the original file.
	{
		const work = join(root, "rebuild-broken"); mkdirSync(work);
		const victim = await ClientSession.create("rebuild-broken", work, new ClientStateStore(join(root, "broken.json")), new ThinkingDurationStore(join(root, "broken-thinking.json")));
		const proto = Object.getPrototypeOf(victim);
		const factory = proto.makeRuntimeFactory;
		try {
			const target = victim.conv; seed(target, "ORIGINAL");
			const deadFile = target.session.sessionFile;
			let calls = 0;
			proto.makeRuntimeFactory = function () { calls++; throw new Error("simulated rebuild failure"); };
			await victim.forceResetConversation(target, "broken reset");
			assert.equal(calls, 1, "a failed rebuild does not fall back to a fresh session file");
			assert(target.rebuilding, "a failed rebuild keeps the conversation marked");
			proto.makeRuntimeFactory = factory;
			let accepted; const outcome = new Promise(resolve => { accepted = resolve; });
			await victim.prompt("hello", undefined, false, "guard-rejected", ok => accepted(ok));
			assert.equal(await outcome, false, "prompts to a broken conversation are rejected, not delivered");
			// /restart is the recovery path: it rebuilds from the original file.
			let restarted; const restartOutcome = new Promise(resolve => { restarted = resolve; });
			await victim.prompt("/restart", undefined, false, "broken-restart", ok => restarted(ok));
			assert.equal(await restartOutcome, true, "/restart is accepted on a broken conversation");
			assert(!target.rebuilding, "/restart clears the rebuilding mark");
			assert.equal(target.session.sessionFile, deadFile, "/restart keeps the original session file");
			assert.match(text(target), /ORIGINAL/, "/restart restores the original history");
		} finally {
			proto.makeRuntimeFactory = factory;
			await victim.dispose();
		}
	}
	// Public Stop entry, with deterministic disposal scheduling. Shorten only
	// the settle duration; retain the actual abort/rebuild/bind lifecycle.
	ClientSession.HARD_ABORT_SETTLE_MS = 5;
	// M1 resource admission must keep the conversation kind through the
	// public Stop -> settle timeout -> dispose -> rebuild -> bind path.
	// Only abort settlement is fault-injected; loaders and runtimes are real.
	for (const wiki of [false, true]) {
		const kind = wiki ? "wiki" : "normal";
		const work = join(root, `skill-recovery-${kind}`); mkdirSync(work);
		const victim = await ClientSession.create(`skill-recovery-${kind}`, work,
			new ClientStateStore(join(root, `skill-${kind}.json`)),
			new ThinkingDurationStore(join(root, `skill-${kind}-timing.json`)), wiki);
		try {
			const target = victim.conv; seed(target, `SKILL_RECOVERY_${kind}`);
			const before = target.runtime, file = target.session.sessionFile;
			const subscribe = target.session.subscribe.bind(target.session);
			let staleListener;
			target.session.subscribe = listener => { staleListener = listener; return subscribe(listener); };
			await victim.bindSession(target);
			const late = staleListener;
			target.session.abort = async () => {}; // Return without agent_settled.
			await victim.abort();
			assert.notEqual(target.runtime, before, "public Stop really rebuilt the runtime");
			assert.equal(victim.conv, target, "conversation identity is retained");
			assert.equal(!!target.wiki, wiki, "conversation kind is retained");
			assert.equal(target.session.sessionFile, file, "persistent history stays in its original scope");
			assert.match(text(target), new RegExp(`SKILL_RECOVERY_${kind}`));
			assert.equal(target.rebuilding, false);
			late({ type: "tool_execution_start", toolCallId: "late-image", toolName: "codemode", args: {} });
			late({ type: "tool_execution_end", toolCallId: "late-image", toolName: "codemode", result: { content: [{ type: "image", data: "late", mimeType: "image/png" }] }, isError: false });
			assert(!target.runningToolNames.has("codemode"), "old runtime cannot reactivate the image card");
			assert(!JSON.stringify(target.session.messages).includes('"data":"late"'), "late output cannot enter rebuilt history");
		} finally { await victim.dispose(); }
	}
	for (const mode of ["delete", "dispose"]) {
		const work = join(root, mode); mkdirSync(work);
		const victim = await ClientSession.create(`reset-${mode}`, work, new ClientStateStore(join(root, `${mode}.json`)), new ThinkingDurationStore(join(root, `${mode}-thinking.json`)));
		try {
			const target = victim.conv; seed(target, "ORIGINAL");
			const file = target.session.sessionFile;
			await victim.newChat(); const other = victim.conv; seed(other, "OTHER");
			const otherFile = other.session.sessionFile, otherBytes = readFileSync(otherFile, "utf8");
			const original = target.runtime, dispose = original.dispose.bind(original);
			let release, entered, count = 0;
			const gate = new Promise(resolve => { release = resolve; });
			const started = new Promise(resolve => { entered = resolve; });
			original.dispose = async () => { if (++count === 1) { entered(); await gate; } await dispose(); };
			target.session.abort = async () => {};
			await victim.switchConversation(target.id);
			const stopping = victim.abort();
			await victim.switchConversation(other.id);
			await started;
			if (mode === "delete") await victim.deleteSession(file); else await victim.dispose();
			release(); await stopping;
			assert.equal(target.runtime, original, "removed/disposed conversation must not acquire a new runtime");
			assert.equal(target.unsubscribe, undefined);
			assert.equal(readFileSync(otherFile, "utf8"), otherBytes);
			if (mode === "delete") assert(!existsSync(file));
			else { assert.equal(victim.widgetsTimer, null); assert.equal(victim.stallTimer, null); }
		} finally { await victim.dispose(); }
	}
	// Real SDK extension: shutdown can precede an awaited session_start.
	const extension = join(agent, "lifecycle.mjs");
	writeFileSync(extension, `export default pi => {
		pi.on("session_start", async () => { const s = globalThis.__resetLifecycle; if (!s) return; s.enter(); await s.gate; s.resource = setInterval(() => {}, 60000); s.resource.unref(); s.events.push("start"); });
		pi.on("session_shutdown", () => { const s = globalThis.__resetLifecycle; if (!s) return; clearInterval(s.resource); s.resource = null; s.events.push("shutdown"); });
	};`);
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultTools: ["read"], extensions: [extension] }));
	for (const mode of ["delete", "dispose"]) {
		const work = join(root, `binding-${mode}`); mkdirSync(work);
		const victim = await ClientSession.create(`binding-${mode}`, work, new ClientStateStore(join(root, `binding-${mode}.json`)), new ThinkingDurationStore(join(root, `binding-${mode}-timing.json`)));
		let release;
		try {
			const target = victim.conv; seed(target, "BINDING_TARGET");
			const file = target.session.sessionFile;
			await victim.newChat(); const survivor = victim.conv;
			let enter; const entered = new Promise(resolve => { enter = resolve; });
			const state = globalThis.__resetLifecycle = { gate: new Promise(resolve => { release = resolve; }), enter, events: [], resource: null };
			const reset = victim.forceResetConversation(target, "binding race");
			await entered;
			if (mode === "delete") await victim.deleteSession(file); else await victim.dispose();
			release(); await reset;
			assert.equal(state.resource, null, "late extension resources are disposed");
			assert.equal(state.events.at(-1), "shutdown");
			assert.equal(target.unsubscribe, undefined);
			if (mode === "delete") { assert(!victim.convs.has(target.id)); assert.equal(victim.conv, survivor); assert(!existsSync(file)); }
		} finally { release?.(); clearInterval(globalThis.__resetLifecycle?.resource); delete globalThis.__resetLifecycle; await victim.dispose(); }
	}
	console.log("PASS forced recovery reopens the conversation's own session and rebinds it in the background");
} finally {
	await client?.dispose();
	rmSync(root, { recursive: true, force: true });
}
