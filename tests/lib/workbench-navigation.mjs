import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ProjectWorkspaceStore } from "../../dist/server/project-workspaces.js";
import { profileEnv } from "./omp-profile.mjs";

// Start with the same persisted catalog the desktop and browser share.
export function seedWorkspaceCatalog(data, paths) {
	mkdirSync(data, { recursive: true });
	const catalog = new ProjectWorkspaceStore(join(data, "project-workspaces.json"));
	const { workspaceId: id } = catalog.apply(0, { kind: "create", name: "Engineering" });
	paths.forEach((path, index) => catalog.apply(index + 1, { kind: "add", id, path }));
}

export function workspaceFixture(data, paths, options = {}) {
	seedWorkspaceCatalog(data, paths);
	return { PI_WEB_CWD: paths[0], ...profileEnv(data, options) };
}

// Exercise the same controls with real Electron and the desktop layout fixture.
export async function checkBrowserExpansion(page) {
	const panel = page.locator(".embedded-browser");
	const buttons = panel.locator("div.embedded-toolbar > button");
	const toggle = panel.locator('button[title="展开或还原"], button[title="Expand or restore"]');
	await toggle.click();
	await page.locator(".embedded-browser.expanded").waitFor();
	const top = await page.locator(".topbar").boundingBox();
	const expanded = await panel.boundingBox();
	assert(expanded.y >= top.y + top.height - 0.5, "expanded browser must stay below the window controls");
	assert.equal(await buttons.count(), 3);
	for (const button of await buttons.all()) await button.click({ trial: true });
	await toggle.click();
	await page.locator(".embedded-browser.expanded").waitFor({ state: "detached" });
}

// All settings opens the prompt. Runtime information and per-chat permissions
// are on a separate tab in both language variants.
export async function openRuntimeSettings(page) {
	await page.locator(".topbar-more .chip").click();
	await page.locator(".dd-menu").getByRole("button", { name: /^(所有设置|All settings)$/ }).click();
	const modal = page.locator(".settings-modal");
	await modal.getByRole("button", { name: "Oh My Pi", exact: true }).click();
	return modal;
}

// Toolbar buttons toggle. The menu can also focus an already open panel.
export async function openPanelShortcut(page, panel) {
	const button = page.locator(".workspace-" + panel + "-toggle");
	if (await button.isVisible()) {
		if (await button.getAttribute("aria-expanded") === "true") {
			if (panel === "files") {
				const heading = page.locator('.workspace-file-panel .pane-toggle[aria-expanded="false"]');
				if (await heading.isVisible()) await heading.click();
				return;
			}
			await button.click();
		}
		await button.click();
		return;
	}
	await page.locator(".unified-nav .nav-settings").click();
	await page.locator('.workspace-settings-menu [data-action="' + panel + '"]').click();
}

export async function openSessionControls(page) {
	await openPanelShortcut(page, "session");
	const dialog = page.locator(".activity-dialog:visible");
	await dialog.locator('[data-control="session"][aria-pressed="true"]').waitFor();
	return dialog;
}

// The same destination appears directly or under More depending on width.
// Use its localized accessible name from the rendered (possibly hidden) button.
export async function openWorkbenchView(page, id) {
	if (id.startsWith("plugin:")) {
		await openWorkbenchView(page, "plugins");
		await page.locator('.resource-menu [data-plugin-id="' + id.slice("plugin:".length) + '"]').click();
		return;
	}
	const nav = page.locator(".unified-nav");
	// ResizeObserver may move a command out of More on the next paint.
	await nav.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
	if (id === "trace") return openPanelShortcut(page, "tasks");
	const button = nav.locator('[data-nav-id="' + id + '"]');
	await button.waitFor({ state: "attached" });
	if (await button.isVisible()) await button.click();
	else {
		const name = await button.getAttribute("aria-label");
		await nav.locator(".nav-more").click();
		await nav.locator(".dd-menu").getByRole("button", { name, exact: true }).click();
	}
}
