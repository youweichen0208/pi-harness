/** Actual native worker admission and per-script model limiter, no paid requests. */
import assert from 'node:assert/strict';
import { imageHarnessFixture, generation, sendImagePrompt, done, waitFor } from './lib/image-harness-fixture.mjs';
const held=new Map(), parallelGate=[];let inFlight=0,maxInFlight=0;
const fixture=await imageHarnessFixture({
	script:key=>key==='parallel' ? `const values=await Promise.all(Array.from({length:6},(_,i)=>models.generateImages({provider:i%2?'radius':'openrouter',id:i%2?'fixture-image':'google/gemini-2.5-flash-image'},{input:[{type:'text',text:'parallel-'+i}]})));for(const value of values)for(const block of value.output)if(block.type==='image')image(block);` : `${key==='worker-limit'?'// @options: {"timeout_ms":1000}\n':''}const value=await ${generation(key)};for(const block of value.output)if(block.type==='image')image(block);`,
	respondImage:async(record,finish)=>{if(record.key.startsWith('hold-')){held.set(record.key,finish);return;}inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);
		if(record.key.startsWith('parallel-') && parallelGate.length<4){parallelGate.push(()=>{finish();inFlight--;});if(parallelGate.length===4)setTimeout(()=>parallelGate.forEach(release=>release()),20);return;}
		await new Promise(resolve=>setTimeout(resolve,150));finish();inFlight--;}
});
try {
	const a=await fixture.page(),b=await fixture.page(),c=await fixture.page();
	await Promise.all([sendImagePrompt(a,'hold-a'),sendImagePrompt(b,'hold-b')]);
	await waitFor(()=>held.size===2,'two sessions simultaneously reach providers');
	assert.notEqual(a.state.sessionId,b.state.sessionId);
	await sendImagePrompt(c,'worker-limit');await done(c,'worker-limit');
	assert.equal(fixture.requests.length,2,'queued worker timeout never reaches image provider');
	const error=c.page.locator('[data-tool-call-id="audit-worker-limit"]');await error.getByRole('tab',{name:'Output',exact:true}).click();
	assert.match(await error.innerText(),/waiting for a free codemode worker/);
	await sendImagePrompt(c,'worker-exhausted');await done(c,'worker-exhausted',75000);
	assert.equal(fixture.requests.length,2,'native worker exhaustion never reaches provider');
	const exhausted=c.page.locator('[data-tool-call-id="audit-worker-exhausted"]');
	await exhausted.getByRole('tab',{name:'Output',exact:true}).click();
	assert.match(await exhausted.innerText(),/No codemode worker became free within 60 seconds/);
	assert.match(await exhausted.innerText(),/All 2 workers/);
	held.get('hold-a')();held.get('hold-b')();await Promise.all([done(a,'hold-a'),done(b,'hold-b')]);
	for(const view of [a,b]){assert.equal(await view.page.locator('.codemode-images img').count(),1);}
	await sendImagePrompt(c,'parallel');await done(c,'parallel');
	assert.equal(maxInFlight,4,'native per-script limiter admits four model calls at a time');
	assert.equal(fixture.requests.filter(r=>r.key.startsWith('parallel-')).length,6);
	assert.equal(await c.page.locator('.codemode-images img').count(),6);
	await sendImagePrompt(a,'hold-cancel');await waitFor(()=>held.has('hold-cancel'));
	await a.page.locator('.btn.stop').click();await a.page.locator('.btn.stop').waitFor({state:'hidden'});
	await sendImagePrompt(a,'immediate-retry');await done(a,'immediate-retry');
	held.get('hold-cancel')();await a.page.waitForTimeout(100);
	assert.equal(await a.page.locator('.codemode-images img').count(),2);
	assert.equal(fixture.requests.filter(r=>r.key==='immediate-retry').length,1);
	console.log('PASS two concurrent sessions, native two-worker saturation/visible deadline and 60-second exhaustion errors, six parallel calls across two providers capped at four, immediate retry after cancellation and late-result isolation');
} finally {await fixture.close();}
