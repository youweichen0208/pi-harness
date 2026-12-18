/** Workbench Review. Real commits are confined to a disposable Git repository.
 * Intercept only the publish request so a test can never contact GitHub. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { startIsolatedHarness } from "./lib/isolated-server.mjs";
import { openWorkbenchView, workspaceFixture } from "./lib/workbench-navigation.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-review-browser-"));
const repo = join(root, "repo");
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
let server, browser;
try {
	mkdirSync(repo);
	git("init", "-b", "main");
	git("config", "user.name", "Review Test");
	git("config", "user.email", "review@example.invalid");
	git("config", "commit.gpgsign", "false");
	git("config", "core.hooksPath", join(repo, ".git", "no-hooks"));
	mkdirSync(join(repo, ".github/workflows"), { recursive: true });
	const file = join(repo, ".github/workflows/ci.yml");
	writeFileSync(file, "name: CI\n");
	git("add", ".");
	git("commit", "-m", "init");
	git("switch", "-c", "feature/review");
	writeFileSync(file, "name: CI\non: push\njobs: {}\n");
	writeFileSync(join(repo, "newfile.txt"), "brand new\n");
	server = await startIsolatedHarness({ env: workspaceFixture(join(root, "data"), [repo]) });
	browser = await chromium.launch({ executablePath: CHROME_PATH });
	const page = await browser.newPage({ viewport: { width: 1480, height: 940 } });
	page.setDefaultTimeout(12000);
	await page.addInitScript(() => localStorage.setItem("pi-harness:lang", "en"));
	const errors = [], requests = [], published = [];
	page.on("pageerror", error => errors.push(error.message));
	await page.route("**/api/scm-review*", async route => {
		const command = route.request().postDataJSON();
		requests.push(command);
		if (command.action !== "create-pr") return route.continue();
		const { cwd, conversationId } = command;
		if (command.base === "old-base") {
			await route.fulfill({ status: 400, json: { cwd, conversationId, error: "BASE_UNAVAILABLE" } });
			return;
		}
		published.push(command);
		await route.fulfill({ json: { cwd, conversationId, url: "https://github.com/example/repo/pull/7", pushed: true } });
	});
	await page.goto(`http://127.0.0.1:${server.port}`);
	const editor = page.locator(".inputbox textarea");
	await editor.fill("keep my draft");
	await openWorkbenchView(page, "review");
	const panel = page.locator(".changes-panel");
	const sheet = panel.locator(".review-dialog");
	const action = panel.locator(".review-main-action");
	const scope = panel.locator(".review-scope select");
	await panel.locator("[data-change-file='newfile.txt']").waitFor();
	assert.equal(await scope.inputValue(), "work");
	assert(await editor.isVisible());
	assert.equal(await page.locator(".scm-view").count(), 0);
	assert.equal(await panel.locator(".changes-files").count(), 0);
	assert.equal(await panel.locator(".review-totals .add").textContent(), "+3");
	const workflow = panel.locator("[data-change-file='.github/workflows/ci.yml']");
	assert.equal(await workflow.locator(".changes-file-head .add").textContent(), "+2");
	assert.equal(await workflow.locator(".change-directory").textContent(), ".github/workflows");
	assert.equal(await workflow.locator(".changes-line.add").count(), 2);
	// The diff body uses content-visibility: auto. Its header can already
	// be present while Chrome still skips layout for the code below it.
	const addition = ".changes-panel [data-change-file='newfile.txt'] .changes-line.add code";
	await page.locator(addition).scrollIntoViewIfNeeded();
	await page.waitForFunction(selector => document.querySelector(selector)?.innerText, addition);
	assert.match(await page.locator(addition).innerText(), /brand new/);
	await panel.getByRole("button", { name: "File list" }).click();
	await panel.locator(".changes-files button", { hasText: "ci.yml" }).click();
	await panel.locator(".review-options").click();
	await panel.getByRole("button", { name: "Collapse all" }).click();
	assert.equal(await panel.locator(".changes-file-lines").count(), 0);
	await panel.locator(".review-options").click();
	await panel.getByRole("button", { name: "Expand all" }).click();
	assert.equal(await panel.locator(".changes-file-lines").count(), 2);
	await action.click();
	await sheet.locator(".review-branch", { hasText: "feature/review" }).waitFor();
	await sheet.locator(".review-selection-row", { hasText: "newfile.txt" }).locator("button").first().click();
	await sheet.locator(".review-staged-diff", { hasText: "brand new" }).waitFor();
	await sheet.locator(".review-selection-row", { hasText: "ci.yml" }).locator(".review-icon").click();
	await sheet.getByRole("button", { name: /Commit staged/ }).waitFor();
	assert.equal(git("diff", "--cached", "--name-only"), ".github/workflows/ci.yml");
	await sheet.locator(".review-selection-row", { hasText: "ci.yml" }).locator(".review-icon").click();
	await sheet.getByRole("button", { name: /Commit all/ }).waitFor();
	assert.equal(git("diff", "--cached", "--name-only"), "");
	await sheet.locator("textarea").fill("Add CI and a new file");
	await sheet.getByRole("button", { name: /Commit all/ }).click();
	await sheet.getByText(/Committed locally/).waitFor();
	assert.equal(git("log", "-1", "--format=%s"), "Add CI and a new file");
	assert.equal(git("status", "--porcelain"), "");
	assert.equal(await page.locator(".term-tab").count(), 0);
	assert.equal(published.length, 0);
	await sheet.getByRole("button", { name: "Create PR" }).click();
	await sheet.getByText(/GitHub origin/).waitFor();
	await page.keyboard.press("Escape");
	await panel.locator(".changes-file").first().waitFor({ state: "detached" });
	await action.getByText("Create PR").waitFor();
	await scope.selectOption("history");
	await panel.locator(".changes-history select").waitFor();
	await panel.locator("[data-change-file='newfile.txt']").waitFor();
	assert.equal(await panel.locator(".changes-history option").count(), 2);
	await panel.locator(".changes-history select").selectOption({ index: 1 });
	await panel.locator("[data-change-file='newfile.txt']").waitFor({ state: "detached" });
	await workflow.waitFor();

	// Only the browser intercept sees a publish operation. Git has no remote during the POST.
	git("remote", "add", "origin", "https://github.com/example/repo.git");
	await scope.selectOption("work");
	await panel.locator(".review-split .chip").click();
	await panel.locator(".review-menu").getByRole("button", { name: "Create PR" }).click();
	await sheet.getByLabel("Title", { exact: true }).waitFor();
	assert.equal(await sheet.getByLabel("Title", { exact: true }).inputValue(), "Add CI and a new file");
	assert.equal(await sheet.getByLabel("Head branch").inputValue(), "feature/review");
	await sheet.getByLabel("Base branch").fill("feature/review");
	const publish = sheet.getByRole("button", { name: "Push and create PR" });
	assert(await publish.isDisabled());
	const title = sheet.getByLabel("Title", { exact: true });
	await sheet.getByLabel("Base branch").fill("old-base");
	await title.fill("Test the review workflow");
	await sheet.getByLabel("Description").fill("Ready for review.");
	await sheet.getByLabel("Create as draft").check();
	await title.press("Enter");
	assert.equal(await sheet.locator("form").evaluate(form => form.checkValidity()), true);
	assert.equal(requests.filter(request => request.action === "create-pr").length, 0);
	git("remote", "remove", "origin");
	await publish.click();
	await sheet.getByRole("alert").filter({ hasText: /base branch does not exist/ }).waitFor();
	git("remote", "add", "origin", "https://github.com/example/repo.git");
	const refreshed = page.waitForResponse(response => response.url().includes("/api/scm-review") && response.request().postDataJSON()?.action === "info");
	await sheet.getByRole("button", { name: "Refresh" }).click();
	await refreshed;
	await title.waitFor();
	assert.equal(await title.inputValue(), "Test the review workflow");
	assert.equal(await sheet.getByLabel("Description").inputValue(), "Ready for review.");
	assert.equal(await sheet.getByLabel("Base branch").inputValue(), "old-base");
	assert(await sheet.getByLabel("Create as draft").isChecked());
	await sheet.getByLabel("Base branch").fill("main");
	assert.equal(published.length, 0);
	git("remote", "remove", "origin");
	await publish.click();
	await sheet.getByRole("link", { name: "Open on GitHub" }).waitFor();
	assert.equal(published.length, 1);
	assert.equal(published[0].title, "Test the review workflow");
	assert.deepEqual([published[0].push, published[0].draft, published[0].repository, published[0].base, published[0].body, published[0].head],
		[true, true, "example/repo", "main", "Ready for review.", git("rev-parse", "HEAD")]);
	await sheet.getByRole("button", { name: "Done" }).click();
	const identity = requests[0];
	for (const wrong of [{ conversationId: "stale" }, { cwd: root }]) {
		const denied = await page.request.post(`http://127.0.0.1:${server.port}/api/scm-review`, { data: { ...identity, ...wrong } });
		assert.equal(denied.status(), 409);
	}
	await openWorkbenchView(page, "review");
	await panel.waitFor({ state: "detached" });
	assert.equal(await editor.inputValue(), "keep my draft");
	assert.deepEqual(errors, []);
	console.log("PASS Review: docked changes, staging, local commit, clean state, history, explicit draft PR, workspace binding, draft retained");
} finally {
	await browser?.close();
	await server?.stop();
	rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
