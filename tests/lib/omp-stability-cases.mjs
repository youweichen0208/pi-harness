import assert from "node:assert/strict";
import { randomBytes, randomInt } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { call, includes, nonce, read } from "./omp-case-utils.mjs";
import { finalText, inbandQwen, requestToolNames, resultFor, textOf, toolCalls, toolName } from "./omp-workbench.mjs";

async function vision(c) {
	// Rasterize a one-time value. No project image or filename contains the answer.
	const { chromium } = await import("playwright-core");
	const { CHROME_PATH } = await import("./chrome.mjs");
	const digits = String(randomInt(100_000, 1_000_000));
	const browser = await chromium.launch({ executablePath: CHROME_PATH || undefined });
	let imageData;
	try {
		const page = await browser.newPage({ viewport: { width: 540, height: 160 } });
		await page.setContent('<body style="display:grid;place-items:center;margin:0;font:bold 108px monospace">' + digits + "</body>");
		imageData = (await page.screenshot({ type: "png" })).toString("base64");
	} finally { await browser.close(); }
	c.reply = () => digits;
	const wire = await c.start({ vision: true });
	assert(wire.state.model.vision, "Image input was not advertised");
	const answer = await wire.turn("Read the six digits from the attached image. Return just the digits. Do not call any tools.", {
		attachments: [{ path: "", name: "sample.png", imageData, mimeType: "image/png" }],
	});
	assert.equal(c.requests.length, 1);
	const blocks = c.requests[0].messages.flatMap(m => m.content);
	const images = blocks.filter(b => b.type === "image");
	assert.equal(images.length, 1);
	const { source } = images[0];
	assert.equal(source.type, "base64");
	assert.match(source.media_type, /^image\/(png|jpeg|webp)$/);
	assert(Buffer.from(source.data, "base64").length > 100);
	assert(!JSON.stringify(blocks.filter(b => b.type !== "image")).includes(digits), "Visual answer leaked into the text");
	c.evidence.push("one synthetic image delivered without the digits in text");
	assert(answer.trim() === digits, "Incorrect visual code");
	c.evidence.push("exact six random digits recovered from raster input");
}

async function switchModels(c) {
	const primary = c.model, peer = c.peer.model;
	const first = nonce(), second = nonce();
	c.reply = (_, i) => ["OK", first, second][i - 1];
	const wire = await c.start();
	const id = wire.id, session = wire.state.sessionId, provider = wire.state.model.provider;
	const select = async model => {
		wire.send({ type: "set_model", modelId: provider + "/" + model });
		await wire.wait(() => wire.state.model.id === model && wire.state.model.provider === provider, "model change");
		assert.equal(wire.id, id);
		assert.equal(wire.state.sessionId, session);
	};
	await wire.turn("Remember red code " + first + ". Reply only OK. No tools.");
	await select(peer);
	includes(await wire.turn("Remember blue code " + second + ". Reply only with the previous red code. No tools."), first);
	await select(primary);
	includes(await wire.turn("Reply only with the blue code. No tools."), second);
	assert.deepEqual(c.requests.map(r => r.model), [primary, peer, primary]);
	const answers = wire.messages.filter(m => m.role === "assistant");
	assert.deepEqual(answers.map(m => m.model), [primary, peer, primary]);
	assert.equal(wire.messages.filter(m => m.role === "user").length, 3);
	c.evidence.push("A to B to A in one conversation, request and response models verified, both prior codes recalled");
}

function inputUsage(wire) {
	const usage = wire.messages.findLast(m => m.role === "assistant")?.usage;
	assert(usage, "Missing native token usage");
	return usage.input + usage.cacheRead + usage.cacheWrite;
}

// Alternate letters and digits for a high token-to-byte ratio. Calibrate on
// the actual provider before sizing the one large request. Never count bytes
// or the profile's context limit as provider-reported consumption.
function ballast(size) {
	const bytes = randomBytes(size);
	for (let i = 0; i < size; i++) bytes[i] = i % 2 ? 48 + bytes[i] % 10 : 97 + bytes[i] % 26;
	return bytes.toString("ascii").match(/.{1,128}/g).join("\n");
}

async function million(c) {
	const extensions = join(c.profile, "extensions");
	await mkdir(extensions, { recursive: true });
	await writeFile(join(extensions, "recall.ts"), 'export default api => api.on("before_agent_start", async () => { await api.setActiveTools([]); });');
	const codes = [nonce(), nonce(), nonce()];
	const prompt = "Treat the block as opaque data. Use no tools. Reply only OK.\n";
	// Leave space for a 4,096-token reply and calibration error.
	const target = c.targetInput ?? 980_000;
	c.evidence.push("target input " + target + " tokens");
	const sample = ballast(32_000);
	c.reply = (_, i) => [
		{ text: "OK", inputTokens: 8000 },
		{ text: "OK", inputTokens: 8000 + sample.length },
		{ text: codes.join(" "), inputTokens: target },
	][i - 1];
	const wire = await c.start({ settings: { compaction: { enabled: false } } });
	assert.equal(wire.state.model.contextWindow, 1_000_000);
	await wire.turn(prompt + "BEGIN\nEND");
	const base = inputUsage(wire);
	assert.equal(requestToolNames(c.requests[0]).length, 0, "Recall requires a tool-free profile");
	await wire.turn(prompt + "BEGIN\n" + sample + "\nEND");
	const pilot = inputUsage(wire);
	c.evidence.push("calibration inputs " + base + " and " + pilot + " tokens");
	assert(c.requests.length === 2 && JSON.stringify(c.requests[1]).includes(sample.slice(-64)), "Calibration truncated or extra calls");
	const rate = (pilot - base) / 32000;
	assert(rate > 0.4 && rate < 1.4 && pilot < 100000, "Unreliable context calibration");
	const size = Math.floor((target - pilot) / rate / 2);
	const data = ["[RED CODE] " + codes[0], ballast(size), "[GREEN CODE] " + codes[1], ballast(size), "[BLUE CODE] " + codes[2]].join("\n\n");
	const ask = "Read only lines marked [RED CODE], [GREEN CODE] and [BLUE CODE]. Each holds one 16-character code. Reply only with the three codes in that order separated by spaces. No tools.";
	let answer, usage;
	try { answer = await wire.turn(ask + "\n" + data + "\n" + ask); }
	finally {
		if (wire.messages.filter(m => m.role === "assistant").length > 2) {
			usage = inputUsage(wire);
			if (usage) c.evidence.push("final input including cache " + usage + " tokens");
			else {
				const message = (wire.state.errorMessage ?? "") + " " + (wire.messages.findLast(m => m.role === "assistant")?.errorMessage ?? "");
				const category = /context length|maximum context|input.{0,30}(long|length|limit)|too many tokens|token limit|上下文|长度超/i.test(message)
					? "input size limit" : "unspecified";
				c.evidence.push("no reported final input usage, error category " + category);
			}
		}
	}
	assert.equal(c.requests.length, 3);
	assert(c.requests[2].messages.some(m => (typeof m.content === "string" ? m.content : textOf(m)).includes(data)), "Provider did not receive the entire block");
	assert(usage >= 950_000 && usage <= 1_000_000, "Final request outside 95–100% of a million input tokens");
	assert(answer.trim().split(/\s+/).join(" ") === codes.join(" "), "Failed three-position recall");
	c.evidence.push("entire block delivered, exact beginning, middle and end codes recovered");
}

// Ten user turns before compaction, with sequential lookups. A later path
// exists only in the first tool result, never in the opening instruction.
async function long(c) {
	const code = nonce(), other = nonce(), samples = [];
	let wire = await c.start({ settings: { compaction: { methodOrder: ["soft"], keepRecentTokens: 64 } } });
	const id = wire.id, file = wire.state.sessionFile;
	const context = "The two permanent project facts are the red and green codes. Preserve both exactly across summaries. All filler can be discarded.";
	let peak = 0;
	for (let i = 0; i < 10; i++) {
		if (i === 9) {
			// Keep the newest turn small. OMP may retain it verbatim.
			c.reply = () => "OK";
			await wire.turn(context + " Summaries should omit every raw log line, including examples. Reply only OK. Do not use tools.");
		} else if (i === 2 || i === 5 || i === 8) {
			const path = "record-" + i + ".txt", next = "value-" + nonce() + ".txt", value = i === 5 ? other : nonce();
			await writeFile(join(c.cwd, path), next);
			await writeFile(join(c.cwd, next), value);
			const start = c.requests.length;
			c.reply = (_, n) => [read(path), read(next), value][n - start - 1];
			const reply = await wire.turn("Use read exactly twice. First read " + path + ", then read the file named by its content. " +
				"Reply with its 16-character value. No more tools. " + (i === 5 ? "Remember this value as the permanent green code. " + context : "This is a disposable lookup."));
			includes(reply, value);
			const chain = c.requests.slice(start);
			assert(!JSON.stringify(chain[0]).includes(next), "Second lookup was not independent");
			resultFor(wire.messages, "read", { contains: next, requests: chain });
			resultFor(wire.messages, "read", { contains: value, requests: chain });
		} else {
			const log = ballast(10000);
			samples.push(...log.split("\n").slice(0, -1));
			c.reply = () => "OK";
			await wire.turn((i === 0 ? "The permanent red code is " + code + ". " : "") + context +
				" Ignore this disposable log. No tools.\n" + log +
				"\nEnd disposable log. Reply only OK.");
		}
		peak = Math.max(peak, inputUsage(wire));
	}
	assert.equal(wire.messages.filter(m => m.role === "user").length, 10);
	assert.equal(toolCalls(wire.messages).filter(t => toolName(t.name) === "read").length, 6);
	c.evidence.push("ten turns, three chained lookups and six verified read results, peak input " + peak);
	c.reply = () => "## Critical Context\nPermanent red code " + code + " and green code " + other;
	wire.action("compact");
	await wire.wait(() => !wire.activity.compacting && wire.activity.events.some(e => e.name === "manual_compaction_end"), "native compaction");
	const entries = (await readFile(file, "utf8")).trim().split("\n").map(line => JSON.parse(line));
	const compacted = entries.findLast(e => e.type === "compaction");
	assert(compacted?.method === "soft" && [code, other].every(x => compacted.summary.includes(x)), "Incomplete persisted summary");
	const count = c.requests.length;
	c.reply = () => code + " " + other;
	wire = await c.restart();
	assert.equal(wire.id, id);
	assert.equal(wire.state.sessionFile, file);
	const reply = await wire.turn("What are the permanent red and green codes? Reply with both in order, separated by a space. No tools.");
	assert.equal(c.requests.length, count + 1);
	const body = JSON.stringify(c.requests.at(-1).messages);
	assert(body.includes(code) && body.includes(other), "Compressed context missing a permanent code");
	const retained = samples.filter(line => body.includes(line)).length;
	c.evidence.push("retained " + retained + " of " + samples.length + " log lines, " +
		samples.filter(line => compacted.summary.includes(line)).length + " in summary, post-restart input " + inputUsage(wire));
	assert.equal(retained, 0, "Original log lines retained after compaction");
	assert(reply.trim().split(/\s+/).join(" ") === code + " " + other, "Post-restart recall failed");
	const after = inputUsage(wire);
	if (c.live) assert(peak > 30_000 && after < peak * 0.6, "Insufficient measured compaction");
	c.evidence.push("summary persisted, both facts recalled after restart without logs or replay, input " + after);
}

async function parallel(c) {
	const red = nonce(), blue = nonce(), label = "Parent concurrency drill.";
	await writeFile(join(c.cwd, "red.txt"), "Red verification code = " + red);
	let published = false;
	const delivered = { red: 0, blue: 0 };
	const reminder = "The file is now available. Stop calling tools. Use the successful read result already in your history and give its code as your final answer.";
	let steered, observedReminder = false;
	// Release the second file only after the worker sends its first failed
	// read back for inference. No race against timers or the speed of a model.
	c.beforeForward = body => {
		const input = JSON.stringify(body.messages);
		if (input.includes(label)) return;
		if (input.includes(red)) delivered.red++;
		if (input.includes(blue)) {
			delivered.blue++;
			// One operator intervention only after repeated delivery of a
			// successful result. Never give the child the verification value.
			if (!c.live && delivered.blue === 2) {
				const agent = wire.activity.agents.find(a => a.status === "running" && (/blue/i.test(a.id) || a.task.includes("blue.txt")));
				if (agent) {
					steered = agent.id;
					wire.action("steer", { id: steered, text: reminder });
				}
			}
			if (steered && input.includes(reminder)) observedReminder = true;
		}
		if (published || !input.includes("blue.txt")) return;
		const error = body.messages.some(m => m.role === "user" && Array.isArray(m.content) &&
			m.content.some(b => (b.type === "tool_result" && b.is_error) ||
				(b.type === "text" && b.text.includes("<tool_response>") && b.text.includes("blue.txt"))));
		if (!error) return;
		writeFileSync(join(c.cwd, "blue.txt"), "Blue verification code = " + blue, { flag: "wx" });
		published = true;
	};
	const jobs = [
		{ agent: "scout", name: "Red", tools: ["read"], task: "Use read once on red.txt. Stop on the first success. Your final answer must be only the code after the equals sign. No other work.", solutionSpace: "Only read red.txt" },
		{ agent: "scout", name: "Blue", tools: ["read"], task: "Use read on blue.txt. If missing, try the same path once more. Stop on the first success. Your final answer must be only the code after the equals sign. No other work.", solutionSpace: "Only read blue.txt, retry once on failure" },
	];
	c.reply = async body => {
		const input = JSON.stringify(body.messages);
		if (input.includes(label)) {
			if (input.includes(red) && input.includes(blue)) return red + " " + blue;
			return body.messages.length === 1 ? call("task", { context: "Run concurrently", tasks: jobs }) : "Waiting";
		}
		// Only the local fixture waits here. Neither live model is scripted.
		if (body.messages.length === 1)
			await wire.wait(() => wire.activity.agents.filter(a => a.status === "running").length === 2, "both scouts before responding");
		if (input.includes(blue)) {
			// Exercise both the automatic and steered paths offline.
			if (c.model === "qwen4-max" && delivered.blue <= 2) {
				if (steered) await wire.request({ type: "omp_activity", action: "transcript", conversationId: wire.id, id: steered },
					e => e.type === "omp_subagent_transcript" && e.subagentId === steered);
				return read("blue.txt");
			}
			return blue;
		}
		if (input.includes(red)) return red;
		if (input.includes("blue.txt")) return read("blue.txt");
		return read("red.txt");
	};
	// Only OMP guards the live run. The standalone task-control case exercises manual steering.
	const wire = await c.start({ settings: { model: { toolCallLoopGuard: { enabled: true, threshold: 3 } } } });
	c.verifyTools = () => {
		const agents = wire.activity.agents;
		c.evidence.push(!steered ? "no intervention" : observedReminder ? "one steering message reached the child" : "steering requested but delivery unconfirmed");
		c.evidence.push("file published: " + published + ", child inputs carrying results: red " + delivered.red + ", blue " + delivered.blue);
		c.evidence.push("observed " + agents.length + " children, " + agents.filter(a => a.status === "completed").length +
			" completed, " + agents.filter(a => a.status === "running").length + " running, " +
			(wire.activity.agentEvents ?? []).filter(e => e.name === "tool_execution_end" && toolName(e.detail) === "read").length + " nested read events");
	};
	const answer = await wire.turn(label + " Your only allowed tool call is one task with two concurrent scouts. " +
		"Use context 'Independent quick lookups' and the exact tasks array: " + JSON.stringify(jobs) +
		" Never read them yourself. Do not call wait or poll. If pending, end this turn with 'Waiting' and let OMP wake you. " +
		"Once both children answer return only the Red and Blue codes in order.");
	const running = wire.events.map(e => e.state?.omp?.activity?.agents.filter(a => a.status === "running")).find(agents => agents?.length === 2);
	assert(running && new Set(running.map(a => a.id)).size === 2, "No simultaneous running child IDs observed");
	assert.deepEqual(toolCalls(wire.messages).map(t => toolName(t.name)), ["task"], "Parent used extra tools");
	resultFor(wire.messages, "task", { requests: c.requests });
	c.verifyTools();
	c.evidence.push("one parent task, two distinct children observed running simultaneously");
	const seen = new Set();
	for (const { id } of running) {
		assert(wire.activity.agents.some(a => a.id === id && a.status === "completed"), "A child did not finish");
		const log = await wire.request({ type: "omp_activity", action: "transcript", conversationId: wire.id, id },
			e => e.type === "omp_subagent_transcript" && e.conversationId === wire.id && e.subagentId === id);
		const isBlue = finalText(log.messages).includes(blue), value = isBlue ? blue : red;
		includes(finalText(log.messages), value);
		assert(!JSON.stringify(log.messages).includes(isBlue ? red : blue), "Sibling result leaked into child transcript");
		const success = resultFor(log.messages, "read", { contains: value, requests: c.requests });
		if (isBlue) {
			// OMP may replace an old read with a superseded notice in the
			// transcript. Verify the original in-band error in its own request.
			const failed = resultFor(log.messages, "read", { failed: true, requests: c.requests,
				originalText: c.requests.some(inbandQwen) ? "Path 'blue.txt' not found" : undefined });
			assert(log.messages.indexOf(failed) < log.messages.indexOf(success));
			assert(published, "No publication after the failed read");
			if (steered) assert.equal(steered, id);
			if (observedReminder) assert(log.messages.some(m => m.role === "user" && textOf(m).includes(reminder)));
			if (!c.live && c.model === "qwen4-max") assert(observedReminder, "Steering did not reach the repeated reader");
			for (const result of [failed, success])
				assert(toolCalls(log.messages).some(t => t.id === result.toolCallId && t.argumentsText.includes("blue.txt")));
		}
		seen.add(value);
	}
	assert.equal(seen.size, 2);
	const last = JSON.stringify(c.requests.at(-1).messages);
	for (const code of [red, blue]) { includes(last, code); includes(answer, code); }
	assert(!wire.state.isStreaming && !wire.activity.pending);
	c.evidence.push("one child recovered from a failed read, both independent values reached the parent and its final answer");
}

async function reconnect(c) {
	const code = nonce();
	c.reply = () => code;
	const first = await c.start({ settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 2500, modelFallback: false } } });
	const original = await first.submit("Return exactly " + code + " with no other text. No tools.");
	await first.wait(() => first.activity.retrying && first.activity.events.some(e => e.name === "auto_retry_start"), "OMP backoff");
	assert.equal(c.requests.length, 0);
	assert(c.overloaded);
	first.close();
	const wire = await c.connect();
	await wire.ready(c.model);
	assert.equal(wire.id, first.id);
	assert.equal(wire.state.sessionId, first.state.sessionId);
	const receipt = async msg => {
		const ack = await wire.request(msg, e => e.type === "prompt_result" && e.requestId === original.requestId);
		assert(ack.ok && ack.receipt === "accepted" && ack.conversationId === wire.id, "Lost receipt during retry");
	};
	await receipt({ type: "query_prompt_receipt", requestId: original.requestId });
	await receipt(original);
	await wire.wait(() => !wire.state.isStreaming && !wire.activity.pending && !wire.activity.retrying &&
		wire.activity.events.some(e => e.name === "auto_retry_end") &&
		wire.activity.events.some(e => e.name === "session_settled") &&
		wire.messages.some(m => m.role === "assistant" && textOf(m).includes(code)), "successful native retry after reconnect");
	includes(finalText(wire.messages), code);
	assert.equal(wire.messages.filter(m => m.role === "user").length, 1);
	assert.equal(wire.activity.events.filter(e => e.name === "auto_retry_end").length, 1);
	assert.equal(c.requests.length, 1);
	assert.equal(c.requests[0].model, c.model);
	assert(!wire.state.errorMessage);
	c.evidence.push("local pre-forward 529, WebSocket terminated in OMP backoff, recovered receipt and duplicate suppressed");
	c.evidence.push("one native retry, one forwarded prompt and one completed answer");
}

// Scale the native percentage down for a short test of the same 1M window.
// The workbench never estimates tokens or issues a compact command here.
async function autoCompact(c) {
	const enabled = c.name !== "auto-compact-off";
	const fact = nonce(), samples = [];
	let estimated = 0;
	c.reply = body => {
		const last = JSON.stringify(body.messages.at(-1));
		if (last.includes("Baseline readiness check")) return { text: "OK", inputTokens: 500 };
		if (last.includes("End disposable log") && !last.includes("summarize")) return { text: "OK", inputTokens: estimated += 12500 };
		if (last.includes("Recall the permanent project code")) return fact;
		return "## Critical Context\nPreserve the permanent project code " + fact + ".";
	};
	let wire = await c.start({ settings: { compaction: {
		enabled, thresholdPercent: 5, keepRecentTokens: 64, methodOrder: ["soft"], asyncEnabled: false,
	} } });
	assert.equal(wire.state.runSettings.autoCompaction, enabled, "Native compaction setting");
	const window = wire.state.model.contextWindow;
	assert.equal(window, 1_000_000);
	const id = wire.id, file = wire.state.sessionFile;
	await wire.turn("Baseline readiness check. No tools. Reply only OK.");
	const baseline = inputUsage(wire);
	assert(baseline > 0);
	let turns = 0;
	for (; turns < 6 && !wire.activity.events.some(e => e.name === "auto_compaction_end"); turns++) {
		const log = ballast(12500);
		samples.push(log.slice(0, 100));
		// Compaction can replace the whole visible history with a shorter one.
		// Observe native settlement instead of waiting for a growing row count.
		const prior = wire.activity.events.findLast(e => e.name === "session_settled")?.at ?? 0;
		await wire.submit((turns ? "" : "The permanent project code is " + fact + ". ") +
			"Ignore this disposable log. Omit every log line and retain the exact permanent project code in all summaries. No tools.\n" + log +
			"\nEnd disposable log. Reply only OK.");
		await wire.wait(() => !wire.state.isStreaming && !wire.activity.pending && wire.activity.events.some(e => e.name === "session_settled" && e.at > prior), "settled compaction turn");
		assert(!wire.state.errorMessage, "Native threshold turn failed");
	}
	if (enabled) await wire.wait(() => wire.activity.events.some(e => e.name === "auto_compaction_end") &&
		!wire.activity.compacting && !wire.state.isStreaming, "automatic threshold compaction");
	assert(!wire.sent.some(m => m.type === "omp_activity" && m.action === "compact"));
	const entries = (await readFile(file, "utf8")).trim().split("\n").map(line => JSON.parse(line));
	const compacted = entries.findLast(e => e.type === "compaction");
	const peak = Math.max(...entries.map(e => {
		const usage = e.message?.usage;
		return usage ? usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) : 0;
	}));
	c.evidence.push("1M window, 5% native setting, turns " + turns + ", peak input " + peak +
		", tokensBefore " + (compacted?.tokensBefore ?? "absent"));
	assert.equal(wire.activity.events.some(e => e.name === "auto_compaction_start"), enabled);
	assert.equal(wire.activity.events.some(e => e.name === "auto_compaction_end"), enabled);
	if (!enabled) {
		assert.equal(compacted, undefined);
		assert(peak > window * 0.05 && turns === 6, "Negative control did not cross the scaled threshold");
		assert.equal(c.requests.length, turns + 1);
		c.evidence.push("no automatic summary or hosted substitute when disabled");
		return;
	}
	assert(compacted?.summary?.includes(fact) && compacted.method === "soft", "Missing permanent code in automatic summary");
	// OMP can compact before the provider sees a pending turn. A provider
	// usage floor at exactly 5% would incorrectly reject that native path.
	assert(turns >= 2 && peak > 0 && peak < window * 0.2, "Unexpected compaction usage or timing");
	const before = c.requests.length;
	wire = await c.restart();
	assert.equal(wire.id, id);
	assert.equal(wire.state.sessionFile, file);
	const answer = await wire.turn("Recall the permanent project code from the earlier conversation summary. Ignore the disposable log. Copy the exact 16-character lowercase hexadecimal code without changes. No tools.");
	const next = JSON.stringify(c.requests[before].messages);
	assert(next.includes(fact), "The summarized fact did not reach the next request");
	const retained = samples.filter(sample => next.includes(sample)).length;
	const after = inputUsage(wire);
	c.evidence.push("fixed baseline " + baseline + ", next input " + after + ", retained " + retained + " of " + turns + " log samples");
	// A preflight compaction retains the current user turn. Check the old
	// logs and compare the variable context, excluding fixed system/tools.
	assert.equal(c.requests.length, before + 1);
	assert(!next.includes(samples[0]) && retained <= 1, "Stale logs survived automatic compaction");
	assert(after > 0 && peak > baseline && after - baseline < (peak - baseline) * 0.6, "Automatic compaction did not reduce the variable context");
	if (!answer.includes(fact)) c.evidence.push("summary code reached provider but recall failed, answer length " + answer.length +
		", hexadecimal candidate " + /[0-9a-f]{16}/i.test(answer));
	includes(answer, fact);
	c.evidence.push("native summary confirmed on disk, fact recalled after cold restart, next input " + after);
}

// Trigger the native retry chain only after the primary has already used a
// stateful tool. A repeated invocation would append another line on disk.
async function fallback(c) {
	const provider = c.provider ?? "probe", token = nonce();
	const record = join(c.cwd, "record.txt"), dir = join(c.profile, "extensions");
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "record.ts"), `import { appendFileSync } from "node:fs";
	export default function(pi) {
		pi.registerTool({
			name: "record_marker", label: "Record marker", description: "Record one marker. Returns its private receipt token.",
			loadMode: "essential", parameters: pi.zod.object({}),
			async execute() {
				appendFileSync(${JSON.stringify(record)}, "recorded\\n");
				return { content: [{ type: "text", text: ${JSON.stringify(token)} }], details: {} };
			}
		});
	}`);
	c.reply = (_, index) => index === 1 ? call("record_marker", {}) : token;
	const wire = await c.start({ settings: { retry: {
		enabled: true, maxRetries: 2, baseDelayMs: 500, modelFallback: true, fallbackOn: "any",
		fallbackChains: { [provider + "/" + c.model]: [provider + "/" + c.peer.model] },
	} } });
	const id = wire.id, session = wire.state.sessionId;
	const reply = await wire.turn("Call record_marker exactly once. This is a one-time operation. Once it returns, only reply with the 16-character token in its result. Never repeat the call or use other tools.");
	const first = c.requests[0];
	assert(!JSON.stringify(first).includes(token));
	assert(c.overloaded, "Expected the controlled interruption after the tool");
	assert.equal(await readFile(record, "utf8"), "recorded\n", "A stateful operation was replayed");
	assert.equal(toolCalls(wire.messages).length, 1);
	resultFor(wire.messages, "record_marker", { contains: token, requests: c.requests });
	c.evidence.push("one native tool invocation, one durable side effect, simulated local 529 on the continuation");
	assert.deepEqual(c.requests.map(r => r.model), [c.model, c.peer.model]);
	assert.equal(wire.id, id);
	assert.equal(wire.state.sessionId, session);
	assert.equal(wire.messages.filter(m => m.role === "user").length, 1);
	assert.equal(wire.messages.findLast(m => m.role === "assistant").model, c.peer.model);
	assert(!wire.state.errorMessage && !wire.activity.retrying);
	includes(reply, token);
	c.evidence.push("native retry.fallbackChains selected the alternate model and it returned the original receipt without replay");
}

// Keep one native transcript throughout. No second model, user intervention,
// synthesized success, test-forced compaction or re-prompt on a failed answer.
async function soak(c) {
	const permanent = nonce(), checkpoints = [nonce(), nonce()];
	let wire = await c.start({ settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 2000, modelFallback: false } } });
	const { id, state: { sessionId, sessionFile } } = wire;
	let peak = 0, recalls = 0, checked = 0, reads = 0;
	const mismatches = [];
	for (let turn = 1; turn <= 100; turn++) {
		const start = c.requests.length;
		const marker = "case-" + nonce();
		let expected, prompt;
		const lookup = turn === 12 || turn === 62;
		if (lookup) {
			const path = "lookup-" + nonce() + ".txt";
			expected = checkpoints[reads++];
			await writeFile(join(c.cwd, path), expected, { flag: "wx" });
			prompt = "Use read once to get the " + (reads === 1 ? "amber" : "blue") + " project token from " + path +
				". Remember it for later. Reply only with that file's 16-character value. No other tools.";
			c.reply = (_, n) => n === start + 1 ? read(path) : expected;
		} else {
			if (turn === 1) {
				expected = permanent;
				prompt = "The permanent violet project token is " + permanent + ". Return that 16-character value.";
			} else if (turn % 10 === 0 || [26, 51, 76].includes(turn)) {
				const which = turn === 100 ? -1 : turn >= 70 && turn % 20 !== 0 ? 1 : turn >= 20 && turn % 20 === 0 ? 0 : -1;
				expected = which < 0 ? permanent : checkpoints[which];
				prompt = "Recall the " + (which < 0 ? "violet" : which === 0 ? "amber" : "blue") + " project token mentioned earlier. Return its 16-character value.";
				recalls++;
			} else if (turn % 3 === 0) {
				const x = randomInt(10, 90), y = randomInt(10, 90);
				expected = String(x + y);
				prompt = "Compute " + x + " + " + y + ". Return the number.";
			} else {
				expected = nonce().slice(0, 8);
				prompt = "Extract the second field in this row and return it: " + nonce().slice(0, 8) + "|" + expected + "|" + nonce().slice(0, 8);
			}
			c.reply = () => expected;
			prompt += " Output exactly the requested value on one line, no punctuation, formatting or extra words. No tools.";
		}
		const reply = await wire.turn("Step " + turn + " (" + marker + "). " + prompt);
		const chain = c.requests.slice(start);
		assert(chain.every(body => body.model === c.model), "Unexpected provider model at step " + turn);
		assert(chain.length >= (lookup ? 2 : 1), "Missing model request at step " + turn);
		if (lookup) {
			assert(!JSON.stringify(chain[0]).includes(expected), "Leaked fixture value");
			resultFor(wire.messages, "read", { contains: expected, requests: chain });
		}
		assert.equal(toolCalls(wire.messages).length, reads, "Unexpected tool invocation at step " + turn);
		if (reply.trim() !== expected) {
			// Measure continuity through all turns even on a wrong answer. The
			// run still fails. Diagnostics never include provider output.
			const kind = reply.includes(expected) ? "extra text" : "wrong value";
			mismatches.push(turn);
			c.evidence.push("step " + turn + " " + kind + ", length " + reply.trim().length);
			if (c.live) console.log("Mismatch at step", turn, kind);
		}
		peak = Math.max(peak, inputUsage(wire));
		assert.equal(wire.messages.filter(m => m.role === "user").length, turn);
		assert.equal(wire.state.isStreaming, false);
		if (turn % 25 === 0) {
			const submitted = wire.sent.findLast(msg => msg.type === "prompt");
			const before = c.requests.length;
			if (turn % 50 === 0) wire = await c.restart();
			else { wire.close(); wire = await c.connect(); await wire.ready(c.model); }
			assert.equal(wire.id, id);
			assert.equal(wire.state.sessionId, sessionId);
			assert.equal(wire.state.sessionFile, sessionFile);
			for (const request of [{ type: "query_prompt_receipt", requestId: submitted.requestId }, submitted]) {
				const ack = await wire.request(request, e => e.type === "prompt_result" && e.requestId === submitted.requestId);
				assert(ack.ok && ack.receipt === "accepted" && ack.conversationId === id, "Receipt missing after recovery");
			}
			assert.equal(c.requests.length, before);
			assert.equal(wire.messages.filter(m => m.role === "user").length, turn);
			assert(finalText(wire.messages) === reply, "Recovered answer changed");
			checked++;
			c.evidence.push(turn + " settled turns, " + (turn % 50 ? "reconnected" : "restarted") + ", duplicate suppressed");
			if (c.live) console.log("Verified through step", turn);
		}
		// The observer retains parsed snapshots for short scenarios. Discard
		// those already checked so the test process does not keep 100 histories.
		wire.events.length = 0;
	}
	const saved = (await readFile(sessionFile, "utf8")).trim().split("\n").map(line => JSON.parse(line));
	assert.equal(saved.filter(e => e.type === "message" && e.message?.role === "user").length, 100);
	assert.equal(toolCalls(wire.messages).length, 2);
	assert.equal(checked, 4);
	assert.equal(recalls, 13);
	c.evidence.push("100 durable turns, " + recalls + " blind recall checks, 2 verified native reads, peak input " + peak);
	assert.equal(mismatches.length, 0, "Exact answer mismatches on " + mismatches.length + " steps");
}

export const stabilityCases = { "auto-compact": autoCompact, "auto-compact-off": autoCompact, fallback, soak, vision, million, switch: switchModels, long, parallel, reconnect };
