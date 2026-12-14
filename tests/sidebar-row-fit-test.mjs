// Sidebar rows must fit their own content.
//
// Regression: `.compact-navigation` pinned every nav row to `height: 32px`,
// which cropped two-line rows — a title plus its branch note needed ~37px, so
// the note's descenders were cut and `scrollHeight` exceeded `clientHeight`.
// The same rules also left the timestamp competing with the title for width.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { historyFixture } from "./lib/omp-history-fixture.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-sidebar-"));
const cwd = join(root, "workspace");
mkdirSync(cwd);
writeFileSync(join(cwd, "a.txt"), "a");

const fixture = historyFixture(root, "sidebar-fit", ["Long name ".repeat(12), "中文标题与分支说明", "Unbranched"].map(title => ({
	cwd, title, messages: [{ role: "user", content: title, timestamp: Date.now() }],
})));
writeFileSync(join(fixture.PI_WEB_DATA_DIR, "project-workspaces.json"), JSON.stringify({
	revision: 1, workspaces: [{ id: "fixture", name: "Workspace", paths: [cwd] }],
}));
const harness = await startIsolatedHarness({ env: { PI_WEB_CWD: cwd, ...fixture } });
const failed = [];
let browser;
try {
	browser = await chromium.launch({ executablePath: CHROME_PATH || undefined });
	const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
	const errors = [];
	page.on("pageerror", e => errors.push(e.message));
	await page.addInitScript(() => sessionStorage.setItem("pi-web-client-id", "sidebar-fit"));
	// Project existing branch metadata as well as ordinary OMP sessions.
	await page.routeWebSocket("**/ws", route => {
		const server = route.connectToServer();
		route.onMessage(raw => server.send(raw));
		server.onMessage(raw => {
			const msg = JSON.parse(String(raw));
			if (msg.type === "sessions" && msg.sessions.length >= 3) {
				msg.sessions[0].branchPoints = 2;
				msg.sessions[1].parentSessionPath = msg.sessions[0].path;
			}
			route.send(JSON.stringify(msg));
		});
	});
	await page.goto(`http://127.0.0.1:${harness.port}`);
	await page.locator(".panel-left .session-item").nth(2).waitFor({ timeout: 20000 });
	await page.locator(".session-info small").nth(1).waitFor();
	const geom = await page.evaluate(() => {
		const panel = document.querySelector(".panel-left");
		const rect = panel.getBoundingClientRect();
		const rows = [...document.querySelectorAll(".session-item")].map(el => {
			const box = el.getBoundingClientRect();
			const info = el.querySelector(".session-info");
			const title = el.querySelector(".session-title");
			const time = el.querySelector(".session-time");
			const cs = getComputedStyle(el);
			return {
				height: +box.height.toFixed(1),
				width: +box.width.toFixed(1),
				right: +box.right.toFixed(1),
				scrollHeight: el.scrollHeight,
				clientHeight: el.clientHeight,
				overflowY: cs.overflowY,
				infoScroll: info?.scrollHeight ?? 0,
				infoClient: info?.clientHeight ?? 0,
				titleWidth: title ? +title.getBoundingClientRect().width.toFixed(1) : 0,
				hasNote: !!el.querySelector(".session-info small"),
				timeWidth: time ? +time.getBoundingClientRect().width.toFixed(1) : 0,
			};
		});
		const projects = [...document.querySelectorAll(".project-item")].map(el => {
			const box = el.getBoundingClientRect();
			return { height: +box.height.toFixed(1), right: +box.right.toFixed(1) };
		});
		return { panelWidth: +rect.width.toFixed(1), panelRight: +rect.right.toFixed(1), rows, projects, docScrollX: document.documentElement.scrollWidth > innerWidth };
	});

	assert.equal(geom.rows.length, 3);
	assert.equal(geom.rows.filter(row => row.hasNote).length, 2);

	for (const [index, row] of geom.rows.entries()) {
		// The row must not clip its own content, and must not be taller than it needs.
		if (row.scrollHeight > row.clientHeight + 1) {
			failed.push(`session row ${index + 1} clips its content: scrollHeight ${row.scrollHeight} > clientHeight ${row.clientHeight}`);
		}
		if (row.infoScroll > row.infoClient + 1) {
			failed.push(`session row ${index + 1} clips its info block: ${row.infoScroll} > ${row.infoClient}`);
		}
		// A row carrying a second line needs more height than a single-line row.
		if (row.hasNote && row.height < 38) {
			failed.push(`two-line session row ${index + 1} is only ${row.height}px tall`);
		}
		// Rows stay inside the panel; a long title must not widen the row.
		if (row.right > geom.panelRight + 0.5) {
			failed.push(`session row ${index + 1} overflows the panel: right ${row.right} > ${geom.panelRight}`);
		}
		// The title keeps a usable measure instead of collapsing behind the timestamp.
		if (row.titleWidth < 90) {
			failed.push(`session row ${index + 1} leaves the title only ${row.titleWidth}px`);
		}
	}
	for (const [index, row] of geom.projects.entries()) {
		if (row.right > geom.panelRight + 0.5) failed.push(`project row ${index + 1} overflows the panel: right ${row.right} > ${geom.panelRight}`);
	}
	if (geom.docScrollX) failed.push("the panel causes horizontal page scrolling");
	assert.deepEqual(failed, [], `sidebar geometry:\n${failed.join("\n")}`);
	assert.deepEqual(errors, []);
	console.log(`PASS sidebar rows fit their content: ${geom.rows.length} session row(s), none clipped, titles keep ≥90px`);
} finally {
	await browser?.close();
	await harness.stop();
	rmSync(root, { recursive: true, force: true });
}
