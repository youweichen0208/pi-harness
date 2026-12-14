import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openTool } from "./lib/chat-actions.mjs";
import { offlineCase } from "./lib/omp-suite.mjs";

// A half-second of mono PCM silence. This is small enough to catch accidental
// text inlining, but Chromium must still be able to decode the whole file.
const wav = Buffer.alloc(44 + 8000);
wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4);
wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);

async function checkPlayer(page, card) {
	const player = card.locator("audio");
	await player.waitFor();
	assert.equal(await player.getAttribute("preload"), "none");
	const src = await player.evaluate(el => el.src);
	assert(src.includes("/api/message-audio?"));
	const partial = await page.request.get(src, { headers: { Range: "bytes=4-11" } });
	assert.equal(partial.status(), 206);
	assert.deepEqual(await partial.body(), wav.subarray(4, 12));
	assert.equal(partial.headers()["content-range"], "bytes 4-11/" + wav.length);
	const download = await page.request.get(src + "&download=1");
	assert.match(download.headers()["content-disposition"], /^attachment/);
	assert.deepEqual(await download.body(), wav);
	for (const key of ["conversationId", "clientId", "messageId", "id"]) {
		const url = new URL(src);
		url.searchParams.set(key, "other");
		assert([403, 404].includes((await page.request.get(url.href)).status()), key);
	}
	assert.equal(await player.evaluate(async el => {
		if (!el.paused) return "autoplay";
		el.muted = true;
		await el.play();
		el.pause();
		return el.duration;
	}), 0.5);
}

await offlineCase("message-audio-browser", async c => {
	await writeFile(join(c.cwd, "note.txt"), "Fixture read");
	c.reply = (_, n) => n === 1 ? { name: "read", input: { path: "note.txt" } } : "Audio fixture received.";
	let w = await c.start();
	let { page } = c.browser;
	const composer = page.locator(".inputbar textarea");
	await page.locator('.inputbar input[type="file"]').setInputFiles({ name: "tone.wav", mimeType: "audio/wav; codecs=1", buffer: wav });
	await page.locator(".attach-chip").filter({ hasText: "tone.wav" }).waitFor();
	await page.locator(".composer-model-warning").filter({ hasText: "file reference" }).waitFor();
	await w.turn("Listen", { browser: c.browser });
	assert(w.sent.find(e => e.type === "prompt").attachments[0].fileData === wav.toString("base64"), "strip the full data URL, including codec parameters");
	const raw = JSON.stringify(c.requests[0].messages);
	assert(raw.includes("tone.wav"));
	assert(!raw.includes(wav.toString("base64")));
	const first = page.locator(".msg-user .message-audio").first();
	await checkPlayer(page, first);
	assert(await first.locator("audio").evaluate(n => n.clientWidth >= 300), "a short filename must leave space for seeking");
	assert(await first.getByRole("button").evaluate(n => n.clientWidth >= 28 && n.clientHeight >= 28));
	await composer.fill("keep this draft");
	await first.getByRole("button", { name: "Reattach audio" }).click();
	await page.locator(".attach-chip").filter({ hasText: "tone.wav" }).waitFor();
	assert.equal(await composer.inputValue(), "keep this draft");
	await first.getByRole("button", { name: "Reattach audio" }).click();
	await w.turn("Listen again", { browser: c.browser });
	const prompt = w.sent.filter(e => e.type === "prompt").at(-1);
	assert(prompt.attachments[0].audioRef && !prompt.attachments[0].fileData);
	assert.equal(prompt.attachments.length, 1);
	assert.equal(await page.locator(".message-audio").count(), 2);

	const file = w.state.sessionFile;
	// RPC prompt accepts only text and images. Reopen a native-format fixture
	// through OMP itself, as when the previous user turn came from the TUI.
	w = await c.restart(async () => {
		const lines = (await readFile(file, "utf8")).trimEnd().split("\n");
		const i = lines.findIndex(line => JSON.parse(line).message?.role === "user");
		const entry = JSON.parse(lines[i]);
		entry.message.content = [{ type: "audio", data: wav.toString("base64"), mimeType: "audio/wav",
			durationSeconds: 0.5, sampleRate: 8000, sourcePath: "/unavailable/native.wav" }];
		lines[i] = JSON.stringify(entry);
		const j = lines.findIndex(line => JSON.parse(line).message?.role === "toolResult");
		const toolResult = JSON.parse(lines[j]);
		toolResult.message.content.push(entry.message.content[0]);
		lines[j] = JSON.stringify(toolResult);
		await writeFile(file, lines.join("\n") + "\n");
	});
	page = c.browser.page;
	assert.equal(w.state.sessionFile, file);
	assert(!JSON.stringify(w.messages).includes(wav.toString("base64")));
	assert(!JSON.stringify(w.messages).includes("/unavailable/native.wav"));
	const tool = await openTool(page, w.messages.find(m => m.role === "toolResult").toolCallId);
	await checkPlayer(page, tool.locator(".message-audio"));
	const native = page.locator(".msg-user .message-audio").first();
	await checkPlayer(page, native);
	assert.match(await native.innerText(), /audio-[0-9a-f]+\.wav/);
	await page.locator(".message-audio").filter({ hasText: "tone.wav" }).waitFor();
	await native.getByRole("button", { name: "Reattach audio" }).click();
	await page.locator(".attach-chip").filter({ hasText: /audio-.*\.wav/ }).waitFor();
	await w.turn("Resend native clip", { browser: c.browser });
	assert.match(JSON.stringify(c.requests.at(-1).messages.at(-1)), /audio-[0-9a-f]+\.wav/);
	await page.locator(".msg-user .message-audio").nth(2).waitFor();
	const question = page.locator(".msg-user").first();
	await question.hover();
	await question.getByRole("button", { name: "Edit & re-ask" }).click();
	await question.locator(".msg-editor-file-name").filter({ hasText: /audio-.*\.wav/ }).waitFor();
	assert.equal(await question.locator(".msg-editor-input").inputValue(), "");
	const before = c.requests.length;
	await question.locator(".msg-editor-actions .primary").click({ timeout: 3000 });
	await w.wait(() => w.sent.some(e => e.type === "edit_message" && e.attachments?.[0]?.audioRef) &&
		c.requests.length > before && !w.state.isStreaming && w.messages.at(-1)?.role === "assistant", "edit an audio-only question");
	assert.match(JSON.stringify(c.requests.at(-1).messages.at(-1)), /audio-[0-9a-f]+\.wav/);
	await page.setViewportSize({ width: 390, height: 786 });
	await checkPlayer(page, native);
	assert(await native.evaluate(n => n.scrollWidth <= n.clientWidth + 1));
	assert(await native.evaluate(n => n.getBoundingClientRect().width <= n.parentElement.clientWidth + 1));
}, { browser: true });

await offlineCase("queued-audio-browser", async c => {
	const gate = Promise.withResolvers();
	c.reply = (_, n) => n === 1 ? { text: "Hold the response", hold: gate.promise } : "Recalled clip sent.";
	const w = await c.start();
	const { page } = c.browser;
	const input = page.locator(".inputbar textarea");
	try {
		await c.browser.submit("Start a turn");
		await w.wait(() => w.state.isStreaming && c.requests.length === 1, "active turn");
		await page.locator('.inputbar input[type="file"]').setInputFiles({ name: "queued.wav", mimeType: "audio/wav", buffer: wav });
		await page.locator(".attach-chip").filter({ hasText: "queued.wav" }).waitFor();
		await input.fill("Queued audio");
		await input.press("Alt+Enter");
		await page.locator(".recall-queue").click();
		const draft = await w.wait(() => w.events.find(e => e.type === "queue_recalled"), "recalled audio");
		assert.equal(draft.text, "Queued audio");
		assert.equal(draft.attachments.length, 1);
		assert(draft.attachments[0].uploadPath.endsWith("queued.wav"));
		await w.wait(() => !w.state.isStreaming && !w.state.queue.followUp.length, "settled after recall");
		await page.locator(".attach-chip").filter({ hasText: "queued.wav" }).waitFor();
		assert.equal(await input.inputValue(), "Queued audio");
		assert.equal(c.requests.length, 1, "recalling a clip cannot replay it");
	} finally { gate.resolve(); }
	await w.turn("Queued audio", { browser: c.browser });
	assert.equal(c.requests.length, 2);
	await checkPlayer(page, page.locator(".message-audio"));
}, { browser: true });
