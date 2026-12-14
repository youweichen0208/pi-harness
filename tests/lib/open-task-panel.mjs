// The pinned shortcut targets the list in both the desktop dock and the drawer.
export async function openTaskPanel(page, lang) {
	const button = page.locator(".workspace-tasks-toggle");
	await button.getByText(lang === "zh" ? "任务" : "Tasks", { exact: true }).waitFor({ state: "attached" });
	await button.click();
	await page.locator('.activity-panel [data-section="todos"]:focus').waitFor();
}

export async function leaveTaskPanel(page) {
	const docked = await page.locator(".workspace-splitter").isVisible();
	await page.keyboard.press("Escape");
	if (docked) {
		await page.locator(".workspace-tasks-toggle:focus").waitFor();
		await page.locator(".right-files-pane [role=tree]").waitFor();
		await page.locator(".omp-activity").waitFor();
	} else {
		await page.locator(".drawer-right.open").waitFor({ state: "hidden" });
		await page.locator(".omp-activity").waitFor({ state: "detached" });
	}
}
