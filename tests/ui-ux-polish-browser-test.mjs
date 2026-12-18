import assert from "node:assert/strict";
import { withSnapshotBrowser } from "./lib/pi-snapshot-browser.mjs";

await withSnapshotBrowser([["web", 1440, "zh"]], async ({ page, base, snapshot, emit, sent, respond }) => {
	await page.locator(".empty-state .welcome-motto").waitFor();
	await page.evaluate(() => document.fonts.ready);
	const welcome = page.locator(".chat-home .empty-state");
	assert.equal(await welcome.evaluate(el => el.getAnimations({ subtree: true }).length), 0, "reduced motion skips the entire welcome");
	assert(await welcome.locator(".welcome-blocks").isHidden());
	assert.equal(await welcome.getByRole("img", { name: "pi-harness" }).count(), 1);
	for (const [width, height] of [[1728, 940], [844, 390], [320, 568], [1440, 950]]) {
		await page.setViewportSize({ width, height });
		const gaps = await page.locator(".messages").evaluate(list => {
			const area = list.getBoundingClientRect();
			const logo = list.querySelector(".empty-logo-wrap .brand-wordmark").getBoundingClientRect();
			const text = list.querySelector(".welcome-motto");
			const motto = text.getBoundingClientRect();
			const main = list.closest(".main");
			const composer = main.querySelector(".inputbar").getBoundingClientRect();
			return {
				above: logo.top - area.top, below: area.bottom - motto.bottom, bottom: main.getBoundingClientRect().bottom - composer.bottom,
				logo: logo.width, lines: Math.round(motto.height / parseFloat(getComputedStyle(text).lineHeight)),
				overflow: text.scrollWidth - text.clientWidth,
			};
		});
		assert(gaps.above > 0 && Math.abs(gaps.above - gaps.below) <= 3, `Welcome centered at ${width}×${height}: ${JSON.stringify(gaps)}`);
		assert(Math.abs(gaps.bottom) <= 1, "Composer stays at the bottom of an empty chat");
		assert(gaps.logo <= 256 && gaps.lines === 2 && gaps.overflow <= 1, `Compact welcome at ${width}×${height}: ${JSON.stringify(gaps)}`);
	}
	await page.emulateMedia({ reducedMotion: "no-preference" });
	const motion = await welcome.evaluate(el => {
		const animations = el.getAnimations({ subtree: true });
		const drops = animations.filter(a => a.animationName === "welcome-fall");
		for (const animation of animations) { animation.pause(); animation.currentTime = 0; }
		const mark = el.querySelector(".brand-wordmark");
		const blocks = el.querySelector(".welcome-blocks");
		const composer = document.querySelector(".inputbar");
		const start = composer.getBoundingClientRect().top;
		const center = node => { const r = node.getBoundingClientRect(); return r.left + r.width / 2; };
		const offset = center(blocks) - center(el);
		const hidden = getComputedStyle(mark).opacity === "0";
		for (const animation of animations) animation.finish();
		return {
			stagger: drops.map(a => a.effect.getTiming().delay),
			once: animations.every(a => a.effect.getTiming().iterations === 1),
			centered: Math.abs(offset) < 1 && Math.abs(center(mark) - center(el)) < 1,
			revealed: hidden && getComputedStyle(mark).opacity === "1" && getComputedStyle(blocks).opacity === "0",
			shift: composer.getBoundingClientRect().top - start,
		};
	});
	assert.equal(motion.stagger.length, 4);
	assert(motion.stagger.every((delay, i, list) => !i || delay > list[i - 1]), "the four pieces land in sequence");
	assert(motion.once && motion.centered && motion.revealed && !motion.shift, JSON.stringify(motion));
	await page.emulateMedia({ reducedMotion: "reduce" });
	const settings = page.locator(".topbar-more .chip");
	await settings.click();
	await page.locator(".workspace-settings-menu").getByRole("button", { name: "所有设置" }).click();
	const modal = page.locator(".settings-modal");
	await modal.waitFor();
	assert(await modal.evaluate(el => el.contains(document.activeElement)), "Settings takes keyboard focus");
	const last=modal.locator('button:visible').last();await last.focus();
	await page.keyboard.press('Tab');
	assert(await modal.evaluate(el=>el.contains(document.activeElement)), 'Tab stays in the dialog');
	await modal.locator('.modal-head button').focus();
	await page.keyboard.press('Shift+Tab');
	assert(await modal.evaluate(el=>el.contains(document.activeElement)), 'Shift+Tab stays in the dialog');
	for(const width of [1440,1024,768,375]) {
		await page.setViewportSize({width,height:900});
		for(const theme of ['light','dark']) {
			await page.evaluate(theme=>document.documentElement.dataset.appearance=theme,theme);
			const contrasts=await page.evaluate(()=>{
				const probe=document.createElement('span');document.body.append(probe);
				const ctx=document.createElement('canvas').getContext('2d');
				const luminance=token=>{probe.style.color=`var(${token})`;ctx.fillStyle=getComputedStyle(probe).color;ctx.fillRect(0,0,1,1);const rgb=[...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;};
				const results=[];for(const bg of ['--bg','--bg-elev'])for(const fg of ['--text','--text-dim','--text-faint']){const a=luminance(bg),b=luminance(fg);results.push({bg,fg,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)});}probe.remove();return results;
			});
			for(const result of contrasts)assert(result.ratio>=4.5,`${theme} ${result.fg}/${result.bg} contrast ${result.ratio}`);
			for(const index of [0,1,2]) {
				const tab=modal.locator('.settings-tab').nth(index);
				await tab.click();
				assert.equal(await tab.getAttribute('aria-current'),'page');
				assert(await tab.locator('.settings-tab-label').isVisible());
				assert(await modal.evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1));
			}
		}
	}
	await page.emulateMedia({reducedMotion:'reduce'});
	await page.setViewportSize({width:844,height:390});
	await page.evaluate(()=>document.documentElement.style.fontSize='20px');
	assert(await modal.locator('.modal-head button').isVisible());
	assert(await modal.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
	await page.evaluate(()=>document.documentElement.style.fontSize='');
	await page.setViewportSize({width:1440,height:900});
	await modal.locator('.modal-head button').click();
	assert(await settings.evaluate(el=>document.activeElement===el), 'closing restores opener focus');
	const toggle = page.locator('.workspace-files-toggle');
	if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
	await page.locator('.tree-search').click();
	await page.locator('.cs-head input').waitFor();
	await page.keyboard.press('Shift+Tab');
	assert(await page.locator('.cs-modal').evaluate(el=>el.contains(document.activeElement)));
	await page.locator('.gs-close').click();
	assert(await page.locator('.tree-search').evaluate(el=>document.activeElement===el));
	for(const kind of ['select','confirm','input','editor']) {
		emit({type:'dialog',conversationId:base.conversationId,source:'fixture',id:kind,kind,title:'Local request',args:kind==='select'?[['First','Second']]:['Initial text']});
		const panel=page.locator('.dialog-inline');await panel.waitFor();
		assert.equal(await panel.getAttribute('role'),'region');
		if(kind==='input'||kind==='editor') {
			await panel.getByRole('textbox',{name:'Local request'}).fill(kind==='editor'?'Line one\nLine two':'Answer');
			await panel.getByRole('button',{name:'确定',exact:true}).focus();await page.keyboard.press('Enter');
		} else if(kind==='select') {await panel.getByRole('button',{name:'Second',exact:true}).focus();await page.keyboard.press('Enter');}
		else {await panel.getByRole('button',{name:'确定',exact:true}).focus();await page.keyboard.press('Enter');}
		const response = sent.find(m => m.type === 'dialog_response' && m.id === kind);
		assert(response);
		emit({type:'dialog_closed', id:kind, conversationId:base.conversationId});
		await panel.waitFor({state:'detached'});
		assert.equal(response.value,{select:'Second',confirm:true,input:'Answer',editor:'Line one\nLine two'}[kind]);
		assert.equal(response.conversationId,base.conversationId);
	}
	// A native form can reach the browser before React has cleared the
	// submitted prompt. Only a newly edited draft should keep focus.
	const input = page.locator(".inputbar textarea");
	// The prompt is simulated here, so defer its receipt lookup too.
	respond("query_prompt_receipt", () => {});
	respond("pi_interaction", msg => {
		emit({ type: "pi_interaction_result", conversationId: base.conversationId, requestId: msg.requestId, ok: true });
	});
	for (const editing of [false, true]) {
		const id = "question-" + editing;
		const before = sent.length;
		await input.fill("Collect a choice");
		await input.press("Enter");
		const request = sent.slice(before).find(m => m.type === "prompt");
		assert(request);
		if (editing) await input.fill("Keep editing this draft");
		snapshot({ plan: { generation: "fixture", phase: "ready", modes: {}, panel: { revision: 1,
			form: { id, index: 0, questions: [{ title: "Choice", options: [], notes: {}, selected: [] }] },
		} } });
		const field = page.locator(".pi-ask-field input");
		await field.waitFor();
		const focused = editing ? input : field;
		assert(await focused.evaluate(el => el === document.activeElement), "form focus follows unsent edits");
		emit({ type: "prompt_result", requestId: request.requestId, ok: true });
		if (!editing) {
			await page.waitForFunction(() => !document.querySelector(".inputbar textarea").value);
			assert(await field.evaluate(el => el === document.activeElement));
			await page.keyboard.press("Escape");
		} else {
			assert.equal(await input.inputValue(), "Keep editing this draft");
			await page.locator(".pi-ask-actions .cancel").click();
		}
		await page.waitForFunction(() => document.querySelector('.pi-ask-card[aria-busy="false"]'));
		assert(sent.some(m => m.type === "pi_interaction" && m.action.id === id + "/cancel"));
		snapshot({ plan: undefined });
		await field.waitFor({ state: "detached" });
	}
	assert(!sent.some(m => m.type === "abort"));
});
