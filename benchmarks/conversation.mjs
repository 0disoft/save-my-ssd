import {review} from '../.generated/review.js';
import {reviewRoute} from '../adapters/draft-review.ts';
import {bindings,grant} from '../core/catalog.ts';
import {inventory} from './assets.mjs';
import {fingerprint} from '../scripts/policies.mjs';

// Interactive, isolated trial. No account values or URLs leave the page.
export async function conversationTrial(page,engine,active) {
  const url=page.url();
  const policy=reviewRoute(url,engine);
  const binding=bindings.find(b=>b.policy===policy);
  if (!binding || policy.scope!=='conversation') throw Error('Invalid test route');
  const rules=binding.signatures.filter(r=>!r.assetBase.includes('/test-fixture/'));
  const assets=await inventory(page,rules);
  if (active && !assets.some(a=>a.status==='assets-present')) throw Error('Unverified assets');
  const box=page.locator('textarea:visible,[contenteditable=true]:visible');
  const exact=async text=>page.url()===url && await box.evaluate((el,t)=>(el.value??el.innerText).trim()===t,text);
  if (!await exact('')) throw Error('Non-empty composer');
  const args=[engine,'chatgpt.com','start',active?grant(policy):null,'https:',true,null,true,null,true];
  const state=await page.evaluate('('+review+')(...'+JSON.stringify(args)+')');
  if(state?.pilot.state!==(active?'waiting':'off'))throw Error('Unexpected initial state');
  let marker='';
  try {
    await box.click();
    const sample='SSD trial '+crypto.randomUUID()+'한글'.repeat(11500);
    await page.keyboard.insertText(sample);
    marker=sample;
    await page.waitForTimeout(600);
    for(const c of 'abcdefghij'){
      if(!await exact(marker)||!await box.evaluate(e=>e===document.activeElement))throw Error('Editor changed');
      await page.keyboard.insertText(c);
      marker+=c;
      await page.waitForTimeout(350);
    }
    await page.waitForTimeout(1700);
    if (!await exact(marker)) throw Error('Editor mismatch');
    const stats=await page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')](true));
    await page.reload({waitUntil:'domcontentloaded'});
    await box.waitFor({timeout:15000});
    await page.waitForTimeout(2000);
    const restored=await exact(marker);
    const {writes,adjusted,confirmed,pending,reason}=stats.pilot;
    return {engine,active,source:'manual-trial',fingerprint:fingerprint(binding),
      writes,adjusted,confirmed,pending,reason,restored,
      valid:restored&&stats.intact&&!pending&&!reason&&!stats.indexedDB.failed&&writes>0&&
        (active?adjusted>0&&confirmed:!adjusted)};
  } finally {
    if (page.url()===url) {
      await page.evaluate(()=>{window[Symbol.for('save-my-ssd.observer.v7')]?.(true)});
      if(marker && await exact(marker)){
        await box.fill('');
        await page.waitForTimeout(1800);
      }
    }
  }
}