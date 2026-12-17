import { openWorkbenchView } from "./workbench-navigation.mjs";

// Explicit navigation should focus the list in both the desktop dock and the drawer.
export async function openTaskPanel(page, lang) {
	const button = page.locator(".workspace-tasks-toggle");
	await button.getByText(lang === "zh" ? "任务" : "Tasks", { exact: true }).waitFor({ state: "attached" });
	await openWorkbenchView(page, "trace");
	await page.locator('.activity-panel [data-section="todos"]:focus').waitFor();
}

export async function leaveTaskPanel(page) {
	const docked = await page.locator(".workspace-overview").isVisible();
	await page.keyboard.press("Escape");
	await page.locator('.workspace-tasks-toggle[aria-expanded="false"]').waitFor();
	await page.locator(".omp-activity").waitFor({ state: "hidden" });
	if (docked) await page.locator(".workspace-tasks-toggle:focus").waitFor();
}
