// #100: 全部采纳推荐 must reselect every recommended option in a grill-with-docs round.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { offlineCase } from "./lib/omp-suite.mjs";
import { call } from "./lib/omp-case-utils.mjs";
import { resultFor } from "./lib/omp-workbench.mjs";

// A grill-with-docs round: options plus ➡️ recommendations, docs written in the same turn.
const ROUND = `先写 ADR，再问这一轮：

❓ **Q1** - **部署方式**: 用哪种部署？(a) Docker Compose;(b) systemd 直装;(c) Kubernetes

➡️ 推荐 (a)。依赖隔离最省事

---

❓ **Q2** - **数据库**: 存储选什么？(a) SQLite;(b) PostgreSQL

➡️ 推荐 (b)。需要并发写入`;
await offlineCase("question-accept", async c => {
	let reply = ROUND;
	const path = "docs/adr/0001-deploy.md";
	c.reply = (_, n) => n === 1 ? call("write", { path, content: "# ADR" }) : reply;
	const wire = await c.start({ lang: "zh" });
	const { page } = c.browser;
	await wire.turn("开始 grill", { browser: c.browser });
	resultFor(wire.messages, "write");
	assert.equal(readFileSync(join(c.cwd, path), "utf8").trim(), "# ADR");
	await page.locator('.question-card').first().waitFor();

	const openCard = async card => {
		const toggle = card.locator('.question-heading-toggle');
		if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
	};
	const clickOption = async option => {
		await openCard(option.locator('xpath=ancestor::section[contains(@class,"question-card")]'));
		await option.click();
	};
	assert.equal(await page.locator('.question-heading-toggle[aria-expanded="true"]').count(), 1, 'only the first question starts expanded across markdown segments');
	await page.locator('.question-card').first().getByRole('radio').nth(1).click();
	assert.equal(await page.locator('.question-card').nth(1).locator('.question-heading-toggle').getAttribute('aria-expanded'), 'true', 'answering advances to the next question');
	await openCard(page.locator('.question-card').first());
	mkdirSync('tests/scratch', { recursive: true });
	await page.screenshot({ path: 'tests/scratch/question-hierarchy-desktop.png' });
	await page.evaluate(() => document.documentElement.setAttribute('data-appearance', 'dark'));
	await page.waitForTimeout(350);
	await page.screenshot({ path: 'tests/scratch/question-hierarchy-dark.png' });
	await page.evaluate(() => document.documentElement.setAttribute('data-appearance', 'light'));
	await page.setViewportSize({ width: 390, height: 844 });
	await page.waitForTimeout(500);
	await page.screenshot({ path: 'tests/scratch/question-hierarchy-mobile.png' });
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no viewport overflow');
	await page.setViewportSize({ width: 1440, height: 1000 });
	// Deselect both preselected recommendations, then 全部采纳推荐 must restore them.
	while (await page.locator('.question-option.selected[role="radio"]:not(.question-other-radio)').count()) await clickOption(page.locator('.question-option.selected[role="radio"]:not(.question-other-radio)').first());
	assert.equal(await page.locator('.question-option.selected[role="radio"]:not(.question-other-radio)').count(), 0, 'recommendations start preselected and can be deselected');
	const bar = page.locator('.question-answer-bar');
	await bar.getByRole('button', { name: '全部采纳推荐', exact: true }).click();
	await page.waitForFunction(() => document.querySelectorAll('.question-option.selected[role="radio"]:not(.question-other-radio)').length === 2);
	// A written 其他 answer is overridden back to its recommendation as well.
	await openCard(page.locator('.question-card').first());
	await page.locator('.question-card').first().locator('textarea').fill('自建裸机');
	await page.locator('.inputbox textarea').focus();
	assert.equal(await page.locator('.question-card').nth(1).locator('.question-heading-toggle').getAttribute('aria-expanded'), 'true', 'custom answer advances on blur');
	await openCard(page.locator('.question-card').first());
	assert.equal(await page.locator('.question-card').first().locator('textarea').inputValue(), '自建裸机', 'reopening retains custom answer');
	await bar.getByRole('button', { name: '全部采纳推荐', exact: true }).click();
	await page.waitForFunction(() => document.querySelectorAll('.question-option.selected[role="radio"]:not(.question-other-radio)').length === 2);
	assert.equal(await page.locator('.question-card').first().locator('.question-other.selected').count(), 0);
	console.log('PASS 全部采纳推荐 restores recommendations');

	// #100: clicking with everything already selected must still give visible feedback.
	await bar.getByRole('button', { name: '全部采纳推荐', exact: true }).click();
	await bar.getByRole('button', { name: '已采纳推荐', exact: true }).waitFor();
	console.log('PASS accept-all acknowledges even when nothing changes');

	// #100 (grill-with-docs shape): answer round 1, then accept-all on round 2.
	reply = ROUND.replaceAll('Q1', 'Q3').replaceAll('Q2', 'Q4');
	await bar.getByRole('button', { name: '发送回答', exact: true }).click();
	await page.locator('.question-card').nth(2).waitFor();
	await page.locator('.btn.send').first().waitFor({ state: 'attached' });
	await new Promise(r => setTimeout(r, 500));
	const live = page.locator('.question-option.selected[role="radio"]:not(.question-other-radio):not([disabled])');
	assert.equal(await live.count(), 2, 'round 2 recommendations start preselected');
	while (await live.count()) await clickOption(live.first());
	assert.equal((await bar.innerText()).includes('待回答'), true);
	await bar.getByRole('button', { name: '全部采纳推荐', exact: true }).waitFor();
	await bar.getByRole('button', { name: '全部采纳推荐', exact: true }).click();
	await page.waitForFunction(() => document.querySelectorAll('.question-option.selected[role="radio"]:not(.question-other-radio):not([disabled])').length === 2);
	console.log('PASS multi-round grill: accept-all restores round 2 after answering round 1');

	// A single numbered follow-up uses the same cards and answer submission.
	reply = '背景说明。\n\n❓ Q25 — LIVE_UNVERIFIED 下 readiness 怎么报？\n(a) 保持 not_ready;(b) 新增中间态 degraded;(c) (b) + 额外检查\n\n➡️ (b). 链路可用但资格未验收。';
	await bar.getByRole('button', { name: '发送回答', exact: true }).click();
	const single = page.locator('.question-card').filter({ hasText: 'Q25' });
	await single.waitFor();
	await page.locator('.btn.send').first().waitFor({ state: 'attached' });
	await single.locator('.question-option.selected:not([disabled])').waitFor();
	assert.equal(await single.getByRole('radio').count(), 4, 'three choices plus Other, no empty or duplicate choice');
	assert.match(await single.getByRole('radio').nth(2).innerText(), /\(b\) \+ 额外检查/);
	assert.match(await single.locator('.question-option.selected').innerText(), /新增中间态 degraded/);
	reply = '## 周一的两条路\n\nA. 直接用 LIVE_UNVERIFIED\n\nB. 补齐资格证据\n\n你之前选的是 A。要我现在把环境切到 LIVE_UNVERIFIED 并启动采集器验证一次链路，还是留到周一？';
	await bar.getByRole('button', { name: '发送回答', exact: true }).click();
	await page.getByText('Q25：(b) 新增中间态 degraded', { exact: true }).waitFor();
	console.log('PASS single numbered question renders and submits the recommended answer');
	const offer = page.locator('.question-card').filter({ hasText: '还是留到周一？' });
	await offer.getByRole('radio').first().waitFor();
	await page.waitForFunction(() => [...document.querySelectorAll('.question-card')].find(el => el.textContent.includes('还是留到周一？'))?.querySelector('button[role="radio"]')?.disabled === false);
	assert.equal(await offer.getByRole('radio').count(), 3, 'two literal choices plus Other');
	assert.equal(await offer.locator('.selected').count(), 0, 'an inferred recommendation is never preselected');
	assert(await bar.getByRole('button', { name: '发送回答', exact: true }).isDisabled());
	await offer.locator('textarea').fill('先检查配置');
	assert.equal(await offer.locator('.question-other.selected').count(), 1);
	await offer.getByRole('radio').nth(1).click();
	await page.screenshot({ path: 'tests/scratch/question-final-offer.png' });
	reply = '❓ **Q146** - **判断职责**：选择职责\n- **A.** 意图识别\n- **B.** 槽位抽取\n- **C.** 引擎路由\n- **D.** API 编排\n\n➡️ 推荐 (b)。抽取字段';
	await bar.getByRole('button', { name: '发送回答', exact: true }).click();
	await page.getByText('Q1：(b) 留到周一', { exact: true }).waitFor();
	console.log('PASS final offer preserves A/B prose, starts unselected, supports Other and submits only on Send');
	const choices = page.locator('.question-card').filter({ hasText: 'Q146' });
	await choices.locator('.question-option.selected:not([disabled])').waitFor();
	assert.equal(await choices.getByRole('radio').count(), 5, 'all four bold choices plus Other are visible');
	assert.match(await choices.locator('.question-option.selected').innerText(), /槽位抽取/);
	await choices.getByRole('radio').nth(2).click();
	reply = '已收到回答。';
	await bar.getByRole('button', { name: '发送回答', exact: true }).click();
	await page.getByText('Q146 判断职责：(c) 引擎路由', { exact: true }).waitFor();
	console.log('PASS #146 bold option labels render all choices and submit a nonrecommended answer');

	await wire.wait(() => !wire.state.isStreaming && c.requests.length >= 7, "final choice sent");
	assert(JSON.stringify(c.requests.at(-1).messages.at(-1)).includes("引擎路由"));
	c.evidence.push("real write followed by recommendation selection, overriding and final answer");
}, { browser: true });
