import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

// Drive xterm through the real Web UI. The same assertions run in Chromium
// and Electron, where process.execPath points at the desktop application.
export async function terminalTurn({ wire, page, width, lang, input, reply, evidence }) {
	const id = wire.id, first = wire.events.length, sent = wire.sent.length;
	const launch = page.locator('[title="Pi TUI"]:visible');
	if (!await launch.count()) await page.locator(".nav-settings:visible").click();
	await launch.click();
	try { await wire.wait(() => wire.state.runtime.tui, "TUI activation"); }
	catch (error) {
		console.error("Terminal activation", wire.sent.slice(sent).map(m => m.type), wire.state.runtime.tui);
		throw error;
	}
	const dialog = page.getByRole("dialog", { name: "Pi TUI" });
	const editor = dialog.locator(".xterm-helper-textarea");
	await editor.waitFor({ state: "attached" });
	const transcript = () => stripVTControlCharacters(wire.events.slice(first).filter(m => m.type === "pi_tui_output").map(m => m.data).join(""));
	await wire.wait(() => wire.state.runtime.tui === "active" && /fixture/i.test(transcript()), "interactive terminal");
	assert(wire.sent.slice(sent).some(m => m.type === "pi_tui" && m.action === "replay"));
	const resize = wire.sent.slice(sent).findLast(m => m.type === "pi_tui" && m.action === "resize");
	assert(resize?.cols >= (width > 1000 ? 80 : 26), "Terminal fits only " + resize?.cols + " columns");
	await editor.focus();
	await page.keyboard.type(input, { delay: 25 });
	await page.keyboard.press("Enter");
	await wire.wait(() => transcript().includes(reply), "visible TUI reply");
	assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().width <= innerWidth));
	if (evidence && process.env.PI_UI_EVIDENCE_DIR) await page.screenshot({ path: join(process.env.PI_UI_EVIDENCE_DIR, evidence + ".png") });
	await dialog.getByRole("button", { name: lang === "zh" ? "返回网页对话" : "Return to web chat" }).click();
	await dialog.waitFor({ state: "hidden" });
	await page.locator(".messages .msg-assistant .msg-text").filter({ hasText: reply }).last().waitFor();
	assert.equal(wire.id, id);
}

export function terminal(wire) {
	let start = wire.events.length;
	const output = () => stripVTControlCharacters(wire.events.slice(start).filter(m => m.type === "pi_tui_output").map(m => m.data).join(""));
	const command = (action, extra = {}) => wire.send({ type: "pi_tui", conversationId: wire.id, generation: wire.state.runtime.runtimeId, action, ...extra });
	const write = data => command("input", { data });
	const submit = async data => { write(data); await delay(150); write("\r"); };
	const wait = async (predicate, label) => {
		try { await wire.wait(predicate, label, 14500); }
		catch (e) {
			console.error("PTY", output().slice(-1500), wire.events.filter(m => m.type === "notice").slice(-4));
			throw e;
		}
	};
	const open = async () => {
		start = wire.events.length;
		command("open", { cols: 115, rows: 32 });
		await wait(() => wire.state.runtime.tui === "active" && /fixture/i.test(output()), "official Pi terminal");
		command("resize", { cols: 108, rows: 30 });
		command("replay");
		await wait(() => wire.events.slice(start).some(e => e.type === "pi_tui_output" && e.reset && e.data), "PTY replay");
		await delay(200);
	};
	const back = async () => {
		command("close");
		await wait(() => !wire.state.runtime.tui && wire.state.runtime.runtimeId && wire.state.runtime.ready, "return to Web");
	};
	return { command, open, back, wait, write, submit, output };
}
