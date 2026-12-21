import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { testEnv } from "./lib/test-env.mjs";
import { writeReports } from "../evals/harness-bench/lib/outputs.mjs";

function example(dir) {
	const rows=["N","H111"].flatMap((arm,i)=>[1,2,3,4].map(stage=>({
		key:JSON.stringify(["x","C3","m",arm,1,stage,1]),model:"deepseek-test",label:arm,arm,task:"C3",topic:"soak",suite:"P0",
		repeat:1,attempt:1,stage,wave:1,track:"natural",mode:"live",valid:true,strict:true,blockId:"one",experiment:"x",
		outcome:{passed:4,total:4,score:1,ok:true,checks:[]},audit:{ok:true,matched:3,total:3},cost:{tokens:{total:7},actual:.25,normalized:.5},
		timing:{agentMs:120000,wallMs:121000},traffic:[],requests:{total:3},pollution:!!i,activity:{},hygiene:{clean:true},
		rescore:{identical:true,checkpoints:["time","tokens"].flatMap(unit=>[25,50,75,100].map(p=>({
			name:unit+"-"+p,score:p/100,passed:p/25,total:4,ok:p===100,tokens:p*10,agentMs:p*100,
		})))},
	})));
	return {dir,manifest:{mode:"live",suite:"P0",experiment:"x"},rows,runs:[],voids:[],charges:{actual:2,tokens:56,requests:24,excluded:0}};
}
test("offline dashboard supports cross-filtering, budget grades, light and dark charts, phone and desktop interaction",{timeout:90000},async t=>{
	const index=process.argv.indexOf("--archive");
	const original=index!==-1;
	const dir=original?resolve(process.argv[index+1]):mkdtempSync(join(tmpdir(),"wave-web-"));
	if(!original) {
		t.after(()=>rmSync(dir,{recursive:true,force:true}));
		await writeReports(example(dir),dir);
	}
	const cases=JSON.parse(readFileSync(join(dir,"cases.json")));
	const browser=await chromium.launch({executablePath:CHROME_PATH||undefined,env:testEnv()});
	try{
		const errors=[];
		for(const [width,height,colorScheme] of [[1440,900,"light"],[1440,900,"dark"],[390,844,"light"],[390,844,"dark"],[320,680,"light"]]) {
			const context=await browser.newContext({viewport:{width,height},colorScheme,reducedMotion:"reduce",offline:true});
			const page=await context.newPage();
			page.setDefaultTimeout(4000);
			page.on("pageerror",e=>errors.push(e.message));
			page.on("console",m=>{if(m.type()==="error")errors.push(m.text());});
			page.on("request",r=>{if(!r.url().startsWith("file:"))errors.push(r.url());});
			await page.goto(pathToFileURL(join(dir,"dashboard.html")).href);
			assert.deepEqual(errors,[]);
			assert.equal(await page.locator("html").getAttribute("data-mode"),colorScheme);
			assert.equal(await page.locator("#filters select").count(),6);
			assert.ok(await page.locator(".stage").count()>=4);
			assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
			if(original){
				mkdirSync(join(dir,"screens"),{recursive:true});
				await page.screenshot({path:join(dir,"screens",width+"-"+colorScheme+".png"),fullPage:true});
			}
			await page.locator(".stage").nth(2).click();
			assert.match(await page.locator("#detail").textContent(),/S3/);
			await page.selectOption("#label","H111");
			assert.equal(await page.locator(".matrix tbody tr").count(),new Set(cases.filter(r=>r.valid && r.label==="H111").map(r=>r.model)).size);
			if(!original){
				await page.selectOption("#pollution","无标记");
				assert.equal(await page.locator(".stage").count(),0);
				await page.selectOption("#pollution","有标记");
				await page.selectOption("#checkpoint","time-25");
				assert.equal(await page.locator(".stage").first().textContent(),"25%");
			}
			await page.locator("#reset").click();
			await page.locator("[data-view=budgets]").click();
			if(!original)assert.equal(await page.locator(".curve circle").count(),16);
			await page.locator("[data-view=requests]").click();
			assert.ok(await page.locator("#plot tbody tr").count()>1);
			await page.locator("#theme").click();
			assert.notEqual(await page.locator("html").getAttribute("data-mode"),colorScheme);
			assert.deepEqual(errors,[]);
			await context.close();
		}
	}finally{await browser.close();}
});
