/** Exercise the two native disclosures via their visible controls. A group
 * without measured timing has just one, and a single action has neither. */
export async function expandWork(page) {
	for (const selector of [".execution-head", ".execution-branch"]) {
		const summaries = page.locator(selector + " > .execution-summary");
		for (const summary of await summaries.all()) {
			if (await summary.getAttribute("aria-expanded") === "false") await summary.click();
		}
	}
}

export async function openTool(page, id) {
	await expandWork(page);
	const tool = page.locator(".execution-tool").filter({ has: page.locator(".execution-line-head") });
	const match = tool.and(page.locator('[data-tool-call-id="' + id + '"]'));
	const toggle = match.locator(".execution-disclosure");
	if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
	await match.locator(".execution-details").waitFor();
	return match;
}

export async function composerMenu(page, action) {
	await page.locator(".composer-tools-trigger").click();
	await page.locator(".composer-tools-menu").getByRole("button", { name: action, exact: true }).click();
}

/** Exercise Copy without replacing the developer's system clipboard. */
export async function captureClipboard(page) {
	await page.evaluate(() => {
		let value = "";
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
			writeText: async text => { value = text; },
			readText: async () => value,
		} });
	});
	return () => page.evaluate(() => navigator.clipboard.readText());
}

export async function jumpToTool(page, messageId, toolCallId) {
	await page.evaluate(detail => window.dispatchEvent(new CustomEvent("pi:jump-tool", { detail })), { messageId, toolCallId });
	const row = page.locator('.execution-tool[data-msg-id="' + messageId + '"][data-tool-call-id="' + toolCallId + '"]');
	await row.waitFor();
	return row;
}
