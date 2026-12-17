import {inventory,frameProbe} from './assets.mjs';
import {bindings,grant,previewCatalog} from '../core/catalog.ts';
import {hash} from '../scripts/sources.mjs';
import {fingerprint} from '../scripts/policies.mjs';
import {observe} from '../.generated/observer.js';

export function assess({assets,editor,phases,authenticated}) {
  const reasons=[];
  if (!authenticated) reasons.push('guest');
  if (!assets.some(a=>a.status==='assets-present')) reasons.push('unverified-build');
  if (editor!=='textbox') reasons.push('editor');
  if (!phases.some(p=>p.kind==='typing' && p.writes>1 && p.writes>(phases.find(q=>q.kind==='idle')?.writes??0))) reasons.push('no-repeat');
  if (phases.some(p=>p.failed || p.pending || p.adjusted)) reasons.push('incomplete');
  return {reasons,readyForTrial:!reasons.length,eligible:false};
}

// Disposable, blank test chats only. This inventory never starts a timing pilot.
export async function checkBuild(page,engine,authenticated=false) {
  const binding=bindings.find(b=>b.policy.browser===engine && b.policy.scope==='new-chat');
  const box=page.locator('textarea:visible,[contenteditable=true]:visible');
  const same=()=>page.url()==='https://chatgpt.com/';
  const exact=text=>box.evaluate((el,t)=>(el.value??el.innerText).trim()===t,text);
  await box.waitFor({timeout:15000});
  if (!same() || !await exact('')) throw Error('Not a blank test chat');
  const editor=await box.evaluate(e=>e.isContentEditable&&e.getAttribute('role')==='textbox'?'textbox':'other');
  const phases=[];
  const rules=binding.signatures.filter(r=>!r.assetBase.includes('/test-fixture/'));
  let expected='';
  await box.click();
  const trial=previewCatalog.bindings.find(b=>b.policy.browser===engine&&b.policy.url===page.url());
  const probe=trial && await page.evaluateHandle(frameProbe,{rules:trial.signatures,nativeDelayMs:trial.contract.nativeDelayMs});
  let drift;
  try {
    for(const kind of ['idle','short','paste','typing']){
      if(!same() || !await exact(expected)) throw Error('Changed composer before '+kind);
      await box.focus();
      if (!same() || !await box.evaluate(el=>el===document.activeElement)) throw Error('Lost focus');
      await page.evaluate('('+observe+')("chatgpt.com","start")');
      if(kind==='short') {await page.keyboard.type('sample',{delay:350});expected='sample';}
      if(kind==='paste'){const text='한글'.repeat(2048);await page.keyboard.insertText(text);expected+=text;}
      if(kind==='typing'){await page.keyboard.type('abcdef',{delay:350});expected+='abcdef';}
      await page.waitForTimeout(kind==='idle'?4000:1800);
      const result=await page.evaluate(()=>{
        const s=window[Symbol.for('save-my-ssd.observer.v7')](true);
        return {writes:s.pilot.writes,puts:s.indexedDB.sets,failed:s.indexedDB.failed,
          pending:s.indexedDB.sets+s.indexedDB.adds+s.indexedDB.clears+s.indexedDB.deletes-s.indexedDB.succeeded-s.indexedDB.failed,
          local:s.localStorage.sets,adjusted:s.pilot.adjusted};
      });
      phases.push({kind,...result});
    }
    const assets=(await inventory(page,rules)).map((a,i)=>({...a,signature:hash(JSON.stringify(rules[i]))}));
    if(probe)drift={assets:(await inventory(page,trial.signatures)).map((a,i)=>({...a,signature:hash(JSON.stringify(trial.signatures[i]))})),
      frames:await probe.evaluate(stop=>stop())};
    const row={engine,drift,approval:grant(binding.policy),fingerprint:fingerprint(binding),editor,phases,assets,authenticated};
    return {...row,...assess(row)};
  } finally {
    if(probe&&!drift)await probe.evaluate(stop=>stop()).catch(()=>{});
    if(same()) {
      await page.evaluate(()=>{window[Symbol.for('save-my-ssd.observer.v7')]?.(true)});
      if(expected && await exact(expected)) await box.fill('');
    }
  }
}
