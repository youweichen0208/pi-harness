/** Isolated browser regression; intercept every prompt, never call a model. */
import { composerMenu } from "./lib/chat-actions.mjs";
import { projectedPi } from "./lib/pi-snapshot-browser.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-composer-"));
let server, browser;
try {
	server = await startIsolatedHarness({ env: { PI_WEB_CWD: root, PI_WEB_DATA_DIR: join(root, "data"), PI_CODING_AGENT_DIR: join(root, "agent") } });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	for (const locale of ["zh", "en"]) {
		const context = await browser.newContext();
		const page = await context.newPage();
		page.setDefaultTimeout(8000);
		await page.addInitScript(lang => localStorage.setItem("pi-harness:lang", lang), locale);
		const prompts = [], errors = [], copies = [];
		const copyRequest = Promise.withResolvers();
		// Use a test clipboard. Never write to the user's system clipboard.
		await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
			value: { writeText: async text => { window.copied = text; } },
		}));
		let socket, state, overrides = {};
		page.on("pageerror", error => errors.push(error.message));
		await page.routeWebSocket("**/ws", route => {
			socket = route;
			const upstream = route.connectToServer();
			route.onMessage(wire => {
				const message = JSON.parse(String(wire));
				if (message.type === "pi_last_assistant") { copies.push(message); copyRequest.resolve(); }
				else if (message.type === "prompt") {
					prompts.push(message);
					route.send(JSON.stringify({ type: "prompt_result", requestId: message.requestId, ok: true }));
				} else upstream.send(wire);
			});
			upstream.onMessage(wire => {
				const message = JSON.parse(String(wire));
				if (message.type === "snapshot_delta") return;
				if (message.type === "snapshot") {
					Object.assign(message.state, { ...projectedPi(message.state), model: { provider: "fixture", id: "fixture", name: "Fixture" } }, overrides);
					state = message.state;
				}
				route.send(JSON.stringify(message));
			});
		});
		await page.goto(`http://127.0.0.1:${server.port}`);
		const input = page.locator(".inputbox textarea");
		const placeholder = async expected => {
			await page.waitForFunction(value => document.querySelector(".inputbox textarea")?.placeholder === value, expected);
		};
		await placeholder((locale === "zh" ? "输入消息，/ 使用命令" : "Message pi-harness, / for commands"));
		assert.equal(await page.locator(".composer-shortcuts").textContent(), locale === "zh" ? "Enter 发送 · Ctrl+Enter 换行" : "Enter to send · Ctrl+Enter for newline");
		assert.equal(await page.locator(".composer-action.send").getAttribute("title"), await page.locator(".composer-shortcuts").textContent());
		assert.equal(await page.locator(".composer-shortcuts").evaluate(el => el.offsetHeight), 1);
		const emit = patch => {
			overrides = { ...overrides, ...patch };
			state = { ...state, ...overrides, rev: state.rev + 1 };
			socket.send(JSON.stringify({ type: "snapshot", state }));
		};
		const send = async (text, key, queue) => {
			const before = prompts.length;
			await input.fill(text);
			await input.press(key);
			await page.waitForFunction(() => document.querySelector(".inputbox textarea").value === "");
			assert.equal(prompts.length, before + 1);
			assert.equal(prompts.at(-1).text, text.trim());
			assert.equal(prompts.at(-1).queue, queue);
		};
		await input.fill("文".repeat(500000));
		await input.press("x");
		assert(await page.locator(".composer-action.send").isEnabled());
		assert.equal((await input.inputValue()).length, 500001, "preserve very long drafts");
		await input.fill("第一行");
		await input.press("Control+Enter");
		await input.press("x");
		assert.equal(await input.inputValue(), "第一行\nx");
		assert.equal(prompts.length, 0);
		assert.equal(await input.evaluate(el => el.matches(":placeholder-shown")), false);
		await input.press("Shift+Enter");
		assert.equal(await input.inputValue(), "第一行\nx");
		assert.equal(prompts.length, 0);
		await send("第一行\n第二行", "Enter", false);
		const composer = page.locator(".chat-composer");
		const mode = () => composer.getAttribute("data-input-mode");
		const draft = locale === "zh" ? "长文" : "Draft";
		const chat = locale === "zh" ? "对话" : "Chat";
		const draftBar = page.locator(".composer-draft-bar");
		const chatHeight = (await input.boundingBox()).height;
		assert.equal(await mode(), "chat");
		assert.equal(await draftBar.count(), 0);
		await composerMenu(page, draft);
		assert((await input.boundingBox()).height >= chatHeight * 4, "draft mode opens a multiline writing area");
		assert(await input.evaluate(el => el === document.activeElement));
		assert.equal(await input.getAttribute("placeholder"), locale === "zh" ? "在这里起草长消息…" : "Draft a longer message…");
		assert.match(await draftBar.innerText(), /Enter/);
		await input.fill("中🙂A");
		assert.match(await draftBar.locator(".composer-draft-count").innerText(), /\b3\b/);
		await input.press("Escape");
		assert.equal(await input.inputValue(), "中🙂A");
		assert.equal(await mode(), "chat");
		assert.equal((await input.boundingBox()).height, chatHeight);
		const paragraphs = "A paragraph.\n".repeat(40);
		await input.fill(paragraphs);
		const compactHeight = (await input.boundingBox()).height;
		await composerMenu(page, draft);
		assert((await input.boundingBox()).height > compactHeight, "long drafts have more room than chat");
		assert(await input.evaluate(el => el.scrollHeight > el.clientHeight), "very long drafts scroll within the editor");
		await input.evaluate(el => el.setSelectionRange(5, 13));
		await input.press("Escape");
		await input.dispatchEvent("keydown", { key: "Escape", repeat: true, bubbles: true });
		assert.equal(await input.inputValue(), paragraphs);
		assert.deepEqual(await input.evaluate(el => [el.selectionStart, el.selectionEnd]), [5, 13]);
		assert.equal((await input.boundingBox()).height, compactHeight);
		await input.fill("one two");
		await page.locator('.inputbar input[type="file"]').first().setInputFiles({
			name: "draft.txt", mimeType: "text/plain", buffer: Buffer.from("draft attachment"),
		});
		const attachment = page.locator(".inputbar .attach-chip").filter({ hasText: "draft.txt" });
		await attachment.waitFor();
		await input.evaluate(el => el.setSelectionRange(3, 4));
		await composerMenu(page, draft);
		assert.equal(await input.inputValue(), "one two");
		assert.match(await page.locator(".composer-action.send").getAttribute("title"), /(Ctrl|⌘).*Enter/);
		const beforeEdit = prompts.length;
		await input.press("Enter");
		assert.equal(await input.inputValue(), "one\ntwo");
		assert.equal(prompts.length, beforeEdit);
		await input.press("Escape");
		assert(await attachment.isVisible());
		assert.equal(await draftBar.count(), 0);
		// Keyboard navigation through the plus menu preserves draft text and attachments.
		const changeMode = async name => {
			await page.locator(".composer-tools-trigger").press("Enter");
			await page.keyboard.press("ArrowDown");
			const option = page.locator(".composer-tools-menu").getByRole("button", { name, exact: true });
			assert(await option.evaluate(el => el === document.activeElement));
			await page.keyboard.press("Enter");
			assert(await input.evaluate(el => el === document.activeElement));
		};
		await changeMode(draft);
		await changeMode(chat);
		assert.equal(await mode(), "chat");
		assert.equal(await input.inputValue(), "one\ntwo");
		await changeMode(draft);
		assert.equal(await mode(), "draft");
		assert(await attachment.isVisible());
		await send("one\ntwo", "Control+Enter", false);
		assert.equal(prompts.at(-1).attachments[0]?.name, "draft.txt");
		await attachment.waitFor({ state: "detached" });
		await send("command", "Meta+Enter", false);
		await composerMenu(page, chat);
		socket.send(JSON.stringify({ type: "slash_commands", commands: [{ name: "help", description: "Help", source: "builtin" }] }));
		// A fast select-all in the next input event must win over the
		// previous action's caret. Exercise both before the next paint.
		for (const ctrlKey of [true, false]) {
			await input.fill("/he");
			await page.locator(".slash-item").first().waitFor();
			const next = await input.evaluate(async (field, ctrlKey) => {
				field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey, bubbles: true, cancelable: true }));
				await Promise.resolve();
				field.select();
				await new Promise(requestAnimationFrame);
				return [field.value, field.selectionStart, field.selectionEnd];
			}, ctrlKey);
			const expected = ctrlKey ? "/he\n" : "/help ";
			assert.deepEqual(next, [expected, 0, expected.length]);
		}
		for (const key of ["Control+Enter", "Enter", "Tab"]) {
			await input.fill("/he");
			await page.locator(".slash-item").first().waitFor();
			const before = prompts.length;
			await input.press(key);
			assert.equal(await input.inputValue(), key === "Control+Enter" ? "/he\n" : "/help ");
			assert.equal(prompts.length, before);
		}
		const beforeCommands = prompts.length;
		await input.fill("Draft @review");
		assert.equal(await page.locator(".composer-choices").count(), 0);
		await input.fill("me@example.org");
		assert.equal(await page.locator(".composer-choices").count(), 0);
		assert.equal(prompts.length, beforeCommands);
		// A registered command wins over browser conveniences, including aliases.
		socket.send(JSON.stringify({ type: "slash_commands", commands: ["help", "copy"].map(name => ({ name, source: "extension" })) }));
		await send("/help ", "Enter", false);
		await send("/copy ", "Enter", false);
		assert.equal(copies.length, 0);
		const registered = page.locator(".slash-name").filter({ hasText: /^\/copy$/ });
		await input.fill("/cop");
		await registered.waitFor();
		socket.send(JSON.stringify({ type: "slash_commands", commands: [] }));
		await registered.waitFor();
		await input.fill("/copy");
		await input.press("Enter");
		await page.waitForFunction(() => document.querySelector(".inputbox textarea").value === "");
		// The field can clear before the browser hands the WebSocket frame to Playwright.
		const copyTimeout = setTimeout(() => copyRequest.reject(Error("Missing native copy request")), 3500);
		try { await copyRequest.promise; } finally { clearTimeout(copyTimeout); }
		assert.equal(copies.length, 1);
		assert.equal(prompts.length, beforeCommands + 2);
		assert.equal(copies[0].conversationId, state.conversationId);
		const reply = { ...copies[0], type: "pi_last_assistant_result", text: "from Pi" };
		socket.send(JSON.stringify({ ...reply, requestId: "stale", text: "wrong" }));
		socket.send(JSON.stringify({ ...reply, conversationId: "other", text: "wrong" }));
		socket.send(JSON.stringify(reply));
		await page.waitForFunction(() => window.copied === "from Pi");
		for (const text of ["中文", "/he"]) {
			await input.fill(text);
			const before = prompts.length;
			await input.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true, bubbles: true });
			assert.equal(await input.inputValue(), text);
			assert.equal(prompts.length, before);
		}
		await input.fill("");
		emit({ isStreaming: true, messages: [], streamingMessage: null });
		await placeholder((locale === "zh" ? "输入消息，/ 使用命令" : "Message pi-harness, / for commands"));
		await send("steer", "Enter", false);
		await send("queue", "Alt+Enter", true);
		assert.equal(await page.locator(".delivery-control, .thinking-control").count(), 0);
		emit({ isStreaming: true });
		await input.fill("running draft");
		await page.locator(".composer-action.stop").waitFor();
		assert(await page.locator(".composer-action.send").isEnabled());
		await input.fill("");
		assert.equal(await page.locator(".composer-action.send").count(), 0);
		emit({ isStreaming: false, messages: [{ id: "question", role: "assistant", content: [{ type: "text", text: "❓ **Q1** - **选择**：选哪个？(a) A;(b) B" }] }] });
		await placeholder((locale === "zh" ? "补充说明，或直接输入其他回答…" : "Add context, or type a different answer…"));
		socket.close();
		await placeholder(locale === "zh" ? "正在连接服务器…" : "Connecting to server…");
		assert.deepEqual(errors, []);
		console.log(`PASS ${locale}: draft editing, newline, command completion, IME guard, delivery modes, placeholders and exact payloads`);
		await context.close();
	}
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true });
}
