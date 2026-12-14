import { openTool } from "./lib/chat-actions.mjs";
import { projectedOmp } from "./lib/omp-snapshot-browser.mjs";
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {CHROME_PATH} from './lib/chrome.mjs';
import {portUp} from './lib/port-utils.mjs';
import { testEnv } from "./lib/test-env.mjs";

const port=8994;
const root=mkdtempSync(join(tmpdir(),'folded-ui-'));
const cwd=join(root,'notes');mkdirSync(cwd);mkdirSync(join(cwd,'docs'));
writeFileSync(join(cwd,'AGENTS.md'),'# Guide\n');
writeFileSync(join(cwd,'docs/spec.md'),'# Spec\n');
const timestamp=Date.now();
const earlier=timestamp-2*60*60*1000;
const messages=[
	...Array.from({length:34},(_,i)=>({id:`old-${i}`,role:i%2?'assistant':'user',timestamp:earlier,content:[{type:'text',text:`历史消息 ${i}`},...(i===1?[{type:'thinking',thinking:'分析文件'}]:[])]})),
	{id:'q',role:'user',timestamp,content:[{type:'text',text:'查看两个文件'}]},
	{id:'read',role:'assistant',timestamp,model:'glm-5.3',content:[{type:'thinking',thinking:'先看文件'},{type:'thinking',thinking:'再看结果',durationMs:2000},{type:'toolCall',id:'r',name:'read',argumentsText:JSON.stringify({path:'AGENTS.md'})},{type:'toolCall',id:'b',name:'bash',argumentsText:JSON.stringify({command:'grep -n pattern docs/spec.md'})},{type:'toolCall',id:'sed',name:'bash',argumentsText:JSON.stringify({command:"sed -n '35,50p' youwei_core/ledger/monthly.py"})}]},
	{id:'guide',role:'toolResult',timestamp,toolCallId:'r',toolName:'read',content:[{type:'text',text:'# Guide'}]},
	{id:'result',role:'toolResult',timestamp,toolCallId:'b',toolName:'bash',content:[{type:'text',text:`15: ${'很长的匹配内容'.repeat(40)}\n27: 匹配二\n`}]},
	{id:'sed-result',role:'toolResult',timestamp,toolCallId:'sed',toolName:'bash',content:[{type:'text',text:Array.from({length:16},(_,i)=>`source line ${i+35}`).join('\n')}]},
	{id:'answer',role:'assistant',timestamp,content:[{type:'text',text:'已经查看。'}]},
];
let server,browser;
try {
	assert.equal(await portUp(port),false);
	server=spawn(process.execPath,['dist/server/index.js'],{env:{...testEnv(),PORT:String(port),PI_WEB_CWD:cwd,PI_WEB_DATA_DIR:join(root,'data'),PI_WEB_OMP_HOME:join(root,'agent')},stdio:['ignore','pipe','pipe']});
	let log='';server.stderr.on('data',chunk=>log+=chunk);
	for(let i=0;i<80&&!await portUp(port);i++)await sleep(250);
	assert(await portUp(port),log);
	browser=await chromium.launch({executablePath:CHROME_PATH});
	const page=await browser.newPage({viewport:{width:1600,height:900}});page.setDefaultTimeout(10000);
	await page.routeWebSocket('**/ws',route=>{
		const upstream=route.connectToServer();
		route.onMessage(wire=>upstream.send(wire));
		upstream.onMessage(wire=>{
			const message=JSON.parse(wire.toString());
			if(message.type==='snapshot')Object.assign(message.state,{messages,omp: projectedOmp(message.state),model:{id:'glm-5.3',name:'GLM 5.3',provider:'volc-glm'}});
			route.send(JSON.stringify(message));
		});
	});
	await page.goto(`http://localhost:${port}`);
	await page.locator('.panel-right .panel-title').waitFor();
	await page.locator('.tree-filter').waitFor({state:'detached'});
	assert.equal(await page.locator('.panel-right .panel-title').textContent(),'文件');
	assert.equal(await page.locator('.tree-filter').count(),0);
	await page.locator('.time-gap').first().waitFor();
	assert.equal(await page.locator('.time-gap').count(),18);
	assert.equal(await page.getByText('本次对话涉及').count(),0);
	assert.equal(await page.locator('.conversation-files').count(),0);
	await page.locator('.status-branch-name', {hasText:'非 Git 仓库'}).waitFor();
	await page.locator('.msg[data-msg-id="answer"]').waitFor();
	assert.equal(await page.locator('.msg-assistant[data-msg-id=answer] .msg-text').innerText(), '已经查看。');
	const widths = await page.evaluate(() => Object.fromEntries(['.msg', '.inputbox'].map(s => [s, document.querySelector(s).getBoundingClientRect().width])));
	assert.equal(widths['.msg'],widths['.inputbox']);
	const marker=await page.evaluate(()=>{
		const rail=document.querySelector('.qn-rail').getBoundingClientRect();
		const pane=document.querySelector('.messages-wrap').getBoundingClientRect();
		return pane.right-rail.right;
	});
	assert(marker>=0 && marker<15,`question rail is ${marker}px from scrollbar edge`);
	assert.equal(await page.locator('.execution-thinking .execution-reasoning').count(),0,'settled thoughts stay folded');
	assert.equal(await page.locator('.execution-summary').getAttribute("aria-expanded"), "false");
	assert.equal(await page.locator('.composer-hint').count(),0);
	await page.locator('.inputbox textarea').focus();
	await page.waitForTimeout(250);
	const emptyFocusBorder=await page.locator('.inputbox').evaluate(el=>getComputedStyle(el).borderColor);
	assert.equal(await page.locator('.composer-hint').count(),0);
	await page.locator('.inputbox textarea').evaluate(el=>el.blur());
	await page.waitForTimeout(250);
	const idleBorder=await page.locator('.inputbox').evaluate(el=>getComputedStyle(el).borderColor);
	const borderDifference=await page.evaluate(([a,b])=>{
		const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
		const context=canvas.getContext('2d');
		const rgb=color=>{context.fillStyle=color;context.fillRect(0,0,1,1);return [...context.getImageData(0,0,1,1).data].slice(0,3)};
		return Math.max(...rgb(a).map((value,index)=>Math.abs(value-rgb(b)[index])));
	},[emptyFocusBorder,idleBorder]);
	assert(borderDifference>0 && borderDifference<80,`empty focus changed the border by ${borderDifference}`);
	await page.locator('.inputbox textarea').focus();
	await page.locator('.inputbox textarea').fill('test');
	await page.waitForTimeout(250);
	assert.notEqual(await page.locator('.inputbox').evaluate(el=>getComputedStyle(el).borderColor),idleBorder);
	const grep = await openTool(page, "b");
	assert.equal(await grep.locator(".bash-output-line").count(), 2);
	assert.deepEqual(await grep.locator(".bash-line-number").allInnerTexts(), ["15", "27"]);
	assert.match(await grep.locator(".bash-line-text").first().textContent(), /^ 很长的匹配内容/);
	const sed = await openTool(page, "sed");
	assert.equal(await sed.locator(".bash-output-line").count(), 8);
	await sed.locator(".bash-output-gap-button").click();
	assert.equal(await sed.locator(".bash-output-line").count(), 16);
	await page.setViewportSize({width:1200,height:900});
	assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
	await page.setViewportSize({width:1600,height:900});
	await page.locator('.messages').evaluate(el => {
		el.dispatchEvent(new WheelEvent('wheel', { deltaY: -800, bubbles: true }));
		el.scrollTop = 0;
	});
	await page.locator('.scroll-bottom').waitFor();
	const bottom=await page.evaluate(()=>{
		const jump=document.querySelector('.scroll-bottom').getBoundingClientRect();
		const input=document.querySelector('.inputbox').getBoundingClientRect();
		return {edge:Math.abs(jump.right-input.right),gap:input.top-jump.bottom};
	});
	assert(bottom.edge<2 && bottom.gap>=0,JSON.stringify(bottom));
	await page.locator('.msg-assistant[data-msg-id="old-1"]').waitFor();
	await page.locator('button[data-tree-node="AGENTS.md"]').click();
	await page.locator('.wiki-document-heading h1').waitFor();
	console.log('PASS non-Git state, shared widths, full history and file tree preview');
} finally { await browser?.close();if(server && server.exitCode===null){server.kill('SIGTERM');await new Promise(resolve=>server.once('exit',resolve));}rmSync(root,{recursive:true,force:true}); }
