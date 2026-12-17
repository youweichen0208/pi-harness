import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./chrome.mjs";
import { openTaskPanel } from "./open-task-panel.mjs";
import { observeWorkbench } from "./pi-workbench.mjs";

// Observe the actual UI socket. All user actions below go through the DOM.
export async function openBrowser(url, options, lang = "en") {
	const browser = await chromium.launch({ executablePath: CHROME_PATH || undefined });
	try {
		const context = await browser.newContext({ viewport: { width: 1480, height: 950 }, reducedMotion: "reduce" });
		const page = await context.newPage();
		page.setDefaultTimeout(15000);
		await page.addInitScript(({ lang, clientId, theme }) => {
			if (theme) localStorage.setItem("pi-harness:theme", theme);
			if (lang && !localStorage.getItem("pi-harness:lang")) localStorage.setItem("pi-harness:lang", lang);
			// Reopen the same isolated client when a case restarts the server.
			if (clientId) sessionStorage.setItem("pi-web-client-id", clientId);
		}, { lang, clientId: options?.clientId, theme: options?.theme });
		const wire = observeWorkbench(options);
		page.on("pageerror", wire.fail);
		await page.routeWebSocket("**/ws", route => {
			const upstream = route.connectToServer();
			route.onMessage(raw => { wire.sent.push(JSON.parse(String(raw))); upstream.send(raw); });
			upstream.onMessage(raw => { wire.receive(raw); route.send(raw); });
		});
		await page.goto(url);
		return {
			wire, page, close: () => browser.close(),
			async submit(text) {
				const after = wire.sent.length;
				const input = page.locator(".inputbar textarea");
				await input.fill(text);
				await input.press("Enter");
				return wire.wait(() => wire.sent.slice(after).find(m => m.type === "prompt" && m.text === text), "browser prompt");
			},
			async answer(kind, code) {
				const dialog = page.locator(`[data-dialog-kind="${kind}"]`);
				if (kind === "ask") await dialog.getByText("Fixture", { exact: true }).click();
				else await dialog.locator('input[name="proof"]').fill(code);
				await dialog.locator("button[type=submit]").click();
				await dialog.waitFor({ state: "detached" });
			},
			async transcript(agent) {
				await openTaskPanel(page, "en");
				const panel = page.locator(".activity-panel:visible");
				const article = panel.locator(".activity-child").filter({ hasText: agent.id });
				await article.filter({ hasText: agent.name }).filter({ hasText: "Completed" }).waitFor();
				await article.locator(".agent-toggle").click();
				await article.getByRole("button", { name: "View transcript" }).click();
			},
			async answerVisible(code) {
				// Child transcripts reuse the message renderer and can stay mounted after Escape.
				await page.locator(".messages .msg-assistant .msg-text").filter({ hasText: code }).last().waitFor();
				assert.equal(wire.sent.filter(m => m.type === "prompt").length, 1);
			},
		};
	} catch (error) { await browser.close(); throw error; }
}
